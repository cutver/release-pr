// Phase A: plan -> seed/preserve release notes -> local deferred bump -> push rolling branch -> upsert Release PR.

import fs from "node:fs";
import path from "node:path";

import { readReleaseNotesDir } from "#cutver-config";
import { runGit } from "#cutver";
import { parseMarker, renderPrBody, renderPrTitle, rollingBranchName } from "#pr-body";
import { stripTrailingUnreleased } from "#pr-notes";
import type {
  ActionLogger,
  ActionOutcome,
  BumpResult,
  CutverDriver,
  GitHubClient,
  GitHubPullRequest,
  ReleasePlan,
} from "#types";

const SILENT_LOGGER: ActionLogger = { info() {}, notice() {}, warning() {} };

export interface PhaseAOptions {
  readonly root: string;
  readonly baseBranch: string;
  readonly packageName?: string | undefined;
  readonly channel?: string;
  readonly promote?: boolean;
  readonly bump?: string;
  readonly branchPrefix?: string;
  readonly label?: string;
  readonly prTitlePrefix?: string;
  readonly prBodyTemplate?: string;
  readonly seedReleaseNotes?: boolean;
  readonly skipPreflight?: readonly string[];
  readonly gitUserName?: string;
  readonly gitUserEmail?: string;
  readonly dryRun?: boolean;
  readonly cutver: CutverDriver;
  readonly github: GitHubClient;
  readonly log?: ActionLogger;
}

function resolveRollingChannel(channel: string, promote: boolean): string {
  return promote && channel === "stable" ? "" : channel;
}

function executeDeferredCut(params: {
  readonly cutver: CutverDriver;
  readonly promote: boolean;
  readonly level: string;
  readonly packageName: string;
  readonly channel: string;
  readonly skipPreflight: readonly string[];
  readonly dryRun: boolean;
  readonly root: string;
  readonly startHead: string;
}): BumpResult {
  try {
    if (params.promote) {
      return params.cutver.promoteLocalDeferred({
        channel: params.channel,
        packageName: params.packageName,
        skipPreflight: params.skipPreflight,
        dryRun: params.dryRun,
      });
    }
    return params.cutver.bumpLocalDeferred({
      level: params.level,
      channel: params.channel,
      packageName: params.packageName,
      skipPreflight: params.skipPreflight,
      dryRun: params.dryRun,
    });
  } catch (err) {
    if (!params.dryRun) {
      runGit(params.root, ["reset", "--hard", params.startHead], { allowFailure: true });
    }
    throw err;
  }
}

function hasReleasableBump(root: string, plan: ReleasePlan): boolean {
  if (!plan.next_version || plan.current_version === plan.next_version) {
    return false;
  }
  const tagPrefix =
    plan.tag_prefix !== undefined
      ? plan.tag_prefix
      : plan.tag && plan.tag.endsWith(plan.next_version)
        ? plan.tag.slice(0, -plan.next_version.length)
        : "v";
  const currentTag = plan.current_version ? `${tagPrefix}${plan.current_version}` : "";
  if (!currentTag) return true;

  const hasCurrentTag =
    runGit(root, ["rev-parse", "-q", "--verify", `refs/tags/${currentTag}`], { allowFailure: true }).status === 0;
  if (!hasCurrentTag) return true;

  return Number(runGit(root, ["rev-list", "--count", `${currentTag}..HEAD`]).stdout) > 0;
}

function isReleasable(root: string, plan: ReleasePlan): boolean {
  if (typeof plan.releasable === "boolean") {
    return plan.releasable;
  }
  return hasReleasableBump(root, plan);
}

function detectReleaseNotesPath(root: string, tag: string): string | null {
  const dir = readReleaseNotesDir(root);
  return dir ? `${dir}/${tag}.md` : null;
}

