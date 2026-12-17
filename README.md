# cutver/release-pr

Zero-dependency GitHub Action that drives **rolling Release PRs** over Cutver's two-phase
`schemaVersion: 1` `--json` contract ([ADR-0011](https://github.com/cutver/cutver/blob/main/docs/adr/0011-drive-release-prs-through-an-adapter-over-the-two-phase-contract.md)).

## How It Works

- **Phase A (`prepare`)**: on push to `main`, runs `cutver release plan --json`. When releasable
  commits exist, seeds or preserves `.github/releases/<tag>.md`, runs
  `cutver release bump auto --defer-publish --no-push --json`, pushes to one rolling branch
  (`cutver/release-main`), and opens or updates a single Release PR.
- **Phase B (`publish`)**: when that Release PR merges into `main`, detects the merged PR and runs
  `cutver release publish --tag <TAG> --commit <MERGE_SHA> --notes-file - --json` (preserving
  `[gates]`, `[needs.publish]`, `[publish] commands`, and `on_post_release` plugins verbatim).

## Quickstart Workflow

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
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: cutver/setup@v1

      - uses: cutver/release-pr@v1
        with:
          token: ${{ secrets.GITHUB_TOKEN }}
```

## License

MIT © Cutver Authors & Row0902
