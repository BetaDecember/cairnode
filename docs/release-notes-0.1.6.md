# Cairnode 0.1.6

Patch release for the run-3 audit follow-up. macOS-only, unsigned source
release; distribution, signing, notarization, hardened runtime, and auto-update
remain out of scope.

## Fix

- **A stopped run no longer leaves a live permission card.** When an abort
  denied a pending permission request, main resolved the request with `deny`
  but no event reached the renderer, so the card kept showing Allow/Deny
  buttons after the run had stopped. The transcript fold now closes every
  unanswered permission card when the run ends and labels it **Denied**. A card
  the user already answered keeps its own decision.

## Verification

- `pnpm typecheck`, `pnpm test` (198 tests), `pnpm build`, and `pnpm test:ui`
  (4 tests) pass locally.
- New `src/renderer/src/lib/fold.test.ts` covers the pending card, an already
  answered card, and a fold with no card. The `pnpm test` glob now includes
  renderer library tests, so they run in CI.
- CI passes on PR #6 and on the release commit.

## Audit status

- This closes the last open hardening note from the run-3 follow-up that was a
  real defect. Two latent notes remain recorded, unchanged: `runAgent` resolves
  tools through the global `toolByName` registry rather than `options.tools`,
  and tool-call arguments are validated per tool rather than against a JSON
  schema. Neither affects current callers.
- Run-3's coverage ledger is unchanged: 16 `covered`, 5 `candidate`, as of
  `c3dbd61`. Promotion of the candidates still requires an independent run at
  the current source ref; `REMEDIATION-0.1.5.md` records the recommendation.
- No live Ollama, OpenAI-compatible, NIM, or other shared endpoint was contacted.
