// Action orchestration facade: routes `auto`, `prepare`, `promote`, `publish`, and `notes-sync`.

import path from "node:path";

import { assertMinCutverVersion, createCutverDriver } from "#cutver";
import * as gha from "#gha";
import { createGitHubClient } from "#github";
import { runNotesSync } from "#notes-sync";
import { runPhaseA } from "#phase-a";
import { findMergedReleasePr, resolveHeadCommit, runPhaseB } from "#phase-b";
import type { ActionMode, ActionOutcome, CutverDriver, EnvMap, GitHubClient } from "#types";

const VALID_MODES = new Set<string>(["auto", "prepare", "promote", "publish", "notes-sync"]);
const CHANNEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const PACKAGE_NAME_PATTERN = /^[a-zA-Z0-9@._/-]+$/;
const MIN_PROMOTE_CUTVER_VERSION = "2.3.0";
const MIN_PACKAGE_CUTVER_VERSION = "2.4.0";
const MIN_NOTES_SYNC_CUTVER_VERSION = "2.4.0";
const MIN_VERIFY_GATES_CUTVER_VERSION = "2.5.0-rc.1";

export function validateChannel(channel: string): void {
  if (!channel || channel === "stable") return;
  if (CHANNEL_PATTERN.test(channel) && /[a-z]/.test(channel)) return;
  throw new Error(
    `Invalid channel '${channel}': expected 'stable' or a lowercase SemVer prerelease identifier containing at least one letter (e.g. alpha, beta, rc, canary)`,
  );
}

export function validatePackageName(packageName: string): void {
  if (!packageName) return;
  const hasInvalidSegments = packageName.startsWith("/") || packageName.endsWith("/") || packageName.includes("..");
  if (!PACKAGE_NAME_PATTERN.test(packageName) || hasInvalidSegments) {
    throw new Error(
      `Invalid package '${packageName}': expected a package identifier using letters, digits, '@', '.', '_', '/', or '-' without '..' or leading/trailing '/'`,
    );
  }
}

interface ActionConfig {
  readonly mode: ActionMode;
  readonly root: string;
  readonly baseBranch: string;
  readonly packageName: string;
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
  readonly verifyGates: boolean;
  readonly tag: string;
  readonly notesFile: string;
  readonly notesSyncPlugin: string;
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
    throw new Error(`Invalid mode '${mode}': expected 'auto', 'prepare', 'promote', 'publish', or 'notes-sync'`);
  }
  const channel = gha.getInput("channel", "", env);
  validateChannel(channel);
  const packageName = gha.getInput("package", "", env);
  validatePackageName(packageName);
  return {
    mode: mode as ActionMode,
    root: path.resolve(gha.getInput("working-directory", ".", env)),
    baseBranch: gha.getInput("base-branch", "", env) || env.GITHUB_REF_NAME || "main",
    packageName,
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
    verifyGates: gha.getBoolInput("verify-gates", false, env),
    tag: gha.getInput("tag", "", env),
    notesFile: gha.getInput("notes-file", "", env),
    notesSyncPlugin: gha.getInput("notes-sync-plugin", "", env),
    cutverBin: gha.getInput("cutver-bin", "cutver", env),
    gitUserName: gha.getInput("git-user-name", "cutver-release[bot]", env),
    gitUserEmail: gha.getInput("git-user-email", "cutver-release[bot]@users.noreply.github.com", env),
    dryRun: gha.getBoolInput("dry-run", false, env),
    token: gha.getInput("token", "", env) || env.GITHUB_TOKEN || "",
    repository: env.GITHUB_REPOSITORY || "",
    apiUrl: env.GITHUB_API_URL || "https://api.github.com",
  };
}

function assertRequiredVersions(config: ActionConfig, cutver: CutverDriver): void {
  const needsCheck =
    config.mode === "promote" ||
    config.mode === "notes-sync" ||
    Boolean(config.packageName) ||
    config.verifyGates;
  if (!needsCheck || typeof cutver.version !== "function") return;

  const detected = cutver.version();
  if (config.mode === "promote") {
    assertMinCutverVersion(detected, MIN_PROMOTE_CUTVER_VERSION, "mode: promote");
  }
  if (config.packageName) {
    assertMinCutverVersion(detected, MIN_PACKAGE_CUTVER_VERSION, "package");
  }
  if (config.mode === "notes-sync") {
    assertMinCutverVersion(detected, MIN_NOTES_SYNC_CUTVER_VERSION, "mode: notes-sync");
  }
  if (config.verifyGates) {
    assertMinCutverVersion(detected, MIN_VERIFY_GATES_CUTVER_VERSION, "verify-gates");
  }
}

function formatStepSummary(outcome: ActionOutcome, packageName: string): string {
  const cell = (value: string): string => (value ? `\`${value}\`` : "-");
  const prCell = outcome.prNumber
    ? outcome.prUrl
      ? `[#${outcome.prNumber}](${outcome.prUrl})`
      : `#${outcome.prNumber}`
    : "-";
  const rows: [string, string][] = [["Phase", `\`${outcome.phase}\``]];
  if (packageName) rows.push(["Package", cell(packageName)]);
  rows.push(
    ["Version", cell(outcome.version)],
    ["Tag", cell(outcome.tag)],
    ["Branch", cell(outcome.prBranch)],
    ["PR", prCell],
    ["Commit", cell(outcome.commit)],
    ["Released", `\`${outcome.released ? "true" : "false"}\``],
  );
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
  if (config.mode === "notes-sync") {
    return runNotesSync({
      root: config.root,
      tag: config.tag,
      notesFile: config.notesFile,
      plugin: config.notesSyncPlugin,
      dryRun: config.dryRun,
      cutver,
      log: gha,
    });
  }

  if (config.mode === "publish" || config.mode === "auto") {
    const merged = await findMergedReleasePr({
      github,
      commitSha: headSha,
      baseBranch: config.baseBranch,
      packageName: config.packageName,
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
        packageName: config.packageName,
        requireGates: config.requireGates,
        verifyGates: config.verifyGates,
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
    packageName: config.packageName,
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
  assertRequiredVersions(config, cutver);
  const github =
    ports.github ??
    createGitHubClient({ token: config.token, repository: config.repository, apiUrl: config.apiUrl });
  const headSha = ports.headSha ?? resolveHeadCommit(config.root);
  const outcome = await resolveOutcome(config, cutver, github, headSha);
  gha.appendStepSummary(formatStepSummary(outcome, config.packageName), env);
  exportOutcome(outcome, env);
  return outcome;
}
