"""Pure plain-data @-mention candidate ranking kernel (PyO3 acceleration seam)."""

from __future__ import annotations


def _is_subsequence(needle: str, haystack: str) -> bool:
    if not needle or " " in needle:
        return False
    it = iter(haystack)
    return all(ch in it for ch in needle)


def _mention_rank(rel: str, needle: str) -> int | None:
    low = rel.lower()
    base = low.rsplit("/", 1)[-1]
    if base.startswith(needle):
        return 0
    if low.startswith(needle):
        return 1
    if needle in base:
        return 2
    if needle in low:
        return 3
    if _is_subsequence(needle, low):
        return 4
    return None


def rank_mention_indices(
    paths: list[str],
    is_dir_flags: list[bool],
    query: str,
    limit: int,
) -> list[int]:
    """Return top *limit* candidate indices sorted by @-mention relevance."""
    if len(paths) != len(is_dir_flags):
        msg = "paths and is_dir_flags must have equal length"
        raise ValueError(msg)
    cap = max(0, min(limit, len(paths)))
    if cap == 0:
        return []
    needle = query.strip().lstrip("/").lower()
    ranked: list[tuple[tuple[int, int, int, str, int], int]] = []
    if not needle:
        for idx, (rel, is_dir) in enumerate(zip(paths, is_dir_flags, strict=True)):
            depth = rel.count("/")
            kind_order = 0 if (depth == 0 and is_dir) else (1 if depth == 0 else 2)
            ranked.append(((depth, kind_order, len(rel), rel.lower(), idx), idx))
    else:
        for idx, (rel, is_dir) in enumerate(zip(paths, is_dir_flags, strict=True)):
            rank = _mention_rank(rel, needle)
            if rank is not None:
                kind_order = 1 if is_dir else 0
                ranked.append(((rank, len(rel), kind_order, rel.lower(), idx), idx))
    ranked.sort(key=lambda item: item[0])
    return [idx for _, idx in ranked[:cap]]
# >>> rust-anything: mention-ranker is on. `rust-anything disable ../../../../rust/mention-ranker` removes this block.
def _rust_anything_mention_ranker():
    import importlib, os, sys
    mode = os.environ.get("RUST_ANYTHING_MODE")
    if mode == "old" or os.environ.get("RUST_ANYTHING_UNIT_MENTION_RANKER") == "original":
        return
    at = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../rust/mention-ranker/python"))
    sys.path.insert(0, at)
    try:
        native = importlib.import_module("mention_ranker")
    except ImportError:
        if mode == "new":
            raise
        return
    finally:
        sys.path.remove(at)
    globals().update({name: getattr(native, name) for name in ["rank_mention_indices"]})


_rust_anything_mention_ranker()
del _rust_anything_mention_ranker
# <<< rust-anything: mention-ranker
