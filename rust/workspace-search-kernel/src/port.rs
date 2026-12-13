//! The Rust port of `backend/app/domains/agent/sandbox/search_kernel.py`.
//!
//! Parallel directory walk, `wcmatch`-compatible include-glob (`BRACE | GLOBSTAR`,
//! no `DOTMATCH`) backed by `globset`, and SIMD fixed-string UTF-8 grep (`memchr`).

#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use globset::{GlobBuilder, GlobMatcher};
use memchr::memmem;
use rayon::prelude::*;
use serde_json::{Value, json};

const HARD_MAX_FILES: usize = 100_000;

fn resolve_like_py(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let (mut cur, mut tail) = (path.to_path_buf(), Vec::new());
    while !cur.exists() {
        let (Some(name), Some(parent)) = (cur.file_name(), cur.parent()) else {
            break;
        };
        if parent == cur {
            break;
        }
        tail.push(name.to_os_string());
        cur = parent.to_path_buf();
    }
    let mut out = fs::canonicalize(&cur).unwrap_or(cur);
    for seg in tail.into_iter().rev() {
        for c in Path::new(&seg).components() {
            match c {
                Component::ParentDir => {
                    out.pop();
                }
                Component::Normal(s) => out.push(s),
                _ => {}
            }
        }
    }
    out
}

fn validate_abs_dir(s: &str, label: &str) -> Result<PathBuf, String> {
    if s.is_empty() || s.contains('\0') || !Path::new(s).is_absolute() {
        return Err(format!("ValueError: {label} must be an absolute path"));
    }
    let resolved = resolve_like_py(Path::new(s));
    if resolved == Path::new("/") {
        return Err(format!(
            "ValueError: Refusing to scan filesystem root for {label}"
        ));
    }
    Ok(resolved)
}

fn to_virt_path(full: &Path, cwd: &Path) -> Option<String> {
    let rel = resolve_like_py(full)
        .strip_prefix(cwd)
        .ok()?
        .to_string_lossy()
        .replace('\\', "/");
    Some(if rel.is_empty() || rel == "." {
        "/".into()
    } else {
        format!("/{rel}")
    })
}

fn walk_sorted_dir(
    dir: &Path,
    ignored: &HashSet<&str>,
    cap: usize,
    out: &mut Vec<PathBuf>,
    trunc: &mut bool,
) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let (mut dirs, mut files) = (Vec::new(), Vec::new());
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        if ft.is_dir() {
            if !ignored.contains(name.as_str()) {
                dirs.push((name, path));
            }
        } else if !ft.is_symlink() || !fs::metadata(&path).is_ok_and(|m| m.is_dir()) {
            files.push((name, path));
        }
    }
    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    files.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, p) in files {
        if out.len() >= cap {
            *trunc = true;
            return;
        }
        out.push(p);
    }
    for (_, d) in dirs {
        walk_sorted_dir(&d, ignored, cap, out, trunc);
        if *trunc {
            return;
        }
    }
}

fn walk_sorted_files(root: &Path, ignored: &HashSet<&str>, max_files: i64) -> (Vec<PathBuf>, bool) {
    let cap = if max_files < 0 {
        HARD_MAX_FILES
    } else {
        usize::try_from(max_files).unwrap_or(0).min(HARD_MAX_FILES)
    };
    let (mut out, mut trunc) = (Vec::new(), false);
    walk_sorted_dir(root, ignored, cap, &mut out, &mut trunc);
    (out, trunc)
}

/// `wcmatch.glob` (`BRACE | GLOBSTAR`, no `DOTMATCH`) adapter over `globset`.
struct IncludeGlob {
    anchored: bool,
    matcher: Option<GlobMatcher>,
    dot_seg_matchers: Vec<GlobMatcher>,
    trailing_globstar_prefix: Option<String>,
}

impl IncludeGlob {
    fn build_glob(pat: &str) -> Option<GlobMatcher> {
        let build = |p: &str| {
            GlobBuilder::new(p)
                .literal_separator(true)
                .backslash_escape(true)
                .build()
                .ok()
                .map(|g| g.compile_matcher())
        };
        if let Some(m) = build(pat) {
            return Some(m);
        }
        // `wcmatch` treats unclosed `{` literally (e.g. `*.{py`), while unclosed `[` matches nothing.
        if pat.contains('{') && !pat.contains('[') {
            let escaped = pat.replace('{', "\\{").replace('}', "\\}");
            return build(&escaped);
        }
        None
    }

