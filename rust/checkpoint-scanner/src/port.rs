//! The Rust port of `backend/app/domains/agent/sandbox/checkpoint_scanner.py`.
//!
//! Parallel workspace scanner with incremental stat-stamp fast-path, SHA-256 hashing,
//! and atomic content-addressed blob writes.

#![forbid(unsafe_code)]

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rayon::prelude::*;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

const HARD_MAX_FILES: usize = 50_000;
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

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

fn validate_abs_path(s: &str, label: &str) -> Result<PathBuf, String> {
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

#[cfg(unix)]
fn stat_info(meta: &fs::Metadata) -> (bool, i64, i64, [i64; 4]) {
    let size = i64::try_from(meta.size()).unwrap_or(0);
    let m_ns = i128::from(meta.mtime()) * 1_000_000_000 + i128::from(meta.mtime_nsec());
    let c_ns = i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec());
    let m_us = i64::try_from(m_ns.div_euclid(1_000)).unwrap_or(0);
    let c_us = i64::try_from(c_ns.div_euclid(1_000)).unwrap_or(0);
    (
        meta.is_file(),
        i64::from(meta.mode() & 0o7777),
        size,
        [m_us, c_us, size, i64::try_from(meta.ino()).unwrap_or(0)],
    )
}

#[cfg(not(unix))]
fn stat_info(meta: &fs::Metadata) -> (bool, i64, i64, [i64; 4]) {
    let size = i64::try_from(meta.len()).unwrap_or(0);
    (meta.is_file(), 0o644, size, [0, 0, size, 0])
}

fn sha256_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for b in Sha256::digest(bytes) {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn atomic_write_blob(blobs_dir: &Path, raw: &[u8]) -> std::io::Result<String> {
    let digest = sha256_hex(raw);
    let target = blobs_dir.join(&digest);
    if target.exists() {
        return Ok(digest);
    }
    let tmp = blobs_dir.join(format!(
        ".blob-{}-{}.tmp",
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let res = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(raw)?;
        drop(f);
        fs::rename(&tmp, &target)
    })();
    if let Err(err) = res {
        let _ = fs::remove_file(&tmp);
        if target.exists() {
            return Ok(digest);
        }
        return Err(err);
    }
    Ok(digest)
}

struct WorkItem {
    rel: String,
    full: PathBuf,
    mode: i64,
    stamp: [i64; 4],
    reused: Option<Value>,
}

struct WalkCtx<'a> {
    root: &'a Path,
    ignored: &'a HashSet<&'a str>,
    cap: usize,
    max_bytes: i64,
    allow_reuse: bool,
    base_h: Option<&'a Map<String, Value>>,
    base_s: Option<&'a Map<String, Value>>,
    cutoff_us: i64,
    scanned: usize,
    work: Vec<WorkItem>,
    skipped: BTreeSet<String>,
    truncated: bool,
}

fn walk_scan(dir: &Path, ctx: &mut WalkCtx<'_>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let (mut dirs, mut files) = (Vec::new(), Vec::new());
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        if ft.is_dir() {
            if !ctx.ignored.contains(name.as_str()) {
                dirs.push((name, path));
            }
        } else if !ft.is_symlink() || !fs::metadata(&path).is_ok_and(|m| m.is_dir()) {
            files.push((name, path));
        }
    }
    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    files.sort_by(|a, b| a.0.cmp(&b.0));
    for (fname, full) in files {
        if ctx.ignored.contains(fname.as_str()) {
            continue;
        }
        if ctx.scanned >= ctx.cap {
            ctx.truncated = true;
            return;
        }
        let Ok(rel_os) = full.strip_prefix(ctx.root) else {
            continue;
        };
        let rel = rel_os.to_string_lossy().replace('\\', "/");
        if fs::symlink_metadata(&full).is_ok_and(|m| m.file_type().is_symlink()) {
            ctx.skipped.insert(rel);
            continue;
        }
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        let (is_reg, mode, size, stamp) = stat_info(&meta);
        if !is_reg || size > ctx.max_bytes {
            if is_reg {
                ctx.skipped.insert(rel);
            }
            continue;
        }
        let reused = if ctx.allow_reuse
            && stamp[0] < ctx.cutoff_us
            && let (Some(bh), Some(bs)) = (ctx.base_h, ctx.base_s)
            && let (Some(hv), Some(sv)) = (bh.get(&rel), bs.get(&rel))
            && sv.as_array().is_some_and(|a| {
                a.len() == 4
                    && a.iter()
                        .zip(stamp.iter())
                        .all(|(v, &e)| v.as_i64() == Some(e))
            })
            && let Some(arr) = hv.as_array()
        {
            Some(Value::Array(arr.clone()))
        } else {
            None
        };
        ctx.work.push(WorkItem {
            rel,
            full,
            mode,
            stamp,
            reused,
        });
        ctx.scanned += 1;
    }
    for (_, d) in dirs {
        walk_scan(&d, ctx);
        if ctx.truncated {
            return;
        }
    }
}

