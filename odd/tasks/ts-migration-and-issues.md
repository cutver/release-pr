# Migrate `cutver/release-pr` to Strict TypeScript (`@vercel/ncc`) and Fix Issues #1, #2, #3

Objective: Replicate `cutver/setup`'s strict TypeScript + `@vercel/ncc` build (`node24`, `dist/index.js`, zero runtime dependencies) while enforcing `clean-code-architecture`, and resolve open issues #1, #2, and #3.
Branch: `feat/ts-migration-and-issues-1-2-3` | Delivery strategy: `ask-on-risk` | Test runner: `pnpm run check`

## Specs

- **S1 — Strict TypeScript + `@vercel/ncc` parity & clean code**: Mirror `cutver/setup` (`pnpm`, `typescript` strict with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `@vercel/ncc` compiling `src/main.ts` -> `dist/index.js` on `runs.using: "node24"`). Keep zero runtime `dependencies` in `package.json`. Apply `clean-code-architecture`: English-only declarative naming, flat control flow (max nesting 2, zero `if-else` chains), functions `<= 50` lines, files `<= 400` lines, explicit error handling (no empty `catch {}`), zero `console.log`/`TODO`/`FIXME`, coverage floor `>= 80%` (optimal `>= 90%`, target `>= 95%`).
- **S2 — Issue #1 (Phase B channel isolation & dynamic `tag_prefix`)**:
  - `findMergedReleasePr` must match a merged Release PR only when `marker.branch === expectedBranch` (falling back to `matchesBranch && hasLabel` only when no marker is present).
  - `runPhaseB` must derive `version` from `result.version` when available or strip the repository's configured `[git] tag_prefix` from `cutver.toml` (default `"v"`) instead of assuming `^v`.
- **S3 — Issue #3 (actionable HTTP 403 PR creation error)**:
  - When `POST /repos/{owner}/{repo}/pulls` returns HTTP `403` and the response message contains `"GitHub Actions is not permitted to create or approve pull requests"`, preserve the original status/message and append remediation pointing to: `Settings -> Actions -> General -> Workflow permissions -> Allow GitHub Actions to create and approve pull requests`, plus mentioning passing a GitHub App installation token in `token`.
  - Do not swallow 403 errors, add silent retries, or alter unrelated 403 responses.
- **S4 — Issue #2 + Engram #429 (Release PR body layout, full plan surface & custom templates)**:
  - Line 1: `<!-- cutver-release-pr:v1 tag=<tag> branch=<branch> -->` (always enforced/prepended when a custom template omits it).
  - Lead: `## Release \`<tag>\`` + `Merge this PR to publish \`<tag>\` (\`<from>\` -> \`<to>\`, \`<level>\`) from \`<base>\`.`
  - `> [!WARNING]` immediately below the lead for `blockerMessage` and `plan.blockers`.
  - Compact summary table: `Version`, `Tag`, `Floating tag` (when set), `Target branch`, `Rolling branch`, `Base commit`.
  - `### Files updated` combining `plan.manifests` and `plan.changelog`.
  - `### On merge (Phase B)`: exact `cutver release publish --tag <tag>` action plus `plan.preflight`, `plan.phases` (publish steps, omitting direct-bump `"push branch ..."` noise), `plan.artifacts`, `plan.gates`, and `plan.needs` (each rendered only when populated; zero empty tables).
  - `### Release notes`: direct edit link `../edit/<branch>/<notesPath>` when `notesPath` exists, `<details open>` (collapsed `<details>` when `> 20` entries, showing counts in `<summary>`) wrapping sanitized `plan.notes` (strip trailing `## [Unreleased]` and demote headings to prevent H2-inside-H3 outline clashes). Also strip trailing `## [Unreleased]` when Phase A seeds `.github/releases/<tag>.md`.
  - Collapsed footer `<details><summary>How this PR works and recovery</summary>` explaining rolling updates (human notes edits preserved) and `cutver release publish --resume --tag <tag> --commit <merge_sha>`.
  - Optional `pr-body-template` input in `action.yml`, auto-discovery of `.github/templates/cutver/RELEASE_PR.md`, hard error on missing explicit path, verified `schemaVersion: 1` plan fields only.

## Tasks

- **T1** (`S1`, route: inline, status: done, commit: `4a70b59`): Migrated `src/*.mjs` and `tests/*.test.mjs` to strict TypeScript + `@vercel/ncc`, updated `action.yml`, `cutver.toml`, `ci.yml`, `release.yml`, `docs/architecture.md`, built `dist/index.js` (19 kB). `pnpm run check`: exit 0 (`5/5` tests), smoke test `INPUT_MODE=invalid node dist/index.js`: exit 1 with `::error::Invalid mode 'invalid'`.
- **T2** (`S2`, `S3`, route: inline, status: done): RED->GREEN fixes for Issues #1 (`src/phase-b.ts`: `marker.branch === expectedBranch`, dynamic `tag_prefix` from `cutver.toml`, `result.version` precedence) and #3 (`src/github.ts`: actionable HTTP 403 PR-creation remediation). `pnpm run check`: exit 0 (`11/11` tests, 20 kB `dist/index.js`).
- **T3** (`S4`, route: inline, status: in_progress): TDD implementation of `src/pr-notes.ts`, `src/pr-template.ts`, upgraded `src/pr-body.ts`, Phase A seeding sanitization, `pr-body-template` wiring, docs updates, extra unit tests for `>= 90-95%` coverage, `audit_slop.py`, `check_coverage.py`, and bundle smoke test.

## Log

- **L1 (2026-12-27)**: User requested reviewing Engram memories and the 3 open issues on `cutver/release-pr`, initially asked about Bun, then decided: `"Vamos a mantenerla en Node."` and `"No me gusta que esté escrita en JavaScript directamente. Porque, por ejemplo, en la action setup que tenemos, que setea la herramienta en el CI de GitHub, utilizamos TypeScript para escribirla. Y utilizamos la herramienta de Vercel para compilar ese código."` After reviewing the 3-phase plan, user approved: `"Sí, recuerda utilizar mi skill de clean code."`
- **L2 (2026-12-27)**: User additionally asked to search the npm registry for official GitHub Actions libraries we might be missing (for reporting/recommendation, without altering the zero-runtime-deps scope of this plan).
- **L3 (2026-12-27)**: Created branch `feat/ts-migration-and-issues-1-2-3` off `main` (`bd77379`).
- **L4 (2026-12-27)**: T1 GREEN (`4a70b59`): `tsc --noEmit` clean (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`, `verbatimModuleSyntax`), `node --test` 5/5 pass, `ncc build` 19 kB `dist/index.js`. Zero runtime `dependencies` in `package.json`.
- **L5 (2026-12-27)**: T2 RED->GREEN: initial `tests/phase_b_and_github.test.ts` reproduced cross-channel match (`12 !== 11`, `20 !== 21`), `pkg-v1.0.0` version stripping, and missing 403 remediation. After fixes in `src/phase-b.ts` and `src/github.ts`, `pnpm run check` exited 0 (`11/11` tests pass, 20 kB `dist/index.js`). User also requested following `work-unit-commits` for commits.
