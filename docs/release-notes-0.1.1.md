# Cairnode 0.1.1

Security follow-up release. This is a macOS-only, unsigned source release;
distribution, signing, notarization, hardened runtime, and auto-update remain out
of scope.

## Security fixes

- **File tools.** Read, Write, Edit, Glob, and Grep now resolve real paths and
  refuse targets outside the session root, including symlinked ancestors and
  missing leaves. Reads are no-follow, regular-file-only, and byte-bounded.
  Grep regex evaluation runs in a killable worker with a 4-second limit.
- **Credentials.** The OpenAI-compatible API key is bound to the origin it was
  entered for. Changing the base URL to a different origin clears the key, a
  mismatched stored origin is refused, and a keyed plain-HTTP endpoint is
  refused unless it is loopback.
- **Diagnostics.** NIM/NVCF keys, exact configured secrets, any `Authorization`
  value, api-key fields, and `sk-`/`Bearer` forms are redacted before export.
- **Sessions.** No home-directory or launch-directory root is pre-approved. A
  new session requires the native folder picker, and a stored session
  re-approves only its own folder.
- **Renderer.** The packaged CSP keeps `connect-src 'self'`; HMR WebSocket
  sources are injected only by the dev server.
- **Bash.** The approval card remains approval-gated and now has a truncation
  marker regression test.

## Audit status

- Six findings from the first audit run were independently re-checked by fresh
  verifiers and rejected against this source.
- One new lead is disclosed as `needs_validation`: the Bash approval card does
  not strip Unicode bidi control characters, so a crafted command could display
  in a different visual order than the shell executes. An offline Chromium
  render confirmed the reordering; an end-to-end Electron and model-driven
  deception was not demonstrated. Review Bash commands carefully until this is
  addressed. A fix is planned for 0.1.2.
- One coverage gap is deferred: the native Ollama adapter's JSONL parser and
  tool-call mapping were not re-hunted in this quick pass.

## Verification

- `pnpm typecheck`, `pnpm test` (144 tests), and `pnpm build` pass locally.
- CI passes on the release commit.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted
  during the audit.