/// Port of `scan_workspace_entries` (`backend/app/domains/agent/sandbox/checkpoint_scanner.py`).
pub fn scan_workspace_entries(
    workspace_dir: String,
    blobs_dir: Option<String>,
    ignored_names: Vec<String>,
    max_file_bytes: i64,
    max_scanned_files: i64,
    baseline_hashes: Value,
    baseline_stats: Value,
    baseline_cutoff_us: i64,
) -> Result<Value, String> {
    let root = validate_abs_path(&workspace_dir, "workspace_dir")?;
    let blobs = match blobs_dir.as_deref() {
        Some(p) if !p.is_empty() => Some(validate_abs_path(p, "blobs_dir")?),
        _ => None,
    };
    if !root.is_dir() {
        return Ok(json!({ "hashes": {}, "stats": {}, "skipped": [], "truncated": false }));
    }
    let ignored: HashSet<&str> = ignored_names.iter().map(String::as_str).collect();
    let cap = if max_scanned_files < 0 {
        HARD_MAX_FILES
    } else {
        usize::try_from(max_scanned_files)
            .unwrap_or(0)
            .min(HARD_MAX_FILES)
    };
    let mut ctx = WalkCtx {
        root: &root,
        ignored: &ignored,
        cap,
        max_bytes: max_file_bytes.max(0),
        allow_reuse: blobs.is_none() && baseline_cutoff_us > 0,
        base_h: baseline_hashes.as_object(),
        base_s: baseline_stats.as_object(),
        cutoff_us: baseline_cutoff_us,
        scanned: 0,
        work: Vec::new(),
        skipped: BTreeSet::new(),
        truncated: false,
    };
    walk_scan(&root, &mut ctx);
    let need_hash = ctx.work.iter().filter(|w| w.reused.is_none()).count();
    if need_hash > 0
        && let Some(ref dir) = blobs
    {
        let _ = fs::create_dir_all(dir);
    }
    let blobs_ref = blobs.as_deref();
    let process = |item: &WorkItem| -> Option<(String, Value, Option<[i64; 4]>)> {
        if let Some(ref v) = item.reused {
            return Some((item.rel.clone(), v.clone(), None));
        }
        let raw = fs::read(&item.full).ok()?;
        let sha = match blobs_ref {
            Some(dir) => atomic_write_blob(dir, &raw).ok()?,
            None => sha256_hex(&raw),
        };
        Some((item.rel.clone(), json!([sha, item.mode]), Some(item.stamp)))
    };
    let outcomes: Vec<_> = if need_hash >= 8 {
        ctx.work.par_iter().filter_map(process).collect()
    } else {
        ctx.work.iter().filter_map(process).collect()
    };
    let (mut hashes, mut stats) = (Map::new(), Map::new());
    for (rel, hval, stamp) in outcomes {
        hashes.insert(rel.clone(), hval);
        if let Some(st) = stamp {
            stats.insert(rel, json!(st));
        }
    }
    let skipped: Vec<Value> = ctx.skipped.into_iter().map(Value::String).collect();
    Ok(json!({ "hashes": hashes, "stats": stats, "skipped": skipped, "truncated": ctx.truncated }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_empty_matches_vector() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
