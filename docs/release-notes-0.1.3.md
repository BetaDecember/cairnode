# Cairnode 0.1.3

Hardening follow-up release. This is a macOS-only, unsigned source release;
distribution, signing, notarization, hardened runtime, and auto-update remain out
of scope.

## Hardening

- **Ollama stream parser.** Malformed JSONL now raises a `ProviderError` instead
  of leaking a raw `SyntaxError`; non-object records are rejected; a final
  record without a trailing newline is processed; and a single line is bounded
  at 1,000,000 characters. New adapter tests cover fragmented thinking, text,
  tool calls, usage, malformed chunks, the trailing line, the line bound, and
  request mapping.
- **Provider settings.** Base URLs are canonicalized to origin plus path,
  dropping credentials, query strings, and fragments. Main now re-checks the
  key transport rule on save instead of trusting the Settings dialog, so direct
  IPC cannot store or keep a key for a remote plain-HTTP endpoint. Clearing a
  key, or changing the endpoint in a way that drops it, stays allowed. A
  bounded history of rotated keys keeps diagnostics redaction effective.
- **Diagnostics.** Redaction now covers quoted JSON `Authorization` and api-key
  fields, redacts configured model IDs, and compares paths case-insensitively
  and across the macOS `/private` alias.
- **Filesystem tools.** Write opens with `O_NONBLOCK` and refuses any
  non-regular target, including FIFOs. Grep re-checks the opened descriptor and
  reads no more than the size it observed, so a file that grows after
  enumeration cannot exceed the byte bound. Glob rejects brace alternatives
  that walk to a parent, patterns longer than 512 characters or with more than
  6 brace groups, and backslash separators; its walk is also capped.
- **Memory IPC.** `memory:status` and `memory:trust` now require the session
  root to have been approved in this run.
- **Renderer CSP.** The packaged policy adds `object-src 'none'` and
  `base-uri 'none'`; dev WebSocket access is limited to the fixed HMR port.
- **CI.** Actions are pinned to commit SHAs, pnpm to 11.19.0, and checkout no
  longer persists credentials. The unused `diff2html` dependency and the inert
  pnpm release-age exclusion are removed.
- **Docs.** The README now describes real-path containment and the
  8,000-character Bash display truncation accurately.

## Verification

- `pnpm typecheck`, `pnpm test` (166 tests), `pnpm build`, and `pnpm test:ui`
  (3 tests) pass locally.
- CI passes on the release PR and the release commit.

## Audit status

- The run-2 deferred coverage unit for the native Ollama adapter is closed by
  source review and adapter tests. It was a coverage gap, not a confirmed
  finding.
- The six run-1 findings remain independently rejected from run 2.
- The Bash bidi lead remains `needs_validation`. 0.1.2 escaped the display
  path; it did not add the end-to-end Electron and model-driven deception test.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted
  during this hardening work.
