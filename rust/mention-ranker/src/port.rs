//! The Rust port of `backend/app/domains/workspace/mention_ranker.py`.
//!
//! Single-pass ASCII fast-path @-mention scorer with O(N + K log K) top-K selection.

#![forbid(unsafe_code)]

fn py_strip(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || matches!(c, '\x1c'..='\x1f'))
}

fn fill_lower(src: &str, buf: &mut String) {
    buf.clear();
    if src.is_ascii() {
        buf.extend(src.bytes().map(|b| b.to_ascii_lowercase() as char));
    } else {
        for c in src.chars() {
            buf.extend(c.to_lowercase());
        }
    }
}

fn is_subseq(needle: &str, hay: &str) -> bool {
    if needle.is_empty() || needle.contains(' ') {
        return false;
    }
    if needle.is_ascii() && hay.is_ascii() {
        let (nb, hb, mut hi) = (needle.as_bytes(), hay.as_bytes(), 0usize);
        for &t in nb {
            let Some(pos) = hb[hi..].iter().position(|&b| b == t) else {
                return false;
            };
            hi += pos + 1;
        }
        return true;
    }
    let mut it = hay.chars();
    needle.chars().all(|t| it.any(|c| c == t))
}

fn rank_lower(low: &str, needle: &str) -> Option<usize> {
    let base = low.rsplit('/').next().unwrap_or(low);
    if base.starts_with(needle) {
        Some(0)
    } else if low.starts_with(needle) {
        Some(1)
    } else if base.contains(needle) {
        Some(2)
    } else if low.contains(needle) {
        Some(3)
    } else if is_subseq(needle, low) {
        Some(4)
    } else {
        None
    }
}

/// Port of `rank_mention_indices` (`backend/app/domains/workspace/mention_ranker.py`).
pub fn rank_mention_indices(
    paths: Vec<String>,
    is_dir_flags: Vec<bool>,
    query: String,
    limit: i64,
) -> Result<Vec<i64>, String> {
    if paths.len() != is_dir_flags.len() {
        return Err("ValueError: paths and is_dir_flags must have equal length".to_string());
    }
    let cap = if limit <= 0 {
        0
    } else {
        usize::try_from(limit)
            .unwrap_or(paths.len())
            .min(paths.len())
    };
    if cap == 0 {
        return Ok(Vec::new());
    }
    let mut needle = String::new();
    fill_lower(py_strip(&query).trim_start_matches('/'), &mut needle);
    let mut low = String::with_capacity(128);
    let mut ranked: Vec<(usize, usize, usize, String, usize)> = Vec::new();
    for (idx, (rel, &is_dir)) in paths.iter().zip(is_dir_flags.iter()).enumerate() {
        fill_lower(rel, &mut low);
        let char_len = if rel.is_ascii() {
            rel.len()
        } else {
            rel.chars().count()
        };
        if needle.is_empty() {
            let depth = rel.bytes().filter(|&b| b == b'/').count();
            let ko = if depth == 0 && is_dir {
                0
            } else if depth == 0 {
                1
            } else {
                2
            };
            ranked.push((depth, ko, char_len, low.clone(), idx));
        } else if let Some(rank) = rank_lower(&low, &needle) {
            ranked.push((rank, char_len, usize::from(is_dir), low.clone(), idx));
        }
    }
    if ranked.len() > cap {
        ranked.select_nth_unstable(cap);
        ranked.truncate(cap);
    }
    ranked.sort_unstable();
    Ok(ranked
        .into_iter()
        .map(|r| i64::try_from(r.4).unwrap_or(0))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_prefix_before_substring_and_subsequence() {
        let paths = vec![
            "a/b/c_foo.ts".into(),
            "src/foo_bar.ts".into(),
            "foo/index.ts".into(),
            "src/f_o_o.ts".into(),
        ];
        let out = rank_mention_indices(paths, vec![false; 4], "foo".into(), 10).expect("ok");
        assert_eq!(out, vec![1, 2, 0, 3]);
    }
}
