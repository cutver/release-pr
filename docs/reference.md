# Inputs & Outputs Reference

Complete reference for every input and output declared in [`action.yml`](../action.yml).

---

## Inputs

| Input | Default | Description |
| :--- | :--- | :--- |
| `token` | `${{ github.token }}` | GitHub token with `contents: write` and `pull-requests: write`. |
| `mode` | `auto` | Execution mode: `auto` (detect merged Release PR -> publish, else prepare), `prepare` (Phase A only), or `publish` (Phase B only). |
| `base-branch` | `GITHUB_REF_NAME` / `main` | Target release branch to plan against and open Release PRs into. |
| `channel` | `""` | Optional prerelease channel (`""`, `alpha`, `beta`, `rc`, or `stable`). Appends `-<channel>` to the rolling branch name. |
| `bump` | `auto` | SemVer bump level forwarded to `cutver release plan` and `cutver release bump` (`auto`, `patch`, `minor`, `major`). |
| `branch-prefix` | `cutver/release` | Prefix for the rolling Release PR branch (`<prefix>-<base>` or `<prefix>-<base>-<channel>`). |
| `label` | `cutver:release` | Label applied to newly opened Release PRs (created automatically if absent). |
| `pr-title-prefix` | `chore(release):` | Prefix for the Release PR title (`<prefix> <tag>`). |
| `pr-body-template` | `""` | Optional path to a custom Release PR body template (auto-discovers `.github/templates/cutver/RELEASE_PR.md` when unset; fails loudly if an explicit path is missing). |
| `seed-release-notes` | `true` | When `true` and `[release_notes]` is configured in `cutver.toml`, seeds `.github/releases/<tag>.md` from `plan.notes` if missing while preserving human edits. |
| `skip-preflight` | `""` | Comma-separated `[preflight]` step names forwarded as `--skip-preflight <name>` during Phase A. |
| `require-gate` | `""` | Comma-separated `[gates]` names forwarded as `--require-gate <name>` during Phase B `cutver release publish`. |
| `cutver-bin` | `cutver` | Executable name or explicit path to the installed `cutver` CLI (typically installed by `cutver/setup@v1`). |
| `working-directory` | `.` | Path to the target Git repository root. |
| `git-user-name` | `cutver-release[bot]` | Git author and committer name used for local Release PR commits in Phase A. |
| `git-user-email` | `cutver-release[bot]@users.noreply.github.com` | Git author and committer email used for local Release PR commits in Phase A. |
| `dry-run` | `false` | Simulate Phase A or Phase B without pushing branches, creating/updating PRs, or creating tags. |

---

## Outputs

| Output | Values | Description |
| :--- | :--- | :--- |
| `phase` | `prepare`, `publish`, `noop` | Executed phase for this workflow run. |
| `pr-number` | Integer string or `""` | Release PR number created, updated, or merged. |
| `pr-url` | URL or `""` | HTML URL of the Release PR. |
| `pr-branch` | Branch name or `""` | Rolling Release PR branch name (`cutver/release-<base>`). |
| `released` | `true` or `false` | `true` only when Phase B published a release (`dry-run: false`). |
| `version` | SemVer string or `""` | Target or published SemVer version (prefers `result.version` or strips `[git] tag_prefix` from `cutver.toml`, default `v`). |
| `tag` | Tag string or `""` | Target or published Git tag (for example `v2.2.0`). |
| `commit` | Full SHA or `""` | Release commit SHA prepared in Phase A or published in Phase B. |

---

## Local Verification

Run the full check suite locally against any compiled `cutver` binary (`v2.2.0` or newer):

```bash
CUTVER_BIN=/path/to/cutver pnpm run check
```

The suite spins up a real Git repository with a local bare remote and a local mock GitHub HTTP API
server, verifying `noop` -> Phase A PR creation -> human release-notes preservation across a second
commit -> merge -> Phase B tag and release publication.

---

## Related

- [Workflow Recipes](workflows.md)
- [Notes, Gates & Permissions](safety-and-gates.md)
- [Architecture & Contract](architecture.md)
- [Back to README](../README.md)
