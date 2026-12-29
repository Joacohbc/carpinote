---
name: cn-release
description: Publish a carpinote version - check that main is releasable, pick the semver tag, push it with the user's approval, follow the Release workflow and verify the published artifacts. Use when the user asks to release, tag or publish a version, or when a release workflow failed.
argument-hint: "[version, e.g. 0.1.19]"
---

# Release a version

**Entry rule:** the tag is the release. Pushing `vX.Y.Z` runs `.github/workflows/release.yml`, which publishes to every user and is offered to installed apps by the auto-update. Never push a tag without the user's explicit approval for that version.

Owner document: `.docs/releases.md` §3.

## Rules
- Tag only a commit of `main` that is already on `origin`, with green CI.
- Never commit a version bump: the repo stays at `0.1.0` and `.github/scripts/set-version.sh` stamps the version in the CI checkout.
- Tags are plain `vX.Y.Z`. The workflow ignores a suffix such as `-beta.1`.
- Never move or reuse a published tag: the installed app compares versions, so a fix is a new patch version.
- Artifact names are a contract with `install.sh` and `apps/desktop/src-tauri/src/update.rs` (`carpinote-<version>-linux-x86_64.AppImage` and its `.sha256`). Changing one means changing all three.
- A new package with its own version must be added to `set-version.sh`.

## Steps
1. `git fetch origin --tags`; find the last tag (`git tag --sort=-v:refname | head -1`) and list what changed (`git log <last>..origin/main --oneline`).
2. Check CI and bench of that commit: `gh run list --branch main --commit "$(git rev-parse origin/main)"`. A change of only docs or agent files does not run CI (`paths-ignore`); use the last commit that did.
3. If the format changed since the last tag, confirm that the version trigger is in `.docs/format.md` §2 and that `format-auditor` passed.
4. Propose the version and a summary of the changes, and ask for approval.
5. `git tag vX.Y.Z origin/main && git push origin vX.Y.Z`.
6. Follow it with `gh run watch <run id> --exit-status`.

## Verification
- `gh release view vX.Y.Z --json assets --jq '.assets[].name'` lists every artifact of the table in `.docs/releases.md` §3 (Linux, Windows, macOS and web).
- If a job failed for an external cause, use `gh run rerun <run id> --failed`: the publish job uploads with `--clobber`. If the code is wrong, fix it on `main` and release the next patch.
- capy does not follow releases: it adopts a commit through its `.capynote-rev`, in its own repository and only when the user asks.
