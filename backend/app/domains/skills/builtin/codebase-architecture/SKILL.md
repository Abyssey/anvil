---
name: codebase-architecture
description: Design and refactor modular boundaries using Deep Modules, single-owner seams, self-explanatory file sizing (<400/<800 LOC), Subtract Before You Add, and fresh-context Red Team review.
---

# Codebase Architecture & Red-Team Checklist (`codebase-architecture`)

Use this skill when designing module boundaries, splitting/merging files, pruning barrel exports, or evaluating refactoring plans before editing code.

## 1. Deep Modules vs. Shallow Pass-Throughs (Deletion Test)
- **Deep Module**: Small, explicit public interface hiding non-trivial state transitions, concurrency, or domain invariants.
- **Deletion Test**: Before keeping or adding a wrapper/port/helper, ask *"If I delete this layer and let callers call the target directly, does any invariant break?"* If not, delete or inline it.
- **No Hypothetical Seams ("One adapter = fake seam")**: Never introduce a `Protocol` or `ports.py` wrapping a single concrete implementation. Wait until a real second implementation or cross-boundary cycle demands decoupling, or pass a narrow callback (`Callable[[...], ...]`).

## 2. File Sizing, Folder Flatness & Barrel Hygiene
- **Line Caps**: Keep non-test frontend UI modules `< 400` LOC and complex backend domain services `<= 800` LOC; when a module is split, move pure computation out so owners stay crisp.
- **7±2 Folder Rule & Self-Explanatory Names**: Name files by responsibility (`repo_map.py`, `git_evidence.py`) and match component filenames to exported symbols (`SubagentGroupView.tsx`). Do not scatter flat domains into 1-file subdirectories that strip domain clarity.
- **Narrow Barrels**: Only export symbols actually consumed outside the feature/package. Eliminate circular imports (`toolCallGrouping <-> toolCallGroups`, `A <-> B`) before changing callers.

## 3. Subtract Before You Add
1. Delete unreferenced functions, dead error classes, unused container fields, and reflection shims (`inspect.signature`/`getattr` workarounds) **before** designing new abstractions.
2. Fix test-double signatures to match real contracts instead of hacking runtime reflection in production code.
3. Never duplicate a config parser across domains (`skill-settings.json` lives solely in `SkillStore`); guard agent self-modification of governance/verifier files.

## 4. Doubt-Driven Fresh-Context Red Team (`DOUBT`)
Before committing to a structural refactor, stress-test every proposed change in a clean read-only mindset:
1. Check actual callers & line counts rather than assumptions (`grep`, AST checks).
2. Disprove changes that add boilerplate (`ports.py`), break test isolation, invert dependency direction, or exceed module LOC limits.
3. Verify the exact boundary in architecture tests (`test_architecture_boundaries.py`, `architectureBoundaries.test.ts`, cycle checks) so fixed leaks stay closed permanently.
