---
name: cn-load-context
description: Read the carpinote documentation that governs the code you are about to touch, and only that. Maps an area (core zip/limits/compatibility, history, WASM bindings, editor model, NoteHost and hosts, UI and i18n, attachments, security, performance, releases) to the .docs/ sections, glossary terms, open roadmap decisions and action skills that apply. Use before planning or editing code, and from code-reviewer/doc-editor to find which docs a diff can make stale.
---

# Load the context for a change

Goal: before writing code, know the format rules, architectural boundaries and open decisions of the area you will touch, without reading all of `.docs/`.

## Steps

1. **Name the areas.** From the task or the files you expect to change, pick every matching row below.
2. **Read `AGENTS.md`** if it is not already in context.
3. **Read only the listed sections** of each area.
4. **Look up domain terms** in `.docs/context.md` and use those exact names in code (`chip`, `files`, `checkpoint`, `host`).
5. **Check `.docs/roadmap.md`:** an open decision under "Decisiones abiertas" that blocks the task means **stop and ask the user**; a backlog item the task finishes must be deleted at the end.
6. **Read the code you will change**, plus one existing example of the same kind to match its idiom.

## Area → documents & action skills

| Area | Read |
| --- | --- |
| Zip, `doc.json`, `meta.json`, versions, limits (`crates/carpinote-core`) | `.docs/format.md` §1–§5, `.docs/architecture.md` D2, D5, D7, D46; skill `cn-change-format`; agent `format-auditor` |
| History, checkpoints, bundles, trailers (`crates/carpinote-history`, `packages/editor/src/history`) | `.docs/format.md` §6, `.docs/architecture.md` D6, D14, D24, D29; skill `cn-change-format` |
| WASM bindings (`crates/carpinote-wasm`, `packages/core-wasm`) | `.docs/architecture.md` §2, §5, D3, D13; `.docs/code-conventions.md` §1–§2 |
| Editor model, markdown, DOM, paste, undo (`packages/editor`) | `.docs/architecture.md` §4, D2, D22, D41, D42; `.docs/code-conventions.md` §3; `.docs/format.md` §5 |
| `NoteHost`, web/desktop/capy hosts (`apps/*`) | `.docs/architecture.md` §3, D4, D15–D19, D23, D25; skill `cn-add-host-capability` |
| UI, tokens, themes, visible strings | `.docs/design.md`, `.docs/i18n.md`, `.docs/architecture.md` D36, D37 |
| Preferences and shortcuts | `.docs/architecture.md` D30, D32 |
| CI, releases, installers, auto-update, bench | `.docs/releases.md`, `.docs/architecture.md` D12, D20, D21, D26; skill `cn-release` |
| Dependencies, copied code, fonts, icons | `.docs/third-party.md`; skills `cn-best-practices`, `cn-research` |
| New attachment kinds (annotations, Excalidraw, Mermaid) | `.docs/format.md` §4, `.docs/architecture.md` D5, D10, D27–D29, D31, D34, D35; skill `cn-add-chip-kind` |
| Untrusted input, CSP, offline, file writes | `.docs/security.md`; agent `security-auditor` |
| Keystroke latency, load time, bundle size | `.docs/architecture.md` §4, `.docs/releases.md` §4; agent `perf-gate` |
| Tests | `.docs/testing.md` |
| Roadmap points | `.docs/roadmap.md`; skill `cn-task` |

The same table tells `code-reviewer` and `doc-editor` which documents a change can make stale.

## Output

Report in 4–6 lines:
- the areas and `.docs/` files read;
- the rules that constrain this task (with doc references);
- open roadmap decisions that touch it;
- any contradiction between `.docs/` and code (the code wins; flag the doc for `doc-editor`).
