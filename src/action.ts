// Action orchestration facade: routes `auto`, `prepare` (Phase A), and `publish` (Phase B).

import path from "node:path";

import { assertMinCutverVersion, createCutverDriver } from "#cutver";
import * as gha from "#gha";
import { createGitHubClient } from "#github";
import { runPhaseA } from "#phase-a";
import { findMergedReleasePr, resolveHeadCommit, runPhaseB } from "#phase-b";
import type { ActionMode, ActionOutcome, CutverDriver, EnvMap, GitHubClient } from "#types";

const VALID_MODES = new Set<string>(["auto", "prepare", "promote", "publish"]);
const CHANNEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MIN_PROMOTE_CUTVER_VERSION = "2.3.0";

export function validateChannel(channel: string): void {
  if (!channel || channel === "stable") return;
  if (CHANNEL_PATTERN.test(channel) && /[a-z]/.test(channel)) return;
  throw new Error(
    `Invalid channel '${channel}': expected 'stable' or a lowercase SemVer prerelease identifier containing at least one letter (e.g. alpha, beta, rc, canary)`,
  );
}

interface ActionConfig {
  readonly mode: ActionMode;
  readonly root: string;
  readonly baseBranch: string;
  readonly channel: string;
  readonly bump: string;
  readonly branchPrefix: string;
  readonly label: string;
  readonly publishedLabel: string;
  readonly publishAnyChannel: boolean;
  readonly prTitlePrefix: string;
  readonly prBodyTemplate: string;
  readonly seedReleaseNotes: boolean;
  readonly skipPreflight: readonly string[];
  readonly requireGates: readonly string[];
  readonly cutverBin: string;
  readonly gitUserName: string;
  readonly gitUserEmail: string;
  readonly dryRun: boolean;
  readonly token: string;
  readonly repository: string;
  readonly apiUrl: string;
}

export interface ActionPorts {
  readonly cutver?: CutverDriver;
  readonly github?: GitHubClient;
  readonly headSha?: string;
}

function readActionConfig(env: EnvMap): ActionConfig {
  const mode = gha.getInput("mode", "auto", env);
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid mode '${mode}': expected 'auto', 'prepare', 'promote', or 'publish'`);
  }
  const channel = gha.getInput("channel", "", env);
  validateChannel(channel);
  return {
    mode: mode as ActionMode,
    root: path.resolve(gha.getInput("working-directory", ".", env)),
    baseBranch: gha.getInput("base-branch", "", env) || env.GITHUB_REF_NAME || "main",
    channel,
    bump: gha.getInput("bump", "auto", env),
    branchPrefix: gha.getInput("branch-prefix", "cutver/release", env),
    label: gha.getInput("label", "cutver:release", env),
    publishedLabel: gha.getInput("published-label", "cutver:released", env),
    publishAnyChannel: gha.getBoolInput("publish-any-channel", false, env),
    prTitlePrefix: gha.getInput("pr-title-prefix", "chore(release):", env),
    prBodyTemplate: gha.getInput("pr-body-template", "", env),
    seedReleaseNotes: gha.getBoolInput("seed-release-notes", true, env),
    skipPreflight: gha.getCsvInput("skip-preflight", env),
    requireGates: gha.getCsvInput("require-gate", env),
    cutverBin: gha.getInput("cutver-bin", "cutver", env),
    gitUserName: gha.getInput("git-user-name", "cutver-release[bot]", env),
    gitUserEmail: gha.getInput("git-user-email", "cutver-release[bot]@users.noreply.github.com", env),
    dryRun: gha.getBoolInput("dry-run", false, env),
    token: gha.getInput("token", "", env) || env.GITHUB_TOKEN || "",
    repository: env.GITHUB_REPOSITORY || "",
    apiUrl: env.GITHUB_API_URL || "https://api.github.com",
  };
}

function formatStepSummary(outcome: ActionOutcome): string {
  const cell = (value: string): string => (value ? `\`${value}\`` : "-");
  const prCell = outcome.prNumber
    ? outcome.prUrl
      ? `[#${outcome.prNumber}](${outcome.prUrl})`
      : `#${outcome.prNumber}`
    : "-";
  const rows: readonly [string, string][] = [
    ["Phase", `\`${outcome.phase}\``],
    ["Version", cell(outcome.version)],
    ["Tag", cell(outcome.tag)],
    ["Branch", cell(outcome.prBranch)],
    ["PR", prCell],
    ["Commit", cell(outcome.commit)],
    ["Released", `\`${outcome.released ? "true" : "false"}\``],
  ];
  return [
    "### Cutver Release PR",
    "",
    "| Field | Value |",
    "| :--- | :--- |",
    ...rows.map(([field, value]) => `| ${field} | ${value} |`),
    "",
  ].join("\n");
}

