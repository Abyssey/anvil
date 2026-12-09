---
name: ui-improve
description: Enforce polished, accessible, design-system-compliant web UI (focus-visible, concentric radii, >=16px mobile inputs, hit-slop, tabular figures, design tokens, and component contracts). Use whenever creating, styling, refactoring, or auditing JSX/TSX/CSS web interfaces.
metadata:
  guard: systomic
---

# Web UI Quality & Design Engineering (`ui-improve`)

Follow these design-system and accessibility standards whenever building, styling, refactoring, or auditing web UI (`.tsx`, `.jsx`, `.css`, `.scss`, StyleX, CSS Modules, Tailwind, `cva`/`tv`).

## Core Design-Engineering Standards

1. **Keyboard & Focus Accessibility (`focus-visible`)**
   - Never strip focus indicators with `:focus { outline: none }` or `focus:outline-none`. Use `:focus-visible` / `focus-visible:` so keyboard users always see clear focus rings without mouse-click flash.
2. **Concentric Geometry (`concentric-radius`)**
   - Compute nested border radii so corners look optically parallel: `inner_radius = max(0, outer_radius - padding - border_width)` instead of copying the outer `rounded-*` class inside padded containers.
3. **Mobile Input Ergonomics (`input-font-size`) & Touch Targets (`hit-slop`)**
   - Keep `<input>`, `<textarea>`, and `<select>` font sizes at `>= 16px` on mobile viewports so browsers do not auto-zoom on focus.
   - Ensure small icon buttons, links, and compact controls (`< 24px`) extend their interactive hit area (padding or pseudo-element hit-slop) and stay keyboard-accessible.
4. **Typography, Alignment & Design Tokens (`tabular-nums`, `letter-spacing`, `no-hardcoded-values`)**
   - Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) on live counters, timers, badges, prices, and numeric table cells.
   - Use theme design tokens, CSS custom properties, or the spacing/color scale rather than raw `#hex` colors or arbitrary `px` values, and keep letter-spacing within `-2%` to `0%`.
5. **Viewport, Motion & Component Contracts (`prefer-dvh`, `animation-duration`, `max-blur`, `systomic`)**
   - Prefer `dvh` over `100vh` so mobile browser chrome never clips full-height layouts.
   - Keep transitions responsive (`<= 160ms` press, `<= 250ms` menus/popovers, `<= 300ms` default controls, `<= 500ms` modals), keep blur effects `<= 20px`, scale popovers from their trigger origin (`origin-aware-scale`), and respect existing design-system component contracts (`@systomic-parts`, `@systomic-inside`, `@systomic-allow`).

## Mode Respect & Verification Loop

Never attempt to bypass or force-change the active execution mode:

- **`Ask` mode (Read-Only)**:
  - Inspect relevant UI files with `ls`, `glob`, `grep`, and `read_file`.
  - Present concrete UX, accessibility, and styling issues with proposed code snippets in Korean, and ask the user to switch to `Plan` or `Auto` mode if they want edits applied.
- **`Plan` mode**:
  - Inspect first and write `/artifacts/implementation_plan.md` summarizing UI defects and planned edits; wait for user approval (`Proceed`), then apply edits and resolve every `[UI Quality Guard · systomic]` diagnostic before finishing.
- **`Auto` mode**:
  - Edit target UI files directly; `Systomic` (`Oxlint` + `Stylelint` `--fix`) runs automatically after `write_file` / `edit_file` on UI files. Inspect remaining `[UI Quality Guard · systomic]` diagnostics and fix all errors before ending your turn.
