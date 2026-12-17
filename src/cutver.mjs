// Thin process drivers for the installed `cutver` CLI (`schemaVersion: 1`) and local `git`.

import { spawnSync } from "node:child_process";

export class CutverError extends Error {
  constructor({ code, exitCode, message }) {
    super(message);
    this.name = "CutverError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function runGit(cwd, args, { allowFailure = false } = {}) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error) {
    throw new Error(`Failed to execute git ${args.join(" ")}: ${res.error.message}`);
  }
  const stdout = (res.stdout ?? "").trim();
  const stderr = (res.stderr ?? "").trim();
  if (res.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed (exit ${res.status}): ${stderr || stdout}`);
  }
  return { status: res.status ?? 1, stdout, stderr };
}

export function createCutverDriver({ binary = "cutver", root }) {
  function execJson(args, { stdinText = null, acceptExit2 = false } = {}) {
    const fullArgs = ["--root", root, "--no-ci", ...args];
    const res = spawnSync(binary, fullArgs, {
      encoding: "utf8",
      input: stdinText ?? undefined,
      stdio: [stdinText === null ? "ignore" : "pipe", "pipe", "pipe"],
    });
    if (res.error) {
      throw new CutverError({
        code: "spawn",
        exitCode: 1,
        message: `Failed to execute '${binary}': ${res.error.message}`,
      });
    }
    const exitCode = res.status ?? 1;
    const stdout = (res.stdout ?? "").trim();
    const stderr = (res.stderr ?? "").trim();

    if (exitCode === 0 || (acceptExit2 && exitCode === 2)) {
      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch (err) {
        throw new CutverError({
          code: "contract_parse",
          exitCode: 1,
          message: `Invalid JSON from '${binary} ${args.join(" ")}': ${err.message}; stdout=${stdout}`,
        });
      }
      if (parsed.schemaVersion !== 1) {
        throw new CutverError({
          code: "contract_version",
          exitCode: 1,
          message: `Unsupported cutver schemaVersion=${parsed.schemaVersion} (expected 1)`,
        });
      }
      return { exitCode, data: parsed };
    }

    throw decodeError(stderr, exitCode, args);
  }

  function execText(args) {
    const fullArgs = ["--root", root, "--no-ci", ...args];
    const res = spawnSync(binary, fullArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.error) {
      throw new CutverError({
        code: "spawn",
        exitCode: 1,
        message: `Failed to execute '${binary}': ${res.error.message}`,
      });
    }
    const exitCode = res.status ?? 1;
    const stdout = (res.stdout ?? "").trim();
    const stderr = (res.stderr ?? "").trim();
    if (exitCode === 0) {
      return stdout;
    }
    throw decodeError(stderr, exitCode, args);
  }

  return {
    plan({ level = "auto", channel = "", skipPreflight = [] } = {}) {
      const args = ["release", "plan", level];
      if (channel) args.push("--channel", channel);
      for (const step of skipPreflight) args.push("--skip-preflight", step);
      args.push("--json");
      return execJson(args).data;
    },

    bumpLocalDeferred({ level = "auto", channel = "", skipPreflight = [], dryRun = false } = {}) {
      const args = ["release", "bump", level, "--defer-publish", "--no-push"];
      if (channel) args.push("--channel", channel);
      for (const step of skipPreflight) args.push("--skip-preflight", step);
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson(args).data;
    },

    publish({ tag, commit, notesFile = null, requireGates = [], resume = false, dryRun = false } = {}) {
      const args = ["release", "publish", "--tag", tag];
      if (commit) args.push("--commit", commit);
      if (notesFile) args.push("--notes-file", notesFile);
      for (const gate of requireGates) args.push("--require-gate", gate);
      if (resume) args.push("--resume");
      if (dryRun) args.push("--dry-run");
      args.push("--json");
      return execJson(args).data;
    },

    changelogLatest() {
      return execText(["changelog", "latest"]);
    },
  };
}

function decodeError(stderr, exitCode, args) {
  try {
    const parsed = JSON.parse(stderr);
    if (parsed?.error?.code && parsed?.error?.message) {
      return new CutverError({
        code: parsed.error.code,
        exitCode: parsed.error.exitCode ?? exitCode,
        message: parsed.error.message,
      });
    }
  } catch {
    // Fall back to raw stderr when CLI failed before JSON selection.
  }
  return new CutverError({
    code: "cli",
    exitCode,
    message: stderr || `cutver ${args.join(" ")} exited with code ${exitCode}`,
  });
}
