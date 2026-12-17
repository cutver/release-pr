// Main entrypoint for `cutver/release-pr`: routes `auto`, `prepare` (Phase A), and `publish` (Phase B).

import path from "node:path";

import { createCutverDriver } from "./cutver.mjs";
import * as gha from "./gha.mjs";
import { createGitHubClient } from "./github.mjs";
import { runPhaseA } from "./phase-a.mjs";
import { findMergedReleasePr, resolveHeadCommit, runPhaseB } from "./phase-b.mjs";

export async function run(env = process.env) {
  const mode = gha.getInput("mode", "auto", env);
  if (!["auto", "prepare", "publish"].includes(mode)) {
    throw new Error(`Invalid mode '${mode}': expected 'auto', 'prepare', or 'publish'`);
  }

  const root = path.resolve(gha.getInput("working-directory", ".", env));
  const baseBranch = gha.getInput("base-branch", "", env) || env.GITHUB_REF_NAME || "main";
  const channel = gha.getInput("channel", "", env);
  const bump = gha.getInput("bump", "auto", env);
  const branchPrefix = gha.getInput("branch-prefix", "cutver/release", env);
  const label = gha.getInput("label", "cutver:release", env);
  const prTitlePrefix = gha.getInput("pr-title-prefix", "chore(release):", env);
  const seedReleaseNotes = gha.getBoolInput("seed-release-notes", true, env);
  const skipPreflight = gha.getCsvInput("skip-preflight", env);
  const requireGates = gha.getCsvInput("require-gate", env);
  const cutverBin = gha.getInput("cutver-bin", "cutver", env);
  const gitUserName = gha.getInput("git-user-name", "cutver-release[bot]", env);
  const gitUserEmail = gha.getInput("git-user-email", "cutver-release[bot]@users.noreply.github.com", env);
  const dryRun = gha.getBoolInput("dry-run", false, env);
  const token = gha.getInput("token", "", env) || env.GITHUB_TOKEN || "";
  const repository = env.GITHUB_REPOSITORY || "";
  const apiUrl = env.GITHUB_API_URL || "https://api.github.com";

  const cutver = createCutverDriver({ binary: cutverBin, root });
  const github = createGitHubClient({ token, repository, apiUrl });

  const headSha = resolveHeadCommit(root);
  let outcome;

  if (mode === "publish" || mode === "auto") {
    const merged = await findMergedReleasePr({
      github,
      commitSha: headSha,
      baseBranch,
      branchPrefix,
      channel,
      label,
    });
    if (merged) {
      outcome = await runPhaseB({
        root,
        commitSha: headSha,
        mergedPr: merged.pr,
        marker: merged.marker,
        requireGates,
        gitUserName,
        gitUserEmail,
        dryRun,
        cutver,
        log: gha,
      });
    } else if (mode === "publish") {
      gha.notice(`Commit ${headSha} is not a merged Cutver Release PR; skipping Phase B.`);
      outcome = {
        phase: "noop",
        released: false,
        version: "",
        tag: "",
        commit: headSha,
        prNumber: "",
        prUrl: "",
        prBranch: "",
      };
    }
  }

  if (!outcome) {
    outcome = await runPhaseA({
      root,
      baseBranch,
      channel,
      bump,
      branchPrefix,
      label,
      prTitlePrefix,
      seedReleaseNotes,
      skipPreflight,
      gitUserName,
      gitUserEmail,
      dryRun,
      cutver,
      github,
      log: gha,
    });
  }

  gha.setOutput("phase", outcome.phase, env);
  gha.setOutput("pr-number", outcome.prNumber, env);
  gha.setOutput("pr-url", outcome.prUrl, env);
  gha.setOutput("pr-branch", outcome.prBranch, env);
  gha.setOutput("released", outcome.released ? "true" : "false", env);
  gha.setOutput("version", outcome.version, env);
  gha.setOutput("tag", outcome.tag, env);
  gha.setOutput("commit", outcome.commit, env);
  return outcome;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.env.GITHUB_ACTIONS === "true") {
  run().catch((err) => {
    gha.error(err?.message ?? String(err));
    process.exitCode = 1;
  });
}