    fn compile(pat: &str) -> Result<Self, String> {
        if pat.replace('\\', "/").split('/').any(|s| s == "..") {
            return Err(format!(
                "ValueError: Path traversal not allowed in glob pattern {pat:?}"
            ));
        }
        let anchored = pat.contains('/');
        let trimmed = pat.trim_start_matches('/');
        let trailing_globstar_prefix = trimmed.strip_suffix("/**").map(str::to_string);
        let matcher = Self::build_glob(trimmed);
        let dot_seg_matchers = trimmed
            .split('/')
            .filter(|seg| seg.starts_with('.') || seg.starts_with("\\."))
            .filter_map(Self::build_glob)
            .collect();
        Ok(Self {
            anchored,
            matcher,
            dot_seg_matchers,
            trailing_globstar_prefix,
        })
    }

    fn is_match(&self, rel: &str) -> bool {
        let Some(ref matcher) = self.matcher else {
            return false;
        };
        let cand = if self.anchored {
            rel
        } else {
            rel.rsplit('/').next().unwrap_or(rel)
        };
        if let Some(ref prefix) = self.trailing_globstar_prefix
            && cand == prefix.as_str()
        {
            return false;
        }
        // No DOTMATCH: any leading-dot segment must match an explicit dot-segment in the pattern.
        for seg in cand.split('/') {
            if seg.starts_with('.') && !self.dot_seg_matchers.iter().any(|m| m.is_match(seg)) {
                return false;
            }
        }
        matcher.is_match(cand)
    }
}

fn mtime_us(meta: &fs::Metadata) -> i64 {
    let Ok(m) = meta.modified() else { return 0 };
    match m.duration_since(UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_secs())
            .unwrap_or(0)
            .saturating_mul(1_000_000)
            .saturating_add(i64::from(d.subsec_micros())),
        Err(e) => {
            let d = e.duration();
            let ns = -(i128::from(d.as_secs()) * 1_000_000_000 + i128::from(d.subsec_nanos()));
            i64::try_from(ns.div_euclid(1_000)).unwrap_or(0)
        }
    }
}

/// Port of `glob_workspace_files` (`backend/app/domains/agent/sandbox/search_kernel.py`).
pub fn glob_workspace_files(
    search_dir: String,
    cwd_dir: String,
    pattern: String,
    ignored_dirs: Vec<String>,
    virtual_mode: bool,
    max_files: i64,
) -> Result<Value, String> {
    let matcher = IncludeGlob::compile(&pattern)?;
    let search_root = validate_abs_dir(&search_dir, "search_dir")?;
    let cwd = validate_abs_dir(&cwd_dir, "cwd_dir")?;
    if !search_root.is_dir() {
        return Ok(json!({ "entries": [], "truncated": false }));
    }
    let ignored: HashSet<&str> = ignored_dirs.iter().map(String::as_str).collect();
    let (files, truncated) = walk_sorted_files(&search_root, &ignored, max_files);
    let eval = |p: &PathBuf| -> Option<(String, i64, i64)> {
        let rel = p
            .strip_prefix(&search_root)
            .ok()?
            .to_string_lossy()
            .replace('\\', "/");
        if !matcher.is_match(&rel) {
            return None;
        }
        let meta = fs::metadata(p).ok()?;
        if !meta.is_file() {
            return None;
        }
        let out_path = if virtual_mode {
            to_virt_path(p, &cwd)?
        } else {
            p.to_string_lossy().into_owned()
        };
        Some((
            out_path,
            i64::try_from(meta.len()).unwrap_or(-1),
            mtime_us(&meta),
        ))
    };
    let mut rows: Vec<_> = if files.len() >= 64 {
        files.par_iter().filter_map(eval).collect()
    } else {
        files.iter().filter_map(eval).collect()
    };
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let entries: Vec<Value> = rows
        .into_iter()
        .map(|(path, size, mus)| json!({ "path": path, "size": size, "mtime_us": mus }))
        .collect();
    Ok(json!({ "entries": entries, "truncated": truncated }))
}

fn split_lines(text: &str) -> Vec<&str> {
    let (b, mut out, mut s, mut i) = (text.as_bytes(), Vec::new(), 0usize, 0usize);
    while i < b.len() {
        if b[i] == b'\n' {
            out.push(&text[s..i]);
            i += 1;
            s = i;
        } else if b[i] == b'\r' {
            out.push(&text[s..i]);
            i += if i + 1 < b.len() && b[i + 1] == b'\n' {
                2
            } else {
                1
            };
            s = i;
        } else {
            i += 1;
        }
    }
    if s < b.len() {
        out.push(&text[s..]);
    }
    out
}

fn grep_file(
    fp: &Path,
    vp: &str,
    pat: &str,
    finder: &memmem::Finder<'_>,
) -> (Vec<(String, i64, String)>, Option<String>) {
    let raw = match fs::read(fp) {
        Ok(b) => b,
        Err(err) => return (Vec::new(), Some(format!("- {vp}: OSError: {err}"))),
    };
    let Ok(text) = std::str::from_utf8(&raw) else {
        return (Vec::new(), None);
    };
    if !pat.is_empty() && finder.find(text.as_bytes()).is_none() {
        return (Vec::new(), None);
    }
    let mut hits = Vec::new();
    for (idx, line) in split_lines(text).into_iter().enumerate() {
        if pat.is_empty() || finder.find(line.as_bytes()).is_some() {
            hits.push((
                vp.to_string(),
                i64::try_from(idx + 1).unwrap_or(i64::MAX),
                line.to_string(),
            ));
        }
    }
    (hits, None)
}

