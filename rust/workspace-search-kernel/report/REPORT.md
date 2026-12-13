## `workspace-search-kernel` in Rust

![workspace-search-kernel report card](card.svg)

| | |
| --- | --- |
| Unit | `backend/app/domains/agent/sandbox/search_kernel.py` (Python) |
| Comparison | exact |
| Recorded cases matched | 232 / 232 |
| Speedup, call included | 4.8x (geometric mean) |
| Fallback to the original | 0.0% (0 of 232 recorded cases) |
| Switched on | on |
| End state | bindings: the bindings stay as public API: version and document them |

Note: error messages not compared: 190 recorded errors checked by class only ('record --messages' compares the text too)

| Function | Cases | Original per call | Rust per call | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `glob_workspace_files` | 101 | 336.7 µs | 56.8 µs | 5.9x |
| `grep_workspace_files` | 131 | 302.7 µs | 79.0 µs | 3.8x |

Measured with `rust-anything report` on Intel(R) Core(TM) i5-9400F CPU @ 2.90GHz, 6 cores, Linux: `diff` replays every recorded case, `bench` times them on both sides as callers call them. Reproduce: `rust-anything diff` and `rust-anything bench` in the crate folder.