function exportOutcome(outcome: ActionOutcome, env: EnvMap): void {
  gha.setOutput("phase", outcome.phase, env);
  gha.setOutput("pr-number", outcome.prNumber, env);
  gha.setOutput("pr-url", outcome.prUrl, env);
  gha.setOutput("pr-branch", outcome.prBranch, env);
  gha.setOutput("released", outcome.released ? "true" : "false", env);
  gha.setOutput("version", outcome.version, env);
  gha.setOutput("tag", outcome.tag, env);
  gha.setOutput("commit", outcome.commit, env);
}

async function resolveOutcome(
  config: ActionConfig,
  cutver: CutverDriver,
  github: GitHubClient,
  headSha: string,
): Promise<ActionOutcome> {
  if (config.mode === "publish" || config.mode === "auto") {
    const merged = await findMergedReleasePr({
      github,
      commitSha: headSha,
      baseBranch: config.baseBranch,
      branchPrefix: config.branchPrefix,
      channel: config.channel,
      label: config.label,
      publishAnyChannel: config.publishAnyChannel,
    });
    if (merged) {
      return runPhaseB({
        root: config.root,
        commitSha: headSha,
        mergedPr: merged.pr,
        marker: merged.marker,
        requireGates: config.requireGates,
        gitUserName: config.gitUserName,
        gitUserEmail: config.gitUserEmail,
        dryRun: config.dryRun,
        cutver,
        github,
        label: config.label,
        publishedLabel: config.publishedLabel,
        log: gha,
      });
    }
    if (config.mode === "publish") {
      gha.notice(`Commit ${headSha} is not a merged Cutver Release PR; skipping Phase B.`);
      return {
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

  const isPromote = config.mode === "promote";
  return runPhaseA({
    root: config.root,
    baseBranch: config.baseBranch,
    channel: isPromote ? config.channel || "stable" : config.channel,
    promote: isPromote,
    bump: config.bump,
    branchPrefix: config.branchPrefix,
    label: config.label,
    prTitlePrefix: config.prTitlePrefix,
    prBodyTemplate: config.prBodyTemplate,
    seedReleaseNotes: config.seedReleaseNotes,
    skipPreflight: config.skipPreflight,
    gitUserName: config.gitUserName,
    gitUserEmail: config.gitUserEmail,
    dryRun: config.dryRun,
    cutver,
    github,
    log: gha,
  });
}

export async function runAction(env: EnvMap = process.env, ports: ActionPorts = {}): Promise<ActionOutcome> {
  const config = readActionConfig(env);
  const cutver = ports.cutver ?? createCutverDriver({ binary: config.cutverBin, root: config.root });
  if (config.mode === "promote" && typeof cutver.version === "function") {
    assertMinCutverVersion(cutver.version(), MIN_PROMOTE_CUTVER_VERSION, "mode: promote");
  }
  const github =
    ports.github ??
    createGitHubClient({ token: config.token, repository: config.repository, apiUrl: config.apiUrl });
  const headSha = ports.headSha ?? resolveHeadCommit(config.root);
  const outcome = await resolveOutcome(config, cutver, github, headSha);
  gha.appendStepSummary(formatStepSummary(outcome), env);
  exportOutcome(outcome, env);
  return outcome;
}
