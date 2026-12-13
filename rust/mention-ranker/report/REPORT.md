## `mention-ranker` in Rust

![mention-ranker report card](card.svg)

| | |
| --- | --- |
| Unit | `backend/app/domains/workspace/mention_ranker.py` (Python) |
| Comparison | exact |
| Recorded cases matched | 140 / 140 |
| Speedup, call included | 6.9x (geometric mean) |
| Fallback to the original | 0.0% (0 of 140 recorded cases) |
| Switched on | on |
| End state | bindings: the bindings stay as public API: version and document them |

Note: error messages not compared: 76 recorded errors checked by class only ('record --messages' compares the text too)

| Function | Cases | Original per call | Rust per call | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `rank_mention_indices` | 140 | 230.0 µs | 33.5 µs | 6.9x |

Measured with `rust-anything report` on Intel(R) Core(TM) i5-9400F CPU @ 2.90GHz, 6 cores, Linux: `diff` replays every recorded case, `bench` times them on both sides as callers call them. Reproduce: `rust-anything diff` and `rust-anything bench` in the crate folder.
