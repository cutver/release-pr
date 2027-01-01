# Architecture & Contract

`cutver/release-pr` implements [ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md):
a thin, zero-dependency GitHub Action adapter sitting strictly outside Cutver's Rust core.

---

## Design Boundary

- **Core owns release truth:** version deduction, manifest rewrites, changelog rendering, preflights,
  hooks, `[release_notes]` enforcement, `[gates]`, `[needs]`, tagging, and publish commands all stay
  inside `cutver`.
- **Adapter owns forge state:** deciding whether a push is a merged Release PR, pushing one rolling
  branch, opening/updating the PR body and label, and forwarding the merged commit to `release publish`.
- **Machine contract only:** every CLI invocation passes `--json --no-ci` and parses `schemaVersion: 1`
  stdout payloads and structured stderr envelopes, never scraping human terminal prose.

---

## Phase Routing & Clean No-Op Detection

1. `src/action.ts` (bundled into `dist/index.js`) resolves `HEAD` via `git rev-parse HEAD`.
2. In `mode: auto` or `mode: publish`, `findMergedReleasePr` queries GitHub for merged PRs associated
   with `HEAD`. A PR matches if its body contains a `cutver-release-pr` HTML metadata marker or if its
   head branch and label match the configured rolling track.
3. If matched, Phase B optionally runs `cutver gate verify --commit <HEAD> --json` when `verify-gates: true`,
   then runs `cutver release publish --tag <TAG> --commit <HEAD> --json` (plus `--package`, `--notes-file`,
   and `--require-gate` when applicable).
4. In `mode: notes-sync`, `src/notes-sync.ts` resolves either the explicit `tag` or modified release-note
   files for existing local tags in `HEAD` and invokes `cutver release notes-sync --json`.
5. Otherwise, in `mode: auto` or `mode: prepare`, Phase A runs `cutver release plan <level> --json`.
   Because `cutver release plan auto` proposes a patch bump even when `HEAD` sits directly on the current
   version tag, Phase A also checks `git rev-list --count <currentTag>..HEAD == 0` to exit cleanly as
   `noop` right after a release merges.

---

## Rolling Branch & Local Cleanliness

- **Branch naming:** `<branch-prefix>-<base-branch>` (default `cutver/release-main`), with optional
  `-<sanitized-package>` for independent workspaces and optional `-<channel>` for prerelease tracks.
- **No direct pushes to `base-branch`:** Phase A cuts the release commit locally on the checked-out
  `base-branch` (satisfying `[git] require_branch`), pushes `HEAD:refs/heads/<rolling-branch>` with
  `--force-with-lease`, and immediately resets the local checkout back to `startHead`.
- **Metadata marker:** Line 1 of the PR body embeds an HTML comment
  (`<!-- cutver-release-pr:v1 tag=<tag> branch=<branch> [package=<name>] -->`) so Phase A can carry forward
  notes across version escalations and Phase B can match merged Release PRs strictly to their rolling branch
  and package even if the PR title was edited. Custom templates preserve this marker automatically.

---

## Source Layout

| Module | Responsibility |
| :--- | :--- |
| [`src/main.ts`](../src/main.ts) | Bundled CLI entrypoint compiled by `@vercel/ncc` into [`dist/index.js`](../dist/index.js). |
| [`src/action.ts`](../src/action.ts) | Action facade, input parsing, version guards, `auto`/`prepare`/`promote`/`publish`/`notes-sync` routing, and outputs. |
| [`src/notes-sync.ts`](../src/notes-sync.ts) | Existing-tag release-note change detection and `cutver release notes-sync` dispatch. |
| [`src/phase-a.ts`](../src/phase-a.ts) | `release plan`, clean no-op check, notes preservation/seeding, local deferred bump, rolling push, PR upsert. |
| [`src/phase-b.ts`](../src/phase-b.ts) | Merged Release PR detection, optional `gate verify` check, notes file resolution, and `release publish`. |
| [`src/cutver-config.ts`](../src/cutver-config.ts) | Read-only scanner for `[release_notes].dir` and `[git].tag_prefix` in `cutver.toml`. |
| [`src/cutver.ts`](../src/cutver.ts) | Subprocess wrapper for `cutver --json --no-ci` and `git`, surfacing structured Cutver errors verbatim. |
| [`src/github.ts`](../src/github.ts) | Zero-dependency Node 24 `fetch` client for GitHub REST PR, label, and commit-PR endpoints. |
| [`src/pr-notes.ts`](../src/pr-notes.ts) | Trailing `## [Unreleased]` stripping, heading demotion, and changelog entry counting. |
| [`src/pr-template.ts`](../src/pr-template.ts) | Custom template loader (`pr-body-template` / auto-discovery) and marker-safe renderer. |
| [`src/pr-body.ts`](../src/pr-body.ts) | Rolling branch naming, HTML metadata marker codec, and Release PR body renderer. |
| [`src/gha.ts`](../src/gha.ts) | Minimal GitHub Actions input, output (`GITHUB_OUTPUT`), and log annotation helpers. |
| [`src/types.ts`](../src/types.ts) | Strict TypeScript domain types for Cutver's `schemaVersion: 1` contract and GitHub ports. |

---

## Related

- [Workflow Recipes](workflows.md)
- [Inputs & Outputs Reference](reference.md)
- [Notes, Gates & Permissions](safety-and-gates.md)
- [Back to README](../README.md)
