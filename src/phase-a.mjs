// Phase A (T3): plan -> seed/preserve release notes -> local deferred bump -> push rolling branch -> open/update Release PR.

import fs from "node:fs";
import path from "node:path";

import { runGit } from "./cutver.mjs";
import { parseMarker, renderPrBody, renderPrTitle, rollingBranchName } from "./pr-body.mjs";

export async function runPhaseA({
  root,
  baseBranch,
  channel = "",
  bump = "auto",
  branchPrefix = "cutver/release",
  label = "cutver:release",
  prTitlePrefix = "chore(release):",
  seedReleaseNotes = true,
  skipPreflight = [],
  gitUserName = "cutver-release[bot]",
  gitUserEmail = "cutver-release[bot]@users.noreply.github.com",
  dryRun = false,
  cutver,
  github,
  log = { info() {}, notice() {}, warning() {} },
}) {
  const plan = cutver.plan({ level: bump, channel, skipPreflight });
  const tagPrefix =
    plan.tag && plan.next_version && plan.tag.endsWith(plan.next_version)
      ? plan.tag.slice(0, -plan.next_version.length)
      : "v";
  const currentTag = plan.current_version ? `${tagPrefix}${plan.current_version}` : "";
  const alreadyAtCurrentTag =
    Boolean(currentTag) &&
    runGit(root, ["rev-parse", "-q", "--verify", `refs/tags/${currentTag}`], { allowFailure: true }).status === 0 &&
    Number(runGit(root, ["rev-list", "--count", `${currentTag}..HEAD`]).stdout) === 0;

  if (!plan.next_version || plan.current_version === plan.next_version || alreadyAtCurrentTag) {
    log.notice("No releasable commits since last release; skipping Release PR.");
    return {
      phase: "noop",
      released: false,
      version: plan.current_version ?? "",
      tag: "",
      commit: plan.commit ?? "",
      prNumber: "",
      prUrl: "",
      prBranch: "",
    };
  }

  const branch = rollingBranchName({ prefix: branchPrefix, baseBranch, channel });
  const title = renderPrTitle({ prefix: prTitlePrefix, tag: plan.tag });
  const existingPr = await github.findOpenPr({ headBranch: branch, baseBranch });
  const previousTag = parseMarker(existingPr?.body)?.tag ?? null;

  const notesRelPath = detectReleaseNotesPath(root, plan.tag);
  const previousNotesRelPath = previousTag ? detectReleaseNotesPath(root, previousTag) : null;

  const startHead = runGit(root, ["rev-parse", "HEAD"]).stdout;
  runGit(root, ["config", "user.name", gitUserName]);
  runGit(root, ["config", "user.email", gitUserEmail]);

  // Fetch the rolling branch tracking ref (when it exists) so --force-with-lease has fresh state.
  const hasRemoteBranch =
    runGit(root, ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`], {
      allowFailure: true,
    }).status === 0;

  let seededNotesPath = null;
  if (seedReleaseNotes && notesRelPath && !dryRun) {
    seededNotesPath = preserveOrSeedNotes({
      root,
      branch,
      hasRemoteBranch,
      tag: plan.tag,
      notesRelPath,
      previousNotesRelPath,
      planNotes: plan.notes ?? "",
    });
  }

  let bumpResult;
  try {
    bumpResult = cutver.bumpLocalDeferred({
      level: bump,
      channel,
      skipPreflight,
      dryRun,
    });
  } catch (err) {
    // Restore local base branch on failure so nothing lingers if notes were seeded locally.
    if (!dryRun) {
      runGit(root, ["reset", "--hard", startHead], { allowFailure: true });
    }
    throw err;
  }

  if (!bumpResult.released && !dryRun) {
    return {
      phase: "noop",
      released: false,
      version: bumpResult.version ?? "",
      tag: bumpResult.tag ?? "",
      commit: bumpResult.commit ?? "",
      prNumber: "",
      prUrl: "",
      prBranch: branch,
    };
  }

  const releaseCommit = bumpResult.commit || runGit(root, ["rev-parse", "HEAD"]).stdout;
  const body = renderPrBody({
    plan,
    branch,
    notesPath: seededNotesPath ?? (notesRelPath && fs.existsSync(path.join(root, notesRelPath)) ? notesRelPath : null),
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

  // Push local commit to the rolling Release PR branch (never push directly to baseBranch),
  // then reset local baseBranch back to startHead so the checkout remains clean.
  const pushArgs = hasRemoteBranch
    ? ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`]
    : ["push", "origin", `HEAD:refs/heads/${branch}`];
  runGit(root, pushArgs);
  runGit(root, ["reset", "--hard", startHead]);

  let pr;
  if (existingPr) {
    pr = await github.updatePr({ number: existingPr.number, title, body });
    log.info(`Updated Release PR #${pr.number}: ${pr.html_url}`);
  } else {
    pr = await github.createPr({ title, body, headBranch: branch, baseBranch });
    if (label) {
      await github.addLabel(pr.number, label);
    }
    log.info(`Opened Release PR #${pr.number}: ${pr.html_url}`);
  }

  return {
    phase: "prepare",
    released: false,
    version: bumpResult.version,
    tag: bumpResult.tag,
    commit: releaseCommit,
    prNumber: String(pr.number),
    prUrl: pr.html_url ?? "",
    prBranch: branch,
  };
}

export function readReleaseNotesDir(root) {
  const configPath = path.join(root, "cutver.toml");
  if (!fs.existsSync(configPath)) return null;
  const lines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      if (inSection) break;
      if (trimmed === "[release_notes]") {
        inSection = true;
      }
      continue;
    }
    if (inSection) {
      const dirMatch = /^dir\s*=\s*"([^"]+)"/.exec(trimmed);
      if (dirMatch) {
        return dirMatch[1].replace(/\/+$/, "");
      }
    }
  }
  return inSection ? ".github/releases" : null;
}

function detectReleaseNotesPath(root, tag) {
  const dir = readReleaseNotesDir(root);
  return dir ? `${dir}/${tag}.md` : null;
}

function preserveOrSeedNotes({ root, branch, hasRemoteBranch, tag, notesRelPath, previousNotesRelPath, planNotes }) {
  const absPath = path.join(root, notesRelPath);
  if (fs.existsSync(absPath) && fs.readFileSync(absPath, "utf8").trim().length > 0) {
    return notesRelPath;
  }

  // Carry forward human edits already committed on the remote rolling Release PR branch.
  let preserved = null;
  if (hasRemoteBranch) {
    for (const candidate of [notesRelPath, previousNotesRelPath].filter(Boolean)) {
      const shown = runGit(root, ["show", `refs/remotes/origin/${branch}:${candidate}`], {
        allowFailure: true,
      });
      if (shown.status === 0 && shown.stdout.trim().length > 0) {
        preserved = `${shown.stdout.trimEnd()}\n`;
        break;
      }
    }
  }

  const content = preserved ?? `${(planNotes || `## ${tag}\n`).trimEnd()}\n`;
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, "utf8");
  runGit(root, ["add", notesRelPath]);
  runGit(root, ["commit", "-m", `chore(release): draft notes for ${tag}`]);
  return notesRelPath;
}
