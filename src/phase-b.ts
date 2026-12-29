// Phase B: detect merged Release PR on baseBranch and execute `cutver release publish`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readReleaseNotesDir, readTagPrefix } from "#cutver-config";
import { runGit } from "#cutver";
import { parseMarker, rollingBranchName } from "#pr-body";
import type {
  ActionLogger,
  ActionOutcome,
  CutverDriver,
  GitHubClient,
  GitHubPullRequest,
  ReleasePrMarker,
} from "#types";

const SILENT_LOGGER: ActionLogger = { info() {}, notice() {}, warning() {} };
const PUBLISHED_LABEL_COLOR = "196942";

export interface FindMergedReleasePrOptions {
  readonly github: GitHubClient;
  readonly commitSha: string;
  readonly baseBranch: string;
  readonly branchPrefix?: string;
  readonly channel?: string;
  readonly label?: string;
  readonly publishAnyChannel?: boolean;
}

export interface MergedReleasePrMatch {
  readonly pr: GitHubPullRequest;
  readonly marker: ReleasePrMarker | null;
}

function matchesTrackBranch(
  branch: string | undefined,
  expectedBranch: string,
  baseTrackBranch: string,
  publishAnyChannel: boolean,
): boolean {
  if (!branch) return false;
  if (!publishAnyChannel) return branch === expectedBranch;
  return branch === baseTrackBranch || branch.startsWith(`${baseTrackBranch}-`);
}

function isMatchingReleasePr(
  pr: GitHubPullRequest,
  expectedBranch: string,
  baseTrackBranch: string,
  label: string,
  publishAnyChannel: boolean,
): MergedReleasePrMatch | null {
  const marker = parseMarker(pr.body);
  if (marker) {
    return matchesTrackBranch(marker.branch, expectedBranch, baseTrackBranch, publishAnyChannel)
      ? { pr, marker }
      : null;
  }
  const hasLabel = Array.isArray(pr.labels) && pr.labels.some((item) => item?.name === label);
  const matchesBranch = matchesTrackBranch(pr.head?.ref, expectedBranch, baseTrackBranch, publishAnyChannel);
  return matchesBranch && hasLabel ? { pr, marker: null } : null;
}

export async function findMergedReleasePr({
  github,
  commitSha,
  baseBranch,
  branchPrefix = "cutver/release",
  channel = "",
  label = "cutver:release",
  publishAnyChannel = false,
}: FindMergedReleasePrOptions): Promise<MergedReleasePrMatch | null> {
  const baseTrackBranch = rollingBranchName({ prefix: branchPrefix, baseBranch });
  const expectedBranch = rollingBranchName({ prefix: branchPrefix, baseBranch, channel });
  const prs = await github.findMergedPrsForCommit(commitSha);
  for (const pr of prs) {
    if (pr.base?.ref && pr.base.ref !== baseBranch) continue;
    const match = isMatchingReleasePr(pr, expectedBranch, baseTrackBranch, label, publishAnyChannel);
    if (match) return match;
  }
  return null;
}

export interface PhaseBOptions {
  readonly root: string;
  readonly commitSha: string;
  readonly mergedPr: GitHubPullRequest;
  readonly marker: ReleasePrMarker | null;
  readonly requireGates?: readonly string[];
  readonly gitUserName?: string;
  readonly gitUserEmail?: string;
  readonly dryRun?: boolean;
  readonly cutver: CutverDriver;
  readonly github?: GitHubClient;
  readonly label?: string;
  readonly publishedLabel?: string;
  readonly log?: ActionLogger;
}