/// Port of `grep_workspace_files` (`backend/app/domains/agent/sandbox/search_kernel.py`).
pub fn grep_workspace_files(
    base_path: String,
    cwd_dir: String,
    pattern: String,
    include_glob: Option<String>,
    ignored_dirs: Vec<String>,
    max_file_size_bytes: i64,
    max_count: i64,
    virtual_mode: bool,
    max_files: i64,
) -> Result<Value, String> {
    let matcher = match include_glob.as_deref() {
        Some(p) if !p.is_empty() => Some(IncludeGlob::compile(p)?),
        _ => None,
    };
    let base_full = validate_abs_dir(&base_path, "base_path")?;
    let cwd = validate_abs_dir(&cwd_dir, "cwd_dir")?;
    if !base_full.exists() {
        return Ok(json!({ "matches": [], "truncated": false, "file_errors": [] }));
    }
    let root = if base_full.is_dir() {
        base_full.clone()
    } else {
        base_full
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| base_full.clone())
    };
    let ignored: HashSet<&str> = ignored_dirs.iter().map(String::as_str).collect();
    let (raw_files, mut truncated) = if base_full == root {
        walk_sorted_files(&root, &ignored, max_files)
    } else if max_files == 0 {
        (Vec::new(), true)
    } else {
        (vec![base_full.clone()], false)
    };
    let mut cands = Vec::with_capacity(raw_files.len());
    for fp in raw_files {
        let Ok(meta) = fs::metadata(&fp) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if let Some(ref m) = matcher {
            let Ok(rel) = fp.strip_prefix(&root) else {
                continue;
            };
            if !m.is_match(&rel.to_string_lossy().replace('\\', "/")) {
                continue;
            }
        }
        if max_file_size_bytes >= 0 && meta.len() > u64::try_from(max_file_size_bytes).unwrap_or(0)
        {
            continue;
        }
        let Some(vp) = (if virtual_mode {
            to_virt_path(&fp, &cwd)
        } else {
            Some(fp.to_string_lossy().into_owned())
        }) else {
            continue;
        };
        cands.push((fp, vp));
    }
    let finder = memmem::Finder::new(pattern.as_bytes());
    let limit = (max_count >= 0).then(|| usize::try_from(max_count).unwrap_or(0));
    let (mut hits, mut errs) = (Vec::new(), Vec::new());
    'chunks: for chunk in cands.chunks(64) {
        let outcomes: Vec<_> = if chunk.len() >= 8 {
            chunk
                .par_iter()
                .map(|(fp, vp)| grep_file(fp, vp, &pattern, &finder))
                .collect()
        } else {
            chunk
                .iter()
                .map(|(fp, vp)| grep_file(fp, vp, &pattern, &finder))
                .collect()
        };
        for (fhits, ferr) in outcomes {
            if let Some(e) = ferr {
                errs.push(Value::String(e));
                continue;
            }
            for (vp, ln, line) in fhits {
                if limit.is_some_and(|cap| hits.len() >= cap) {
                    truncated = true;
                    break 'chunks;
                }
                hits.push(json!([vp, ln, line]));
            }
        }
    }
    Ok(json!({ "matches": hits, "truncated": truncated, "file_errors": errs }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_and_newlines_match_spec() {
        let m = IncludeGlob::compile("*.py").expect("valid");
        assert!(m.is_match("a.py") && m.is_match(".github/a.py") && !m.is_match(".hidden.py"));
        let m2 = IncludeGlob::compile("**/*.py").expect("valid");
        assert!(m2.is_match("dir/a.py") && !m2.is_match(".github/a.py"));
        let m3 = IncludeGlob::compile("src/**/*.{ts,tsx}").expect("valid");
        assert!(m3.is_match("src/x/b.tsx") && !m3.is_match("src/.hidden/c.ts"));
        let m4 = IncludeGlob::compile("a/**").expect("valid");
        assert!(m4.is_match("a/b") && !m4.is_match("a") && !m4.is_match("a/.x"));
        let m5 = IncludeGlob::compile("*.{py").expect("valid");
        assert!(!m5.is_match("a.py") && m5.is_match("a.{py"));
        let m6 = IncludeGlob::compile("[a-").expect("valid");
        assert!(!m6.is_match("a") && !m6.is_match("["));
        assert!(IncludeGlob::compile("../*.py").is_err());
        assert_eq!(split_lines("a\r\nb\rc\n"), vec!["a", "b", "c"]);
    }
}