function resolveNotesPaths(
  root: string,
  plan: ReleasePlan,
  previousTag: string | null,
): { readonly notesRelPath: string | null; readonly previousNotesRelPath: string | null } {
  if (plan.notes_path === undefined) {
    return {
      notesRelPath: detectReleaseNotesPath(root, plan.tag),
      previousNotesRelPath: previousTag ? detectReleaseNotesPath(root, previousTag) : null,
    };
  }
  if (plan.notes_path === null) {
    return { notesRelPath: null, previousNotesRelPath: null };
  }
  const previousNotesRelPath =
    previousTag && plan.notes_path.endsWith(`/${plan.tag}.md`)
      ? `${path.posix.dirname(plan.notes_path)}/${previousTag}.md`
      : null;
  return { notesRelPath: plan.notes_path, previousNotesRelPath };
}

function readRemotePreservedNotes(
  root: string,
  branch: string,
  candidates: readonly string[],
): string | null {
  for (const candidate of candidates) {
    const shown = runGit(root, ["show", `refs/remotes/origin/${branch}:${candidate}`], {
      allowFailure: true,
    });
    if (shown.status === 0 && shown.stdout.trim().length > 0) {
      return `${shown.stdout.trimEnd()}\n`;
    }
  }
  return null;
}

interface SeedNotesParams {
  readonly root: string;
  readonly branch: string;
  readonly hasRemoteBranch: boolean;
  readonly tag: string;
  readonly notesRelPath: string;
  readonly previousNotesRelPath: string | null;
  readonly planNotes: string;
}

function preserveOrSeedNotes({
  root,
  branch,
  hasRemoteBranch,
  tag,
  notesRelPath,
  previousNotesRelPath,
  planNotes,
}: SeedNotesParams): string {
  const absPath = path.join(root, notesRelPath);
  if (fs.existsSync(absPath) && fs.readFileSync(absPath, "utf8").trim().length > 0) {
    return notesRelPath;
  }

  const candidates = [notesRelPath, previousNotesRelPath].filter((item): item is string => Boolean(item));
  const preserved = hasRemoteBranch ? readRemotePreservedNotes(root, branch, candidates) : null;
  const sanitizedPlanNotes = stripTrailingUnreleased(planNotes);
  const content = preserved ?? `${(sanitizedPlanNotes || `## ${tag}\n`).trimEnd()}\n`;

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, "utf8");
  runGit(root, ["add", notesRelPath]);
  runGit(root, ["commit", "-m", `chore(release): draft notes for ${tag}`]);
  return notesRelPath;
}

function pushRollingBranchAndReset(
  root: string,
  branch: string,
  hasRemoteBranch: boolean,
  startHead: string,
): void {
  const pushArgs = hasRemoteBranch
    ? ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`]
    : ["push", "origin", `HEAD:refs/heads/${branch}`];
  runGit(root, pushArgs);
  runGit(root, ["reset", "--hard", startHead]);
}

async function upsertReleasePr(params: {
  readonly github: GitHubClient;
  readonly existingPr: GitHubPullRequest | null;
  readonly title: string;
  readonly body: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly label: string;
  readonly log: ActionLogger;
}): Promise<GitHubPullRequest> {
  if (params.existingPr) {
    const updated = await params.github.updatePr({
      number: params.existingPr.number,
      title: params.title,
      body: params.body,
    });
    params.log.info(`Updated Release PR #${updated.number}: ${updated.html_url ?? ""}`);
    return updated;
  }
  const created = await params.github.createPr({
    title: params.title,
    body: params.body,
    headBranch: params.branch,
    baseBranch: params.baseBranch,
  });
  if (params.label) {
    await params.github.addLabel(created.number, params.label);
  }
  params.log.info(`Opened Release PR #${created.number}: ${created.html_url ?? ""}`);
  return created;
}

function buildNoopOutcome(version: string, commit: string, tag = "", prBranch = ""): ActionOutcome {
  return { phase: "noop", released: false, version, tag, commit, prNumber: "", prUrl: "", prBranch };
}

function resolveNotesPathForBody(
  root: string,
  seededNotesPath: string | null,
  notesRelPath: string | null,
): string | null {
  if (seededNotesPath) return seededNotesPath;
  if (!notesRelPath) return null;
  return fs.existsSync(path.join(root, notesRelPath)) ? notesRelPath : null;
}

