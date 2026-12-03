# Cairnode 0.1.2

Security follow-up release. This is a macOS-only, unsigned source release;
distribution, signing, notarization, hardened runtime, and auto-update remain out
of scope.

## Security fix

- **Bash approval display.** The approval card now escapes Unicode bidirectional
  controls instead of rendering them invisibly: U+061C, U+200E, U+200F,
  U+202A–U+202E, and U+2066–U+2069. A command such as `cp <RLO>secret.txt
  public.txt` is shown with a visible `\u202E` marker, in logical order, while
  the shell still receives the original code points.
- The same display-only escape is applied to the transcript tool summary and to
  the card's fallback text, so a model-supplied path or pattern cannot reorder
  the review surface either.
- The executed command is unchanged; only the human-review text is escaped.

This addresses the `cairnode/tools/bash-approval-card-bidi-spoof` lead disclosed
in 0.1.1 as `needs_validation`. It was not a confirmed finding: the earlier audit
confirmed the reordering in an offline Chromium render but did not demonstrate a
model-driven end-to-end deception.

## Verification

- `pnpm typecheck`, `pnpm test` (151 tests), and `pnpm build` pass.
- `pnpm test:ui` renders the real `PermissionCard` in the component gallery and
  asserts that it shows `\u202E` as text and contains no raw bidi control. Both
  light and dark snapshots pass.
- Core tests cover the escape helper, the Bash summary/detail, and the
  `permission_request` event path. The loop test denies the call, so no command
  from the test is executed.
- CI passes on the fix PR and the release commit.

## Audit status

- The six run-1 findings remain independently rejected from run 2.
- The bidi lead is addressed by this release and is no longer open; it was not
  reclassified as a confirmed finding.
- The native Ollama adapter remains a deferred coverage unit from the run-2
  quick profile and is still a candidate for the next full run.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted
  during the audit or this fix.
