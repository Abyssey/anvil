---
name: grill-me
description: Interview the user relentlessly through branching design decisions before implementation, verifying repository facts read-only first so every choice reaches shared clarity.
---

# Design Alignment Interview (`grill-me`)

Use this skill when the user invokes `/grill-me` or asks to resolve ambiguous architecture, UX, or behavior decisions before writing code.

## 1. Read First, Ask Only Real Decisions
1. Before asking a single question, inspect the relevant codebase files read-only (`ls`, `glob`, `grep`, `read_file`, or `explorer`) to learn existing constraints, types, naming patterns, and integration seams.
2. Never ask questions whose answer already lives in the code or `AGENTS.md`. State what you observed briefly in Korean (`한국어`), then surface only genuine design choices or trade-offs.

## 2. Branch-by-Branch `ask_user` Loop
1. Ask **1 to 3 focused questions per round** using `ask_user`.
2. For each question, order concrete options with your recommended choice first (`recommended=true` / `(Recommended)` prefix) and explain the trade-off briefly so the user can pick quickly. Do not include an `"Other"` option (the UI already adds free-form input).
3. If an answer opens downstream branches or unresolved edge cases, probe those in the next round instead of guessing silent defaults.

## 3. Keep Edits Locked Until Aligned
- Do **not** edit workspace files, run build/modify commands, or commit changes while open design decisions remain unconfirmed.
- Once all branches are resolved:
  - In `Plan` mode: write `/artifacts/implementation_plan.md` capturing every decided choice cleanly for approval.
  - In `Ask` or `Auto` mode: present a concise Korean decision summary (target files, chosen behavior, verification plan) and confirm whether to proceed or wait for follow-up.
