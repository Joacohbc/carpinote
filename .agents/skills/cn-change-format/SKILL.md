---
name: cn-change-format
description: Change the .carpi format - zip entries, doc.json blocks/runs/chips, meta.json, versions, limits, associated files or git history - without losing data in older or newer readers and while staying byte-identical with capy. Use for edits in crates/carpinote-core, the editor's doc model, or capy's capy-note/app/src/notes.
---

# Change the note format

**Entry rule:** the format is a contract between capy and carpinote. A note written by one must open in the other, and no reader may drop what it does not understand (`.docs/format.md` §4).

## Rules
- **Five compatibility rules** (`.docs/format.md` §4): future version → read-only; unknown block/chip/meta fields preserved; associated `files` preserved; new content as image chips; thresholds warn and only device-safety checks block.
- **Versions:** v3 text+images, v4 video/audio, v5 reserved. Bump only when a reader that ignores the new data would show something wrong; document the trigger in §2.
- **Limits:** change them only in the core; JS reads `limits()`. capy consumes this repo's core and editor at the SHA in its `.capynote-rev`, so there is no second copy to keep in sync.
- **Stable output:** golden tests with a fixed clock for `note.md`, `doc.json` and the zip; capy's fixtures must stay byte-identical.
- **Zip:** reject absolute paths and `..`; plain names when writing to disk; thresholds warn before decompressing; cut an entry that inflates past its declared size; already-compressed extensions go `stored`.
- **History:** `main` + `refs/capy/tip`, ≤ 80 commits, trailers preserved when squashing; a large bundle only warns; a broken bundle is kept intact.

## Steps
1. `cn-load-context` (format and history rows).
2. Write the failing tests first: the new behavior, plus a round trip through a reader that does not know it (fields and files survive).
3. Change the core (and the editor model if blocks/runs change).
4. Update `.docs/format.md` and `.docs/context.md`; add a `Dn` if the change is structural.

## Verification
- `format-auditor` on the diff.
- `cargo test -p carpinote-core -p carpinote-history -p carpinote-wasm`, then the WASM build and `pnpm --filter carpinote-core-wasm test`; editor golden tests.
- `security-auditor` if parsing changed.
