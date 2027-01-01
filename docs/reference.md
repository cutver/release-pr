# Inputs & Outputs Reference

Complete reference for every input and output declared in [`action.yml`](../action.yml).

---

## Inputs

| Input | Default | Description |
| :--- | :--- | :--- |
| `token` | `${{ github.token }}` | GitHub token with `contents: write` and `pull-requests: write`. |
| `mode` | `auto` | Execution mode: `auto` (detect merged Release PR -> publish, else prepare), `prepare` (Phase A only), `promote` (promote current prerelease via `cutver release promote`, requires `>= v2.3.0`), `publish` (Phase B only), or `notes-sync` (synchronize published release notes via `cutver release notes-sync`, requires `>= v2.4.0`). |
| `base-branch` | `GITHUB_REF_NAME` / `main` | Target release branch to plan against and open Release PRs into. |
| `package` | `""` | Optional workspace package name forwarded as `--package <name>` for independent workspace releases (requires `>= v2.4.0`). Isolates rolling branches and markers per package. |
| `channel` | `""` | Optional SemVer release channel (`""`, `stable`, or any lowercase identifier such as `alpha`, `beta`, `rc`, `canary`, `preview`, `dev`). Validated before touching Git or GitHub. |
| `bump` | `auto` | SemVer bump level forwarded to `cutver release plan` and `cutver release bump` (`auto`, `patch`, `minor`, `major`). |
| `branch-prefix` | `cutver/release` | Prefix for the rolling Release PR branch (`<prefix>-<base>`, `<prefix>-<base>-<package>`, or with `-<channel>`). |
| `label` | `cutver:release` | Pending label applied to newly opened Release PRs (created automatically if absent). |
| `published-label` | `cutver:released` | Label applied after Phase B publishes cleanly, replacing `label`. Set `""` to disable label transition. |
| `publish-any-channel` | `false` | When `true`, Phase B matches merged PR markers from any channel sharing `branch-prefix` and `base-branch` (recommended for single-workflow promotion). |
| `pr-title-prefix` | `chore(release):` | Prefix for the Release PR title (`<prefix> <tag>`). |
| `pr-body-template` | `""` | Optional path to a custom Release PR body template (auto-discovers `.github/templates/cutver/RELEASE_PR.md` when unset; fails loudly if an explicit path is missing). |
| `seed-release-notes` | `true` | When `true` and `[release_notes]` is configured in `cutver.toml`, seeds `.github/releases/<tag>.md` from `plan.notes` if missing while preserving human edits. |
| `skip-preflight` | `""` | Comma-separated `[preflight]` step names forwarded as `--skip-preflight <name>` during Phase A. |
| `require-gate` | `""` | Comma-separated `[gates]` names forwarded as `--require-gate <name>` during Phase B `cutver release publish` and scoped in `verify-gates`. |
| `verify-gates` | `false` | When `true`, runs `cutver gate verify --commit <SHA> --json` against `[gates.trust]` before Phase B publish (requires `>= v2.5.0-rc.1`). |
| `tag` | `""` | Existing Git tag to synchronize in `mode: notes-sync` (auto-detected from modified release notes files in `HEAD` when omitted). |
| `notes-file` | `""` | Optional release notes file path forwarded as `--notes-file` in `mode: notes-sync` (defaults to `cutver.toml` `[release_notes]` path). |
| `notes-sync-plugin` | `""` | Optional `forge.v1` plugin name forwarded as `--plugin` in `mode: notes-sync` when multiple `forge.v1` plugins are declared. |
| `cutver-bin` | `cutver` | Executable name or explicit path to the installed `cutver` CLI (typically installed by `cutver/setup@v1`). |
| `working-directory` | `.` | Path to the target Git repository root. |
| `git-user-name` | `cutver-release[bot]` | Git author and committer name used for local Release PR commits in Phase A. |
| `git-user-email` | `cutver-release[bot]@users.noreply.github.com` | Git author and committer email used for local Release PR commits in Phase A. |
| `dry-run` | `false` | Simulate Phase A or Phase B without pushing branches, creating/updating PRs, or creating tags. |

---

## Outputs

| Output | Values | Description |
| :--- | :--- | :--- |
| `phase` | `prepare`, `publish`, `notes-sync`, `noop` | Executed phase for this workflow run. |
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
