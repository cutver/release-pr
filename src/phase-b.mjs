// Phase B (T4): detect merged Release PR on baseBranch and execute `cutver release publish`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runGit } from "./cutver.mjs";
import { readReleaseNotesDir } from "./phase-a.mjs";
import { parseMarker, rollingBranchName } from "./pr-body.mjs";

export async function findMergedReleasePr({ github, commitSha, baseBranch, branchPrefix, channel, label }) {
  const expectedBranch = rollingBranchName({ prefix: branchPrefix, baseBranch, channel });
  const prs = await github.findMergedPrsForCommit(commitSha);
  for (const pr of prs) {
    if (pr.base?.ref && pr.base.ref !== baseBranch) continue;
    const marker = parseMarker(pr.body);
    const hasLabel = Array.isArray(pr.labels) && pr.labels.some((item) => item?.name === label);
    const matchesBranch = pr.head?.ref === expectedBranch;
    if (marker || (matchesBranch && hasLabel)) {
      return { pr, marker };
    }
  }
  return null;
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
  log = { info() {}, notice() {} },
}) {
  const tag = marker?.tag || extractTagFromTitle(mergedPr?.title);
  if (!tag) {
    throw new Error(
      `Merged Release PR #${mergedPr?.number ?? "?"} carries neither a cutver-release-pr marker nor a recognizable tag in its title`,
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
    result = cutver.publish({
      tag,
      commit: commitSha,
      notesFile,
      requireGates,
      resume,
      dryRun,
    });
  } finally {
    cleanup();
  }

  log.info(
    dryRun
      ? `[dry-run] Verified Phase B publish plan for ${tag} at ${commitSha}.`
      : `Published release ${result.tag} at ${result.commit}.`,
  );

  return {
    phase: "publish",
    released: !dryRun,
    version: tag.replace(/^v/, ""),
    tag: result.tag ?? tag,
    commit: result.commit ?? commitSha,
    prNumber: mergedPr?.number ? String(mergedPr.number) : "",
    prUrl: mergedPr?.html_url ?? "",
    prBranch: marker?.branch ?? mergedPr?.head?.ref ?? "",
  };
}

function extractTagFromTitle(title) {
  if (!title) return null;
  const match = /\b(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(title);
  return match ? match[1] : null;
}

function resolvePublishNotesFile(root, tag, cutver) {
  const notesDir = readReleaseNotesDir(root) ?? ".github/releases";
  const candidate = path.join(root, notesDir, `${tag}.md`);
  if (fs.existsSync(candidate) && fs.readFileSync(candidate, "utf8").trim().length > 0) {
    return { notesFile: candidate, cleanup() {} };
  }

  // In `--json` mode `cutver release publish` forbids `--notes-file -`, so rendered changelog
  // notes are written to a temp file outside the repository (keeping the clean-tree guard happy).
  try {
    const rendered = cutver.changelogLatest();
    if (typeof rendered === "string" && rendered.trim().length > 0) {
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
  } catch {
    // Allow publish without notes when the repo has no changelog/release_notes configured.
  }
  return { notesFile: null, cleanup() {} };
}

export function resolveHeadCommit(root) {
  return runGit(root, ["rev-parse", "HEAD"]).stdout;
}
