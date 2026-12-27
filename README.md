<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/cutver-mark-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/cutver-mark-light.svg">
  <img alt="Cutver logo: a geometric C monogram combined with an emerald green verified release checkmark, separated by an atomic 45-degree cut" src="assets/cutver-mark-dark.svg" width="84" height="84" />
</picture>

# cutver/release-pr

Rolling Release PRs for GitHub Actions — a zero-dependency Node 24 adapter over [Cutver](https://github.com/cutver/cutver)'s
two-phase `schemaVersion: 1` `--json` contract. Open and update one Release PR on every push to `main`,
edit release notes in place on the PR branch, and publish cleanly on merge with zero forge logic inside `cutver`.

[![CI](https://github.com/cutver/release-pr/actions/workflows/ci.yml/badge.svg)](https://github.com/cutver/release-pr/actions/workflows/ci.yml)
[![Release](https://github.com/cutver/release-pr/actions/workflows/release.yml/badge.svg)](https://github.com/cutver/release-pr/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/cutver/release-pr?logo=github&color=blue&style=flat-square)](https://github.com/cutver/release-pr/releases)
[![released with: cutver](https://img.shields.io/badge/released%20with-cutver-0969da?style=flat-square&logo=git&logoColor=white)](https://github.com/cutver/cutver)
[![Runtime: Node 24](https://img.shields.io/badge/runtime-Node%2024%20(zero%20deps)-339933?style=flat-square&logo=node.js&logoColor=white)](action.yml)
[![Cutver Contract: v1](https://img.shields.io/badge/cutver%20contract-schemaVersion%201-0969da?style=flat-square)](https://github.com/cutver/cutver/blob/main/docs/internals/machine-contract.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg?style=flat-square)](LICENSE)

<p align="center">
  <a href="#quickstart">Quickstart</a> •
  <a href="#how-the-two-phases-work">Two phases</a> •
  <a href="#why-it-is-built-this-way">Why this design</a> •
  <a href="#documentation">Docs</a>
</p>

</div>

## Quickstart

Add `.github/workflows/release-pr.yml` to any repository configured with `cutver.toml`:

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

> **Downstream workflows:** Pushes and tags created with the default `GITHUB_TOKEN` do not trigger
> other GitHub Actions workflows. Pass a GitHub App installation token in `token` (and to
> `actions/checkout`) when Release PRs must run CI checks or tags must trigger release pipelines.
> See [Workflow Recipes](docs/workflows.md).

---

## How the two phases work

Every push to `main` enters `mode: auto`, inspects the pushed commit, and runs the matching Cutver phase:

| Phase | Trigger | What `cutver/release-pr` executes |
| :--- | :--- | :--- |
| **Phase A (`prepare`)** | Ordinary push to `main` | Runs `cutver release plan auto --json`. Exits `noop` if `HEAD` has no commits past the current tag. Otherwise seeds or preserves `.github/releases/<tag>.md`, runs `cutver release bump auto --defer-publish --no-push --json`, pushes one rolling branch (`cutver/release-<base>`), and opens or updates a single Release PR. |
| **Phase B (`publish`)** | Merged Release PR on `main` | Detects the merged Release PR via its metadata marker (or rolling branch + label), resolves the notes file path, and invokes `cutver release publish --tag <TAG> --commit <MERGE_SHA> --notes-file <PATH> --json`. |

Requires **Cutver `v2.2.0` or newer** (which introduced `--no-push` on `release bump --defer-publish`).

---

## Why it is built this way

| Guarantee | How `cutver/release-pr` enforces it |
| :--- | :--- |
| **Forge-agnostic core** | Zero HTTP clients, GitHub SDKs, or PR subcommands live in `cutver`. This action drives the CLI strictly over `--json` ([ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md)). |
| **One rolling Release PR** | Tracks a single branch per target (`cutver/release-<base>`, or `cutver/release-<base>-<channel>`), preserving the PR URL and review discussion if `patch` escalates to `minor` or `major`. |
| **Human edits preserved** | When `[release_notes]` is enabled, Phase A carries forward reviewer edits to `.github/releases/<tag>.md` from the rolling branch across new pushes and version escalations. |
| **No weakened gates** | `[preflight]`, `[hooks]`, `NO-BREAKING-CHANGE:`, `[gates]`, `[needs.publish]`, attestations, and `--resume` all execute unchanged through `cutver` itself. |
| **Zero runtime dependencies** | Strict TypeScript compiled via `@vercel/ncc` into `dist/index.js` on Node 24 — zero `dependencies`, zero `node_modules` at runtime, small supply-chain surface. |

---

## Documentation

| Area | Guides & References |
| :--- | :--- |
| **Workflows & Configuration** | [Workflow Recipes](docs/workflows.md) · [Inputs & Outputs Reference](docs/reference.md) |
| **Safety & Architecture** | [Notes, Gates & Permissions](docs/safety-and-gates.md) · [Architecture & Contract](docs/architecture.md) |
| **Cutver Ecosystem** | [Cutver Engine](https://github.com/cutver/cutver) · [Release PR Integration Guide](https://github.com/cutver/cutver/blob/main/docs/integrations/release-pr-workflow.md) · [cutver/setup](https://github.com/cutver/setup) · [Machine Contract](https://github.com/cutver/cutver/blob/main/docs/internals/machine-contract.md) · [ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md) |

---

## License

MIT © [Cutver Authors](https://github.com/cutver/cutver) & [Row0902](https://github.com/Row0902)
