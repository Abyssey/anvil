## `checkpoint-scanner` in Rust

![checkpoint-scanner report card](card.svg)

| | |
| --- | --- |
| Unit | `backend/app/domains/agent/sandbox/checkpoint_scanner.py` (Python) |
| Comparison | exact |
| Recorded cases matched | 92 / 92 |
| Speedup, call included | 2.9x (geometric mean) |
| Fallback to the original | 0.0% (0 of 92 recorded cases) |
| Switched on | on |
| End state | bindings: the bindings stay as public API: version and document them |

Note: error messages not compared: 78 recorded errors checked by class only ('record --messages' compares the text too)

| Function | Cases | Original per call | Rust per call | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `scan_workspace_entries` | 92 | 216.0 µs | 75.0 µs | 2.9x |

Measured with `rust-anything report` on Intel(R) Core(TM) i5-9400F CPU @ 2.90GHz, 6 cores, Linux: `diff` replays every recorded case, `bench` times them on both sides as callers call them. Reproduce: `rust-anything diff` and `rust-anything bench` in the crate folder.
