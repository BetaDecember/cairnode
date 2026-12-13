# Cairnode 0.1.5

Hardening release for the run-3 audit follow-up. This is a macOS-only, unsigned
source release; distribution, signing, notarization, hardened runtime, and
auto-update remain out of scope.

## Fixes

- **File opens verify identity, not just the path.** Reads resolve containment
  again at open time and pin the inode across the open, so a parent directory
  swapped for a symlink or a leaf swapped after validation is refused. Writes
  resolve the parent again, re-check its inode, and create new files with
  `O_EXCL` so an unexpected file is never truncated. The same helper now backs
  session files, project instructions, and `trust.json`; trust reads are capped
  at 2 MiB and a symlinked trust file loses trust instead of being followed.
- **Provider responses are bounded.** The OpenAI-compatible adapter caps SSE
  line length, accumulated tool arguments, tool names, tool-call counts, model
  lists, and error bodies. The Ollama adapter uses the same bounded JSON and
  error reads and applies a timeout to list/inspect probes. Both adapters
  validate response shapes instead of casting malformed JSON.
- **Restoring a session is not folder approval.** `session:load` no longer adds
  the stored `meta.cwd` to the approved roots. After a restart the session shows
  **Approve folder**, and the native picker must select that same folder before
  tools, project instructions, mentions, send, or compaction are allowed. A
  session file edited outside the app cannot grant itself a new root.
- **Symlinked directories are not traversed.** `Glob` and `Grep` drop any path
  reached through a symlink, including one that points back inside the project.
  The grep worker also gets explicit heap limits.
- **Approval cards show what will run.** Write and Edit permission cards show a
  bounded preview of the payload; Bash shows the whole command up to a 64,000
  character execution cap instead of truncating the display. `allow_session` is
  renamed to `allow_run` and the button reads **Allow all Bash for this run**,
  matching the broker's per-run lifetime.
- **Display integrity.** Bidi controls are escaped in tool output, diff paths,
  cwd labels, session titles, notice text, and mention paths. Compaction
  summaries are assistant turns, so model-generated text does not inherit the
  authority of a real user message.
- **Window and CSP leftovers.** External links are parsed and limited to
  `https:`, webview attachment is refused, and the packaged app sends a CSP
  header that enforces `frame-ancestors 'none'` and `form-action 'none'` in
  addition to the meta baseline.

## Verification

- `pnpm typecheck`, `pnpm test` (195 tests), `pnpm build`, and `pnpm test:ui`
  (4 tests) pass locally.
- New regression tests cover: parent and leaf swaps for reads and writes,
  symlinked and oversized trust files, malformed provider shapes, oversized
  model lists, tool-call and stream bounds, overwrite previews, the per-run
  permission broker, and the assistant role for compaction summaries.
- CI passes on PR #5 (`7613403`) and on the release commit.

## Audit status

- Run-3 confirmed findings were fixed in 0.1.4; this release closes the
  remaining optional hardening notes from that remediation: parent-directory
  TOCTOU, plain opens in `memory.ts`/`trust.ts`, provider stream and probe
  bounds, Glob/Grep symlink traversal, the grep worker heap, session re-approval,
  approval-card previews, bidi in tool output, compaction-summary authority, and
  the window-open/CSP leftovers.
- The two `needs_validation` leads remain defense-in-depth, not proven
  cross-principal findings. No verdict is claimed beyond the source and local
  checks recorded in the audit artifacts.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted
  during this remediation.
