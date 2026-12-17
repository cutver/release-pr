# Workflow Recipes

Copy-paste workflows for the most common `cutver/release-pr` topologies. Every recipe expects
`fetch-depth: 0` (for Conventional Commit and tag history) and `cutver/setup@v1` with `plugins: true`.

---

## 1. GitHub App Token (Trigger CI on Release PRs and Tags)

Use an App installation token whenever opening or updating the Release PR must trigger your CI checks,
or when publishing the tag must trigger downstream build/release workflows:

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
      - name: Generate App token
        id: app-token
        uses: actions/create-github-app-token@v2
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
          git-user-name: "cutver-release[bot]"
          git-user-email: "cutver-release[bot]@users.noreply.github.com"
```

---

## 2. Split Phase A and Phase B with `[gates]` Verification

When your repository requires build or smoke attestations (`[gates]`) on the merge commit before
creating the tag, run `mode: publish` after your attestation job completes:

```yaml
jobs:
  prepare:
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
          mode: prepare
          token: ${{ secrets.GITHUB_TOKEN }}

  attest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cutver/setup@v1
        with:
          plugins: true
      - name: Run smoke checks and attest
        run: |
          # Replace with your build + smoke verification
          cutver gate attest smoke --verdict pass --commit "${{ github.sha }}"

  publish:
    needs: [attest]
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
          mode: publish
          require-gate: smoke
          token: ${{ secrets.GITHUB_TOKEN }}
```

In `mode: publish`, ordinary commits that are not merged Release PRs exit cleanly with `phase=noop`.

---

## 3. Prerelease Track (`alpha` / `beta` / `rc`)

Run a separate rolling Release PR on a prerelease channel without colliding with the stable track.
Each channel gets its own rolling branch (`cutver/release-main-rc`):

```yaml
      - uses: cutver/release-pr@v1
        with:
          channel: rc
          token: ${{ secrets.GITHUB_TOKEN }}
```

Pass `channel: stable` when promoting an active prerelease ladder to its stable version.

---

## 4. Dry-Run Rehearsal

Simulate either phase without pushing branches, creating PRs, or tagging:

```yaml
      - uses: cutver/release-pr@v1
        with:
          dry-run: true
          token: ${{ secrets.GITHUB_TOKEN }}
```

In `dry-run: true`, Phase A runs `release plan --json` and `release bump --defer-publish --no-push --dry-run --json`
and exports `phase`, `version`, `tag`, `commit`, and `pr-branch` without mutating git or GitHub.

---

## Related

- [Inputs & Outputs Reference](reference.md)
- [Notes, Gates & Permissions](safety-and-gates.md)
- [Back to README](../README.md)