export async function runPhaseA({
  root,
  baseBranch,
  packageName = "",
  channel = "",
  promote = false,
  bump = "auto",
  branchPrefix = "cutver/release",
  label = "cutver:release",
  prTitlePrefix = "chore(release):",
  prBodyTemplate = "",
  seedReleaseNotes = true,
  skipPreflight = [],
  gitUserName = "cutver-release[bot]",
  gitUserEmail = "cutver-release[bot]@users.noreply.github.com",
  dryRun = false,
  cutver,
  github,
  log = SILENT_LOGGER,
}: PhaseAOptions): Promise<ActionOutcome> {
  const effectiveChannel = promote ? channel || "stable" : channel;
  const plan = cutver.plan({ level: bump, channel: effectiveChannel, packageName, skipPreflight });
  if (!promote && !isReleasable(root, plan)) {
    log.notice("No releasable commits since last release; skipping Release PR.");
    return buildNoopOutcome(plan.current_version ?? "", plan.commit ?? "");
  }

  const branch = rollingBranchName({
    prefix: branchPrefix,
    baseBranch,
    packageName,
    channel: resolveRollingChannel(effectiveChannel, promote),
  });
  const title = renderPrTitle({ prefix: prTitlePrefix, tag: plan.tag });
  const existingPr = await github.findOpenPr({ headBranch: branch, baseBranch });
  const previousTag = parseMarker(existingPr?.body)?.tag ?? null;
  const { notesRelPath, previousNotesRelPath } = resolveNotesPaths(root, plan, previousTag);

  const startHead = runGit(root, ["rev-parse", "HEAD"]).stdout;
  if (!dryRun) {
    runGit(root, ["config", "user.name", gitUserName]);
    runGit(root, ["config", "user.email", gitUserEmail]);
  }

  const hasRemoteBranch =
    runGit(root, ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`], {
      allowFailure: true,
    }).status === 0;

  const seededNotesPath =
    seedReleaseNotes && notesRelPath && !dryRun
      ? preserveOrSeedNotes({
          root,
          branch,
          hasRemoteBranch,
          tag: plan.tag,
          notesRelPath,
          previousNotesRelPath,
          planNotes: plan.notes ?? "",
        })
      : null;

  const bumpResult = executeDeferredCut({
    cutver,
    promote,
    level: bump,
    packageName,
    channel: effectiveChannel,
    skipPreflight,
    dryRun,
    root,
    startHead,
  });

  if (!bumpResult.released && !dryRun) {
    return buildNoopOutcome(bumpResult.version ?? "", bumpResult.commit ?? "", bumpResult.tag ?? "", branch);
  }

  const releaseCommit = bumpResult.commit || runGit(root, ["rev-parse", "HEAD"]).stdout;
  const body = renderPrBody({
    plan,
    branch,
    packageName,
    channel: effectiveChannel,
    notesPath: resolveNotesPathForBody(root, seededNotesPath, notesRelPath),
    root,
    templatePath: prBodyTemplate,
  });

  if (dryRun) {
    log.info(`[dry-run] Would push ${releaseCommit} -> origin/${branch} and open/update PR '${title}'.`);
    return {
      phase: "prepare",
      released: false,
      version: plan.next_version,
      tag: plan.tag,
      commit: releaseCommit,
      prNumber: existingPr ? String(existingPr.number) : "",
      prUrl: existingPr?.html_url ?? "",
      prBranch: branch,
    };
  }

  pushRollingBranchAndReset(root, branch, hasRemoteBranch, startHead);
  const pr = await upsertReleasePr({ github, existingPr, title, body, branch, baseBranch, label, log });

  return {
    phase: "prepare",
    released: false,
    version: bumpResult.version ?? plan.next_version,
    tag: bumpResult.tag ?? plan.tag,
    commit: releaseCommit,
    prNumber: String(pr.number),
    prUrl: pr.html_url ?? "",
    prBranch: branch,
  };
}
