# Workflow Recipes

Copy-paste workflows for the most common `cutver/release-pr` topologies. Every recipe expects
`fetch-depth: 0` (for Conventional Commit and tag history) and `cutver/setup@v1` with `plugins: true`.

---

## 1. GitHub App Token (Trigger CI on Release PRs and Tags)

Use an App installation token whenever opening or updating the Release PR must trigger CI checks,
or when publishing the tag must trigger downstream release workflows:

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
      - id: app-token
        uses: actions/create-github-app-token@v3
        with:
          app-id: ${{ secrets.CUTVER_APP_ID }}
          private-key: ${{ secrets.CUTVER_APP_PRIVATE_KEY }}
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          token: ${{ steps.app-token.outputs.token }}
      - uses: cutver/setup@v1
        with:
          plugins: true
      - uses: cutver/release-pr@v1
        with:
          token: ${{ steps.app-token.outputs.token }}
```

---

## 2. Split Phase A and Phase B with Signed Gate Verification

When `[gates.trust]` requires signed attestations on the merge commit before tagging, run
`mode: publish` with `verify-gates: true` (`cutver >= v2.5.0-rc.1`):

```yaml
jobs:
  prepare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - uses: cutver/release-pr@v1
        with: { mode: prepare, token: "${{ secrets.GITHUB_TOKEN }}" }

  attest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - run: cutver gate attest smoke --conclusion success --commit "${{ github.sha }}" --sign-key "$GATE_KEY"

  publish:
    needs: [attest]
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - uses: cutver/release-pr@v1
        with:
          mode: publish
          require-gate: smoke
          verify-gates: true
          token: ${{ secrets.GITHUB_TOKEN }}
```

In `mode: publish`, ordinary commits that are not merged Release PRs exit cleanly with `phase=noop`.

---

## 3. Custom Prerelease Channels & Promotion (`cutver >= v2.3.0`)

```yaml
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      channel:
        description: "Target promotion channel (e.g. beta, rc, stable)"
        default: "stable"
        required: true

jobs:
  release-pr:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - uses: cutver/release-pr@v1
        with:
          mode: ${{ github.event_name == 'workflow_dispatch' && 'promote' || 'auto' }}
          channel: ${{ github.event_name == 'workflow_dispatch' && inputs.channel || '' }}
          publish-any-channel: true
          token: ${{ secrets.GITHUB_TOKEN }}
```

`mode: promote` calls `cutver release promote <channel> --defer-publish --no-push --json` even with zero commits past the current prerelease tag. `publish-any-channel: true` lets the `on: push` workflow publish any promoted channel PR on merge.

---

## 4. Independent Workspace Releases (`cutver >= v2.4.0`)

For repositories using `[workspace] release_units = "independent"`, fan out one rolling Release PR per package:

```yaml
jobs:
  release-pr:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        package: [core, cli]
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - uses: cutver/release-pr@v1
        with:
          package: ${{ matrix.package }}
          token: ${{ secrets.GITHUB_TOKEN }}
```

Each package gets an isolated rolling branch (`cutver/release-main-<package>`) and a `package=<name>` metadata marker so matrix jobs and `publish-any-channel: true` never cross-match.

---

## 5. Sync Published Release Notes (`mode: notes-sync`, `cutver >= v2.4.0`)

Update an already-published GitHub Release when `.github/releases/<tag>.md` is edited on `main`, without rewriting Git tags or history:

```yaml
on:
  push:
    branches: [main]
    paths: [".github/releases/*.md"]

jobs:
  notes-sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: cutver/setup@v1
        with: { plugins: true }
      - uses: cutver/release-pr@v1
        with:
          mode: notes-sync
          token: ${{ secrets.GITHUB_TOKEN }}
```

When `tag` is omitted, the action detects modified release-note files for existing local tags in `HEAD` and exits `noop` if none match. Pass `tag`, `notes-file`, or `notes-sync-plugin` to target one release explicitly.

---

## 6. Dry-Run Rehearsal

Pass `dry-run: true` to simulate `prepare`, `publish`, or `notes-sync` without pushing branches, creating PRs, mutating remote releases, or tagging.

---

## Related

- [Inputs & Outputs Reference](reference.md)
- [Notes, Gates & Permissions](safety-and-gates.md)
- [Back to README](../README.md)
