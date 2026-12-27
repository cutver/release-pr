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

export interface FindMergedReleasePrOptions {
  readonly github: GitHubClient;
  readonly commitSha: string;
  readonly baseBranch: string;
  readonly branchPrefix?: string;
  readonly channel?: string;
  readonly label?: string;
}

export interface MergedReleasePrMatch {
  readonly pr: GitHubPullRequest;
  readonly marker: ReleasePrMarker | null;
}

function isMatchingReleasePr(
  pr: GitHubPullRequest,
  expectedBranch: string,
  label: string,
): MergedReleasePrMatch | null {
  const marker = parseMarker(pr.body);
  if (marker) {
    return marker.branch === expectedBranch ? { pr, marker } : null;
  }
  const hasLabel = Array.isArray(pr.labels) && pr.labels.some((item) => item?.name === label);
  const matchesBranch = pr.head?.ref === expectedBranch;
  return matchesBranch && hasLabel ? { pr, marker: null } : null;
}

export async function findMergedReleasePr({
  github,
  commitSha,
  baseBranch,
  branchPrefix = "cutver/release",
  channel = "",
  label = "cutver:release",
}: FindMergedReleasePrOptions): Promise<MergedReleasePrMatch | null> {
  const expectedBranch = rollingBranchName({ prefix: branchPrefix, baseBranch, channel });
  const prs = await github.findMergedPrsForCommit(commitSha);
  for (const pr of prs) {
    if (pr.base?.ref && pr.base.ref !== baseBranch) continue;
    const match = isMatchingReleasePr(pr, expectedBranch, label);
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
  readonly log?: ActionLogger;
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
    void changelogErr;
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
  const { notesFile, cleanup } = resolvePublishNotesFile(root, tag, cutver);

  let result;
  try {
    result = cutver.publish({ tag, commit: commitSha, notesFile, requireGates, resume, dryRun });
  } finally {
    cleanup();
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