async function transitionReleasePrLabels(
  github: GitHubClient | undefined,
  prNumber: number | undefined,
  pendingLabel: string,
  publishedLabel: string,
): Promise<void> {
  if (!github || !prNumber || !publishedLabel) return;
  await github.addLabel(prNumber, publishedLabel, PUBLISHED_LABEL_COLOR);
  if (pendingLabel && pendingLabel !== publishedLabel) {
    await github.removeLabel(prNumber, pendingLabel);
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractTagFromTitle(title: string | undefined, tagPrefix: string): string | null {
  if (!title) return null;
  const escapedPrefix = escapeRegex(tagPrefix);
  const pattern = new RegExp(`(?:^|\\s)(${escapedPrefix}\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)(?=\\s|$)`);
  const match = pattern.exec(title);
  return match?.[1] ?? null;
}

function stripTagPrefix(tag: string, tagPrefix: string): string {
  if (tagPrefix && tag.startsWith(tagPrefix)) {
    return tag.slice(tagPrefix.length);
  }
  return tag;
}

function resolvePublishNotesFile(
  root: string,
  tag: string,
  cutver: CutverDriver,
  log: ActionLogger,
): { readonly notesFile: string | null; cleanup(): void } {
  const notesDir = readReleaseNotesDir(root) ?? ".github/releases";
  const candidate = path.join(root, notesDir, `${tag}.md`);
  if (fs.existsSync(candidate) && fs.readFileSync(candidate, "utf8").trim().length > 0) {
    return { notesFile: candidate, cleanup() {} };
  }

  try {
    const rendered = cutver.changelogLatest();
    if (rendered.trim().length > 0) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-pr-notes-"));
      const tmpFile = path.join(tmpDir, `${tag}.md`);
      fs.writeFileSync(tmpFile, `${rendered.trimEnd()}\n`, "utf8");
      return {
        notesFile: tmpFile,
        cleanup() {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        },
      };
    }
  } catch (changelogErr) {
    const reason = changelogErr instanceof Error ? changelogErr.message : String(changelogErr);
    log.warning(
      `Failed to render changelog notes for ${tag} (${reason}); proceeding with publish without a generated notes file.`,
    );
  }
  return { notesFile: null, cleanup() {} };
}

export async function runPhaseB({
  root,
  commitSha,
  mergedPr,
  marker,
  requireGates = [],
  gitUserName = "cutver-release[bot]",
  gitUserEmail = "cutver-release[bot]@users.noreply.github.com",
  dryRun = false,
  cutver,
  github,
  label = "cutver:release",
  publishedLabel = "cutver:released",
  log = SILENT_LOGGER,
}: PhaseBOptions): Promise<ActionOutcome> {
  const tagPrefix = readTagPrefix(root);
  const tag = marker?.tag || extractTagFromTitle(mergedPr.title, tagPrefix);
  if (!tag) {
    throw new Error(
      `Merged Release PR #${mergedPr.number} carries neither a cutver-release-pr marker nor a recognizable tag in its title`,
    );
  }

  if (!dryRun) {
    runGit(root, ["config", "user.name", gitUserName]);
    runGit(root, ["config", "user.email", gitUserEmail]);
  }

  const tagTarget = runGit(root, ["rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`], {
    allowFailure: true,
  });
  const resume = tagTarget.status === 0 && tagTarget.stdout === commitSha;
  const { notesFile, cleanup } = resolvePublishNotesFile(root, tag, cutver, log);

  let result;
  try {
    result = cutver.publish({ tag, commit: commitSha, notesFile, requireGates, resume, dryRun });
  } finally {
    cleanup();
  }

  if (!dryRun) {
    await transitionReleasePrLabels(github, mergedPr.number, label, publishedLabel);
  }

  log.info(
    dryRun
      ? `[dry-run] Verified Phase B publish plan for ${tag} at ${commitSha}.`
      : `Published release ${result.tag ?? tag} at ${result.commit ?? commitSha}.`,
  );

  const resolvedTag = result.tag ?? tag;
  return {
    phase: "publish",
    released: !dryRun,
    version: result.version ?? stripTagPrefix(resolvedTag, tagPrefix),
    tag: resolvedTag,
    commit: result.commit ?? commitSha,
    prNumber: mergedPr.number ? String(mergedPr.number) : "",
    prUrl: mergedPr.html_url ?? "",
    prBranch: marker?.branch ?? mergedPr.head?.ref ?? "",
  };
}

export function resolveHeadCommit(root: string): string {
  return runGit(root, ["rev-parse", "HEAD"]).stdout;
}
