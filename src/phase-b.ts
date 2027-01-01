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
  GateVerificationReport,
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
  readonly packageName?: string | undefined;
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
  packageName: string,
  label: string,
  publishAnyChannel: boolean,
): MergedReleasePrMatch | null {
  const marker = parseMarker(pr.body);
  if (marker) {
    if ((marker.packageName ?? "") !== packageName) return null;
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
  packageName = "",
  branchPrefix = "cutver/release",
  channel = "",
  label = "cutver:release",
  publishAnyChannel = false,
}: FindMergedReleasePrOptions): Promise<MergedReleasePrMatch | null> {
  const baseTrackBranch = rollingBranchName({ prefix: branchPrefix, baseBranch, packageName });
  const expectedBranch = rollingBranchName({ prefix: branchPrefix, baseBranch, packageName, channel });
  const prs = await github.findMergedPrsForCommit(commitSha);
  for (const pr of prs) {
    if (pr.base?.ref && pr.base.ref !== baseBranch) continue;
    const match = isMatchingReleasePr(pr, expectedBranch, baseTrackBranch, packageName, label, publishAnyChannel);
    if (match) return match;
  }
  return null;
}

export interface PhaseBOptions {
  readonly root: string;
  readonly commitSha: string;
  readonly mergedPr: GitHubPullRequest;
  readonly marker: ReleasePrMarker | null;
  readonly packageName?: string | undefined;
  readonly requireGates?: readonly string[];
  readonly verifyGates?: boolean | undefined;
  readonly gitUserName?: string;
  readonly gitUserEmail?: string;
  readonly dryRun?: boolean;
  readonly cutver: CutverDriver;
  readonly github?: GitHubClient;
  readonly label?: string;
  readonly publishedLabel?: string;
  readonly log?: ActionLogger;
}

function reportPassed(report: GateVerificationReport): boolean {
  return (
    report.integrity.status === "pass" &&
    report.compliance.status === "pass" &&
    report.freshness.status !== "fail"
  );
}

function formatReportFailure(report: GateVerificationReport): string {
  const dims: string[] = [];
  if (report.integrity.status !== "pass") {
    dims.push(`integrity=${report.integrity.status}: ${report.integrity.detail}`);
  }
  if (report.compliance.status !== "pass") {
    dims.push(`compliance=${report.compliance.status}: ${report.compliance.detail}`);
  }
  if (report.freshness.status === "fail") {
    dims.push(`freshness=${report.freshness.status}: ${report.freshness.detail}`);
  }
  return `${report.gate} (${dims.join(", ") || "verification failed"})`;
}

function verifyGateAttestations(params: {
  readonly cutver: CutverDriver;
  readonly commitSha: string;
  readonly requireGates: readonly string[];
  readonly log: ActionLogger;
}): void {
  if (typeof params.cutver.gateVerify !== "function") {
    throw new Error("Cutver driver does not support gate verify; upgrade cutver to >= v2.5.0-rc.1.");
  }
  const results =
    params.requireGates.length > 0
      ? params.requireGates.map((gate) => params.cutver.gateVerify!({ commit: params.commitSha, gate }))
      : [params.cutver.gateVerify({ commit: params.commitSha })];

  const allReports = results.flatMap((result) => result.reports);
  const failedReports = allReports.filter((report) => !reportPassed(report));
  const anyFailed = results.some((result) => !result.ok) || failedReports.length > 0;
  if (anyFailed) {
    const details =
      failedReports.length > 0
        ? failedReports.map(formatReportFailure).join("; ")
        : "one or more gates failed verification";
    throw new Error(`Gate verification failed for ${params.commitSha}: ${details}`);
  }
  params.log.info(`Verified ${allReports.length} gate attestation(s) against [gates.trust] for ${params.commitSha}.`);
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
  packageName = "",
  requireGates = [],
  verifyGates = false,
  gitUserName = "cutver-release[bot]",
  gitUserEmail = "cutver-release[bot]@users.noreply.github.com",
  dryRun = false,
  cutver,
  github,
  label = "cutver:release",
  publishedLabel = "cutver:released",
  log = SILENT_LOGGER,
}: PhaseBOptions): Promise<ActionOutcome> {
  const effectivePackage = packageName || marker?.packageName || "";
  const tagPrefix = readTagPrefix(root);
  const effectiveTagPrefix = effectivePackage ? `${effectivePackage}-${tagPrefix}` : tagPrefix;
  const tag =
    marker?.tag ||
    extractTagFromTitle(mergedPr.title, effectiveTagPrefix) ||
    (effectivePackage ? extractTagFromTitle(mergedPr.title, tagPrefix) : null);
  if (!tag) {
    throw new Error(
      `Merged Release PR #${mergedPr.number} carries neither a cutver-release-pr marker nor a recognizable tag in its title`,
    );
  }

  if (verifyGates) {
    verifyGateAttestations({ cutver, commitSha, requireGates, log });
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
    result = cutver.publish({
      tag,
      commit: commitSha,
      packageName: effectivePackage,
      notesFile,
      requireGates,
      resume,
      dryRun,
    });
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
  const strippedVersion =
    effectivePackage && resolvedTag.startsWith(effectiveTagPrefix)
      ? stripTagPrefix(resolvedTag, effectiveTagPrefix)
      : stripTagPrefix(resolvedTag, tagPrefix);
  return {
    phase: "publish",
    released: !dryRun,
    version: result.version ?? strippedVersion,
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
