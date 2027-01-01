# Notes, Gates & Permissions

How `cutver/release-pr` handles GitHub permissions, human-edited release notes, breaking-change
declarations, and closing-phase recovery without bypassing any Cutver safety guard.

---

## Permissions & Tokens

Minimum workflow `permissions`:

```yaml
permissions:
  contents: write
  pull-requests: write
```

- **Default `GITHUB_TOKEN`**: sufficient to push the rolling branch, open/update the Release PR, and
  push the release tag on merge — **unless** downstream workflows must trigger on that PR or tag,
  tag protection rules restrict `GITHUB_TOKEN`, or PR creation is blocked by repository policy
  (enable `Settings -> Actions -> General -> Workflow permissions -> Allow GitHub Actions to create and approve pull requests`, or pass a GitHub App installation token in `token`).
- **GitHub App installation token**: required when opening/updating the Release PR must trigger CI
  checks or pushing the release tag must trigger a downstream publish workflow. Unlike direct
  `workflow_dispatch` releases, Phase A never pushes to `main`, so the App does **not** need a branch
  protection push bypass on `main`.
- **Omit `[skip ci]` from `[git] commit_message`**: do not include `[skip ci]` in `cutver.toml`'s
  `[git] commit_message` when using `cutver/release-pr`. GitHub copies commit subjects into squash-merge
  bodies, which causes GitHub Actions to skip the `on: push` event that triggers Phase B on merge. Use
  `commit_message = "chore(release): v{{ version }}"` instead — `mode: auto` cleanly handles merged
  Release PRs and exits `noop` on tag-aligned commits.

---

## Release Notes Seeding & Human-Edit Preservation

When `cutver.toml` declares `[release_notes]` and `seed-release-notes: true` (the default):

1. Phase A checks whether `.github/releases/<tag>.md` (or your configured `[release_notes].dir`) already
   exists and is non-empty on `main`.
2. If not, Phase A checks the remote rolling branch (`origin/cutver/release-<base>`) for an existing
   notes file — first for `<tag>.md`, and then for the previous PR's tag if the bump escalated (for
   example `v1.2.1` -> `v1.3.0`). Any human edit found there is carried forward verbatim.
3. Only if no human notes exist yet does Phase A seed the file from `cutver release plan --json`'s
   rendered `notes`.
4. Phase A commits that notes file locally before running `cutver release bump --defer-publish --no-push --json`,
   so Cutver's own `[release_notes]` gate verifies it with zero CLI bypass.

Reviewers can edit `.github/releases/<tag>.md` directly in the Release PR. Subsequent pushes to `main`
update manifest bumps and `CHANGELOG.md` while keeping those edits intact.

---

## Compatibility Declarations (`NO-BREAKING-CHANGE:` / `BREAKING CHANGE:`)

Cutver enforces compatibility declarations on minor/major bumps when configured. `cutver/release-pr`
adds **zero** bypass flags:

- If a minor/major bump lacks a required declaration, `cutver release bump --defer-publish --no-push`
  fails closed with Cutver's typed error.
- Add a commit carrying `NO-BREAKING-CHANGE: <reason>` (or `BREAKING CHANGE:`) on `main` or the
  release branch to satisfy the gate cleanly.

---

## Why Phase B Never Uses `--notes-file -`

In `--json` mode, `cutver` forbids `--notes-file -` so protocol stdout/stdin cannot be corrupted or
block an automated host. Phase B therefore resolves notes in this order:

1. The committed notes file at `<release_notes.dir>/<tag>.md` (or `.github/releases/<tag>.md`) when present.
2. Otherwise, the rendered notes from `cutver changelog latest --json` written to a temporary file under
   `os.tmpdir()` (outside the worktree so Cutver's clean-tree guard stays green) and deleted in `finally`.
3. Otherwise, omits `--notes-file` when the repository has no changelog or release notes configured.

---

## Closing-Phase Gates, PR Labels & Recovery (`--resume`)

Phase B invokes `cutver release publish --tag <TAG> --commit <MERGE_SHA>` verbatim:

- `[gates]` and `require-gate` inputs are verified before any tag is created.
- When `verify-gates: true` (`cutver >= v2.5.0-rc.1`), Phase B also runs `cutver gate verify --commit <SHA> --json`
  against `[gates.trust]` before calling `publish`. It fails closed if Integrity or Compliance do not report
  `pass`, or if Freshness reports `fail`, printing each failing dimension before any tag is created.
- `[needs.publish]`, `[publish].commands`, and `on_post_release` plugins run with Cutver's own
  attestations.
- Only after `publish` succeeds (with `dry-run: false`) does the action swap the PR label from
  `label` (`cutver:release`) to `published-label` (`cutver:released`). A failed publish leaves
  `cutver:release` in place so pending `--resume` recovery stays visible.
- If a downstream publish step fails after the tag is created, recover cleanly without re-tagging by
  running `cutver release publish --resume --tag <TAG> --commit <MERGE_SHA>`.

---

## Tag-Preserving Notes Sync (`mode: notes-sync`)

`mode: notes-sync` (`cutver >= v2.4.0`) dispatches `cutver release notes-sync --json` through a
`forge.v1` plugin (for example `github-publish 0.4.0`+) to update notes on an existing release:

- Existing Git tags, commits, and gate attestations are never rewritten.
- When `tag` is omitted, only modified direct children of `[release_notes].dir` (default `.github/releases`)
  whose filename matches an existing local Git tag are synced; unrelated markdown edits exit `noop`.
- Combining an explicit `notes-file` with multiple auto-detected tags fails loudly so notes cannot be
  applied to the wrong release.

---

## Related

- [Workflow Recipes](workflows.md)
- [Inputs & Outputs Reference](reference.md)
- [Architecture & Contract](architecture.md)
- [Back to README](../README.md)
