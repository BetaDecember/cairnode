# Cairnode 0.1.4

Remediation release for the run-3 audit. This is a macOS-only, unsigned source
release; distribution, signing, notarization, hardened runtime, and auto-update
remain out of scope.

## Fixes

- **Cancelled runs stop immediately.** The loop checked the abort signal at the
  top of a turn only. A batch of tool calls that was already streaming would
  execute every remaining call after the user pressed **Stop**. The loop now
  checks before each call and again after a permission prompt, and records a
  cancelled result for each skipped call so the transcript keeps a complete
  batch for the next turn.
- **Bash refuses to spawn after cancellation.** A direct `Bash` call with an
  already-aborted signal still started a shell because the spawn happened
  before the abort listener was installed. It now returns `Cancelled.` without
  spawning, and re-checks immediately after the listener is added to close the
  remaining window.
- **Stored sessions are validated, not trusted.** Loading a session now accepts
  only `user`, `assistant`, and `tool` messages with the fields the loop writes.
  A crafted or corrupted line can no longer become a planted system turn, and
  malformed messages are dropped instead of reaching the model. Session files
  are bounded at 64 MiB and opened with `O_NOFOLLOW`.
- **Session files are owner-only.** New files are created `0600`; an existing
  world-readable file is tightened on its next append. This closes the file-mode
  gap recorded in the run-3 hardening notes.
- **Grep worker refuses a swapped symlink leaf.** Main resolves and `lstat`s
  each candidate before handing the list to the worker, but the worker opened
  by path. A local writer could replace the leaf with a symlink in that window.
  `O_NOFOLLOW` makes the swap fail closed.
- **Project instructions escape bidi controls.** The review dialog rendered file
  bytes directly, so a bidirectional override could visually reorder the lines a
  person reviews and trusts. It now escapes controls the same way permission
  details do. The fingerprint and the bytes added to the system prompt are
  unchanged; only the display is escaped.

## Verification

- `pnpm typecheck`, `pnpm test` (173 tests), `pnpm build`, and `pnpm test:ui`
  (4 tests) pass locally.
- New regression tests cover: queued calls after an abort, direct pre-aborted
  Bash, stored role and shape rejection, symlinked session files, session modes,
  a symlink leaf swapped after validation, and the project-memory bidi escape in
  a real browser.
- CI passes on the release PR and the release commit.

## Audit status

- Run-3 confirmed `cairnode/agent/cancel-still-executes-queued-tool-calls`
  (medium) and `cairnode/renderer/project-memory-trust-bidi-reorder` (low). Both
  are fixed and covered by regression tests.
- The two `needs_validation` leads are treated as hardening, not findings:
  stored-session role provenance and the grep-worker leaf TOCTOU. The fixes
  above close the code paths without claiming the external writer was proven.
- Parent-directory TOCTOU in the filesystem tools and the plain opens in
  `memory.ts`/`trust.ts` remain recorded hardening notes; they are outside this
  release's confirmed findings.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted
  during this remediation.
