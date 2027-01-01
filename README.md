<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/cutver-mark-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/cutver-mark-light.svg">
  <img alt="Cutver logo: a geometric C monogram cleaved by a Larimar cyan diagonal blade" src="assets/cutver-mark-dark.svg" width="84" height="84" />
</picture>

# cutver/release-pr

Rolling Release PRs for GitHub Actions, built as a zero-dependency Node 24 adapter over [Cutver](https://github.com/cutver/cutver)'s
two-phase `schemaVersion: 1` `--json` contract. It opens and updates one Release PR on every push to `main`,
preserves reviewer edits to `.github/releases/<tag>.md`, promotes prerelease channels (`mode: promote`),
and publishes via `cutver release publish` on merge with zero forge logic inside `cutver`.

[![CI](https://github.com/cutver/release-pr/actions/workflows/ci.yml/badge.svg)](https://github.com/cutver/release-pr/actions/workflows/ci.yml)
[![Release](https://github.com/cutver/release-pr/actions/workflows/release.yml/badge.svg)](https://github.com/cutver/release-pr/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/cutver/release-pr?style=flat-square&labelColor=0b0e0f&color=096270&logo=github&logoColor=75ddea)](https://github.com/cutver/release-pr/releases)
[![released with: cutver](https://img.shields.io/badge/released%20with-cutver-096270?style=flat-square&labelColor=0b0e0f&logo=git&logoColor=75ddea)](https://github.com/cutver/cutver)
[![Runtime: Node 24](https://img.shields.io/badge/runtime-Node%2024%20(zero%20deps)-196942?style=flat-square&labelColor=0b0e0f&logo=node.js&logoColor=5cc489)](action.yml)
[![Cutver Contract: v1](https://img.shields.io/badge/cutver%20contract-schemaVersion%201-096270?style=flat-square&labelColor=0b0e0f)](https://github.com/cutver/cutver/blob/main/docs/internals/machine-contract.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-196942?style=flat-square&labelColor=0b0e0f)](LICENSE)

<p align="center">
  <a href="#quickstart">Quickstart</a> •
  <a href="#how-the-two-phases-work">Two phases</a> •
  <a href="#why-it-is-built-this-way">Why this design</a> •
  <a href="#documentation">Docs</a>
</p>

</div>

## Quickstart

Requires `cutver.toml` and Cutver `v2.2.0` or newer (`v2.3.0`+ for `mode: promote` and custom channels, `v2.4.0`+ for `package` and `mode: notes-sync`, `v2.5.0-rc.1`+ for `verify-gates`).
Add `.github/workflows/release-pr.yml`:

```yaml
name: Release PR

on:
  push:
    branches: [main]

permissions:
  contents: write
  pull-requests: write

jobs:
  release-pr:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - uses: cutver/setup@v1
        with:
          plugins: true

      - uses: cutver/release-pr@v1
        with:
          token: ${{ secrets.GITHUB_TOKEN }}
```

The first push with unreleased commits opens one PR labeled `cutver:release`; merging it runs `cutver release publish` and swaps the label to `cutver:released`.
Set `dry-run: true` to rehearse either phase without pushing branches, opening PRs, or tagging, and delete the workflow file to revert adoption.

> **Downstream workflows:** Pushes and tags created with the default `GITHUB_TOKEN` do not trigger
> other GitHub Actions workflows. Pass a GitHub App installation token in `token` (and to
> `actions/checkout`) when Release PRs must run CI checks or tags must trigger release pipelines.
> See [Workflow Recipes](docs/workflows.md).

---

## How the two phases work

Every push to `main` enters `mode: auto`, inspects `HEAD`, and runs the matching Cutver phase. Explicit `mode` values isolate `prepare`, `promote`, and `publish`:

| Phase | Trigger | What `cutver/release-pr` executes |
| :--- | :--- | :--- |
| **Phase A (`prepare`)** | Ordinary push (`mode: auto` or `prepare`) | Runs `cutver release plan <bump> --json`, exits `noop` if `HEAD` has zero commits past the current tag, preserves or seeds `.github/releases/<tag>.md`, runs `cutver release bump --defer-publish --no-push --json`, pushes one rolling branch (`cutver/release-<base>` or `cutver/release-<base>-<channel>`), and upserts the PR labeled `cutver:release` (using `.github/templates/cutver/RELEASE_PR.md` or `pr-body-template`, collapsing workspace `Files updated` lists above 15 entries). |
| **Phase A (`promote`)** | Manual dispatch or workflow trigger (`mode: promote`) | Runs `cutver release promote <channel> --defer-publish --no-push --json` even when `HEAD` has zero commits past the current prerelease tag, keeping Cutver's forward-only SemVer guards. Requires Cutver `v2.3.0`+. |
| **Phase B (`publish`)** | Merged Release PR on `main` (`mode: auto` or `publish`) | Detects the merged Release PR by its `cutver-release-pr` metadata marker (`tag`, rolling `branch`, and optional `package`), optionally runs `cutver gate verify --commit <SHA> --json` (`verify-gates: true`), runs `cutver release publish --tag <TAG> --commit <MERGE_SHA> [--package <NAME>] [--notes-file <PATH>] --json`, and replaces `cutver:release` with `cutver:released` (`published-label`) only after publish succeeds so failed runs stay visible for `--resume`. |
| **Notes Sync (`notes-sync`)** | Edits to `.github/releases/<tag>.md` or explicit `tag` (`mode: notes-sync`) | Runs `cutver release notes-sync --json` through a `forge.v1` plugin to update published release notes without rewriting Git tags, history, or attestations. Requires Cutver `v2.4.0`+. |

Standard `auto`, `prepare`, and `publish` require **Cutver `v2.2.0`+**. `mode: promote` and custom SemVer channels require **`v2.3.0`+**. Independent `package` releases and `mode: notes-sync` require **`v2.4.0`+**. `verify-gates: true` requires **`v2.5.0-rc.1`+**.

---

## Why it is built this way

| Guarantee | How `cutver/release-pr` enforces it |
| :--- | :--- |
| **Forge-agnostic core** | Zero HTTP clients, GitHub SDKs, or PR subcommands live in `cutver`. This action drives the CLI strictly over `--json` ([ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md)). |
| **One rolling Release PR** | Tracks a single branch per channel (`alpha`, `beta`, `rc`, `canary`, `preview`, `dev`, or stable), preserving the PR URL and review discussion across escalations, rendering custom PR templates, and swapping `cutver:release` to `cutver:released` on publish. |
| **Human edits preserved** | When `[release_notes]` is enabled, Phase A carries forward reviewer edits to `.github/releases/<tag>.md` from the rolling branch across new pushes and version escalations. |
| **No weakened gates** | `[preflight]`, `[hooks]`, `NO-BREAKING-CHANGE:`, `[gates]`, `[needs.publish]`, attestations, and `--resume` all execute unchanged through `cutver` itself. HTTP 403 PR-creation errors report the exact repository workflow permission setting to fix. |
| **Zero runtime dependencies** | Strict TypeScript bundled with `@vercel/ncc` into `dist/index.js` on Node 24, with zero runtime `dependencies`, zero `node_modules` at runtime, and outbound HTTP calls limited to GitHub REST endpoints for PRs and labels. |

---

## Documentation

| Area | Guides & References |
| :--- | :--- |
| **Workflows & Configuration** | [Workflow Recipes](docs/workflows.md) · [Inputs & Outputs Reference](docs/reference.md) |
| **Safety & Architecture** | [Notes, Gates & Permissions](docs/safety-and-gates.md) · [Architecture & Contract](docs/architecture.md) |
| **Contributing & Checks** | Run `CUTVER_BIN=/path/to/cutver pnpm run check` (typecheck, unit/contract/E2E tests, and bundle parity) · Report bugs or proposals via `.github/ISSUE_TEMPLATE/` |
| **Cutver Ecosystem** | [Cutver Engine](https://github.com/cutver/cutver) · [Release PR Integration Guide](https://github.com/cutver/cutver/blob/main/docs/integrations/release-pr-workflow.md) · [cutver/setup](https://github.com/cutver/setup) · [Machine Contract](https://github.com/cutver/cutver/blob/main/docs/internals/machine-contract.md) · [ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md) |

---

## License

MIT © [Cutver Authors](https://github.com/cutver/cutver) & [Row0902](https://github.com/Row0902)
