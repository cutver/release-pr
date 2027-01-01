// Thin process drivers for the installed `cutver` CLI (`schemaVersion: 1`) and local `git`.

import { spawnSync } from "node:child_process";

import type {
  BumpResult,
  CutverDriver,
  GateVerifyResult,
  GitCommandResult,
  NotesSyncResult,
  PublishResult,
  ReleasePlan,
} from "#types";

export interface CutverErrorParams {
  readonly code: string;
  readonly exitCode: number;
  readonly message: string;
}

export class CutverError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor({ code, exitCode, message }: CutverErrorParams) {
    super(message);
    this.name = "CutverError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

interface ExecJsonOptions {
  readonly stdinText?: string | null;
  readonly acceptExit2?: boolean;
}

interface CutverErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly exitCode?: number;
    readonly message?: string;
  };
}

export function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly allowFailure?: boolean } = {},
): GitCommandResult {
  const allowFailure = options.allowFailure ?? false;
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) {
    throw new Error(`Failed to execute git ${args.join(" ")}: ${result.error.message}`);
  }
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.status}): ${stderr || stdout}`);
  }
  return { status: result.status ?? 1, stdout, stderr };
}

function parseJsonContract<T extends { readonly schemaVersion?: number }>(
  binary: string,
  args: readonly string[],
  stdout: string,
): T {
  let parsed: T;
  try {
    parsed = JSON.parse(stdout) as T;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CutverError({
      code: "contract_parse",
      exitCode: 1,
      message: `Invalid JSON from '${binary} ${args.join(" ")}': ${detail}; stdout=${stdout}`,
    });
  }
  if (parsed.schemaVersion !== 1) {
    throw new CutverError({
      code: "contract_version",
      exitCode: 1,
      message: `Unsupported cutver schemaVersion=${String(parsed.schemaVersion)} (expected 1)`,
    });
  }
  return parsed;
}

function decodeError(stderr: string, exitCode: number, args: readonly string[]): CutverError {
  try {
    const parsed = JSON.parse(stderr) as CutverErrorEnvelope;
    if (parsed.error?.code && parsed.error.message) {
      return new CutverError({
        code: parsed.error.code,
        exitCode: parsed.error.exitCode ?? exitCode,
        message: parsed.error.message,
      });
    }
  } catch (parseErr) {
    void parseErr;
  }
  return new CutverError({
    code: "cli",
    exitCode,
    message: stderr || `cutver ${args.join(" ")} exited with code ${exitCode}`,
  });
}

function invokeCutver(
  spawnFn: typeof spawnSync,
  binary: string,
  root: string,
  args: readonly string[],
  stdinText: string | null = null,
): GitCommandResult {
  const fullArgs = ["--root", root, "--no-ci", ...args];
  const result = spawnFn(binary, fullArgs, {
    encoding: "utf8",
    ...(stdinText !== null ? { input: stdinText } : {}),
    stdio: [stdinText === null ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (result.error) {
    throw new CutverError({
      code: "spawn",
      exitCode: 1,
      message: `Failed to execute '${binary}': ${result.error.message}`,
    });
  }
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

const SEMVER_PATTERN =
  /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\s|$)/;
const NUMERIC_ID_PATTERN = /^\d+$/;

export interface ParsedCutverVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

export function parseCutverVersion(raw: string): ParsedCutverVersion | null {
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (!match) return null;
  const [, majorText, minorText, patchText, prerelease] = match;
  return {
    major: Number(majorText),
    minor: Number(minorText),
    patch: Number(patchText),
    prerelease: prerelease ?? null,
  };
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = NUMERIC_ID_PATTERN.test(a);
  const bNum = NUMERIC_ID_PATTERN.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsedVersions(a: ParsedCutverVersion, b: ParsedCutverVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const aIds = a.prerelease.split(".");
  const bIds = b.prerelease.split(".");
  const limit = Math.min(aIds.length, bIds.length);
  for (let i = 0; i < limit; i += 1) {
    const diff = compareIdentifiers(aIds[i]!, bIds[i]!);
    if (diff !== 0) return diff;
  }
  return aIds.length - bIds.length;
}

function formatParsedVersion(version: ParsedCutverVersion): string {
  const core = `${version.major}.${version.minor}.${version.patch}`;
  return version.prerelease ? `${core}-${version.prerelease}` : core;
}

export function assertMinCutverVersion(rawVersion: string, minVersion: string, feature: string): void {
  const required = parseCutverVersion(minVersion);
  if (!required) {
    throw new Error(`Invalid minimum cutver version requirement '${minVersion}'`);
  }
  const trimmed = rawVersion.trim();
  const detected = parseCutverVersion(trimmed);
  if (!detected) {
    throw new Error(
      `Cannot parse cutver version '${trimmed}' for ${feature} (requires cutver >= ${minVersion}). Upgrade cutver via cutver/setup@v1 with version: "2.x".`,
    );
  }
  if (compareParsedVersions(detected, required) < 0) {
    throw new Error(
      `${feature} requires cutver >= ${minVersion}, but detected ${formatParsedVersion(detected)} ('${trimmed}'). Upgrade cutver via cutver/setup@v1 with version: "2.x".`,
    );
  }
}

export function createCutverDriver(options: {
  readonly binary?: string;
  readonly root: string;
  readonly spawnFn?: typeof spawnSync;
}): CutverDriver {
  const binary = options.binary ?? "cutver";
  const spawnFn = options.spawnFn ?? spawnSync;
  const { root } = options;

  function execJson<T extends { readonly schemaVersion?: number }>(
    args: readonly string[],
    execOptions: ExecJsonOptions = {},
  ): { readonly exitCode: number; readonly data: T } {
    const res = invokeCutver(spawnFn, binary, root, args, execOptions.stdinText ?? null);
    const isAcceptedExit = res.status === 0 || (execOptions.acceptExit2 === true && res.status === 2);
    if (!isAcceptedExit) {
      throw decodeError(res.stderr, res.status, args);
    }
    return { exitCode: res.status, data: parseJsonContract<T>(binary, args, res.stdout) };
  }

  function execText(args: readonly string[]): string {
    const res = invokeCutver(spawnFn, binary, root, args);
    if (res.status !== 0) {
      throw decodeError(res.stderr, res.status, args);
    }
    return res.stdout;
  }

  return {
    version() {
      const result = spawnFn(binary, ["--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error) {
        throw new CutverError({
          code: "spawn",
          exitCode: 1,
          message: `Failed to execute '${binary}': ${result.error.message}`,
        });
      }
      const stdout = (result.stdout ?? "").trim();
      const stderr = (result.stderr ?? "").trim();
      const status = result.status ?? 1;
      if (status !== 0) {
        throw decodeError(stderr, status, ["--version"]);
      }
      return stdout;
    },

    plan({ level = "auto", channel = "", packageName = "", skipPreflight = [] } = {}) {
      const args = ["release", "plan", level];
      if (channel) args.push("--channel", channel);
      if (packageName) args.push("--package", packageName);
      for (const step of skipPreflight) args.push("--skip-preflight", step);
      args.push("--json");
      return execJson<ReleasePlan>(args).data;
    },

    bumpLocalDeferred({ level = "auto", channel = "", packageName = "", skipPreflight = [], dryRun = false } = {}) {
      const args = ["release", "bump", level, "--defer-publish", "--no-push"];
      if (channel) args.push("--channel", channel);
      if (packageName) args.push("--package", packageName);
      for (const step of skipPreflight) args.push("--skip-preflight", step);
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson<BumpResult>(args).data;
    },

    promoteLocalDeferred({ channel = "", packageName = "", skipPreflight = [], dryRun = false } = {}) {
      const args = ["release", "promote"];
      if (channel) args.push(channel);
      if (packageName) args.push("--package", packageName);
      for (const step of skipPreflight) args.push("--skip-preflight", step);
      args.push("--defer-publish", "--no-push");
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson<BumpResult>(args).data;
    },

    publish({ tag, commit, packageName = "", notesFile = null, requireGates = [], resume = false, dryRun = false }) {
      const args = ["release", "publish", "--tag", tag];
      if (commit) args.push("--commit", commit);
      if (packageName) args.push("--package", packageName);
      if (notesFile) args.push("--notes-file", notesFile);
      for (const gate of requireGates) args.push("--require-gate", gate);
      if (resume) args.push("--resume");
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson<PublishResult>(args).data;
    },

    notesSync({ tag, notesFile = null, plugin = "", dryRun = false }) {
      const args = ["release", "notes-sync", "--tag", tag];
      if (notesFile) args.push("--notes-file", notesFile);
      if (plugin) args.push("--plugin", plugin);
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson<NotesSyncResult>(args).data;
    },

    gateVerify({ commit, gate = "" }) {
      const args = ["gate", "verify"];
      if (gate) args.push(gate);
      args.push("--commit", commit, "--json");
      const res = invokeCutver(spawnFn, binary, root, args);
      if (res.status === 0 || res.stdout.startsWith("{")) {
        return parseJsonContract<GateVerifyResult>(binary, args, res.stdout);
      }
      throw decodeError(res.stderr, res.status, args);
    },

    changelogLatest() {
      return execText(["changelog", "latest"]);
    },
  };
}
