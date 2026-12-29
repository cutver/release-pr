// Deterministic unit tests for gha I/O, cutver-config, cutver driver errors, action routing, and Phase A note seeding.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runAction } from "#action";
import { readReleaseNotesDir, readTagPrefix } from "#cutver-config";
import { CutverError, assertMinCutverVersion, createCutverDriver, parseCutverVersion, runGit } from "#cutver";
import * as gha from "#gha";
import { runPhaseA } from "#phase-a";
import type { CutverDriver, GitHubClient, GitHubPullRequest } from "#types";

function withTempDir(run: (dir: string) => void | Promise<void>): void | Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-unit-"));
  const finish = (): void => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const result = run(dir);
    if (result instanceof Promise) {
      return result.finally(finish);
    }
    finish();
  } catch (err) {
    finish();
    throw err;
  }
}

test("gha input parsing, output serialization, and annotation escaping work deterministically", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-gha-"));
  try {
    const outputFile = path.join(dir, "github_output.txt");
    const env = {
      INPUT_BASE_BRANCH: "  main  ",
      INPUT_DRY_RUN: "TRUE",
      INPUT_REQUIRE_GATE: " ci, smoke , , build ",
      GITHUB_OUTPUT: outputFile,
    };

    assert.equal(gha.getInput("base branch", "fallback", env), "main");
    assert.equal(gha.getInput("missing", "fallback", env), "fallback");
    assert.equal(gha.getBoolInput("dry run", false, env), true);
    assert.equal(gha.getBoolInput("missing bool", false, env), false);
    assert.equal(gha.getBoolInput("false bool", true, { INPUT_FALSE_BOOL: "false" }), false);
    assert.throws(() => gha.getBoolInput("dry run", false, { INPUT_DRY_RUN: "yes" }), /true.*false/);
    assert.deepEqual(gha.getCsvInput("require gate", env), ["ci", "smoke", "build"]);
    assert.deepEqual(gha.getCsvInput("missing csv", env), []);

    gha.setOutput("tag", "v1.2.3", env);
    gha.setOutput("empty", null, env);
    gha.setOutput("ignored", "x", {});
    const written = fs.readFileSync(outputFile, "utf8");
    assert.match(written, /tag<<ghadelimiter_[0-9a-f]+\nv1\.2\.3\nghadelimiter_[0-9a-f]+/);

    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutWrites.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      gha.info("plain");
      gha.notice("50%\r\nline2");
      gha.warning("warn%1");
      gha.error("err\n2");
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
    assert.deepEqual(stdoutWrites, ["plain\n", "::notice::50%25%0D%0Aline2\n", "::warning::warn%251\n"]);
    assert.deepEqual(stderrWrites, ["::error::err%0A2\n"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gha.appendStepSummary appends markdown with trailing newline and no-ops when unset", () => {
  withTempDir((dir) => {
    const summaryFile = path.join(dir, "step_summary.md");

    gha.appendStepSummary("ignored when unset", {});
    gha.appendStepSummary("ignored when empty path", { GITHUB_STEP_SUMMARY: "" });
    assert.equal(fs.existsSync(summaryFile), false);

    gha.appendStepSummary("", { GITHUB_STEP_SUMMARY: summaryFile });
    assert.equal(fs.existsSync(summaryFile), false);

    gha.appendStepSummary("first line", { GITHUB_STEP_SUMMARY: summaryFile });
    gha.appendStepSummary("second line\n", { GITHUB_STEP_SUMMARY: summaryFile });
    assert.equal(fs.readFileSync(summaryFile, "utf8"), "first line\nsecond line\n");
  });
});

test("cutver-config reads release_notes.dir and git.tag_prefix with comments and quoting", () => {
  withTempDir((dir) => {
    assert.equal(readReleaseNotesDir(dir), null);
    assert.equal(readTagPrefix(dir), "v");

    fs.writeFileSync(
      path.join(dir, "cutver.toml"),
      [
        "[git]",
        "tag_prefix = 'pkg-v' # inline comment with # hash",
        "",
        "[release_notes]",
        'dir = "notes/releases/"',
        "[publish]",
        'dir = "ignored"',
      ].join("\n"),
      "utf8",
    );
    assert.equal(readTagPrefix(dir), "pkg-v");
    assert.equal(readReleaseNotesDir(dir), "notes/releases");

    fs.writeFileSync(path.join(dir, "cutver.toml"), "[release_notes]\n", "utf8");
    assert.equal(readReleaseNotesDir(dir), ".github/releases");
    assert.equal(readTagPrefix(dir), "v");
  });
});

test("createCutverDriver decodes structured errors, schema mismatches, invalid JSON, and spawn failures", () => {
  const makeStubDriver = (response: {
    readonly status?: number | null;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly error?: Error;
  }): CutverDriver =>
    createCutverDriver({
      binary: "cutver",
      root: "/tmp/demo",
      spawnFn: (() => ({
        status: response.status ?? 0,
        stdout: response.stdout ?? "",
        stderr: response.stderr ?? "",
        error: response.error,
      })) as unknown as typeof import("node:child_process").spawnSync,
    });

  assert.throws(
    () => makeStubDriver({ error: new Error("ENOENT") }).plan(),
    (err: unknown) => err instanceof CutverError && err.code === "spawn",
  );
  assert.throws(
    () => makeStubDriver({ stdout: "not-json" }).plan(),
    (err: unknown) => err instanceof CutverError && err.code === "contract_parse",
  );
  assert.throws(
    () => makeStubDriver({ stdout: JSON.stringify({ schemaVersion: 2 }) }).plan(),
    (err: unknown) => err instanceof CutverError && err.code === "contract_version",
  );
  assert.throws(
    () =>
      makeStubDriver({
        status: 1,
        stderr: JSON.stringify({ error: { code: "plan", exitCode: 1, message: "boom" } }),
      }).plan(),
    (err: unknown) => err instanceof CutverError && err.code === "plan" && err.message === "boom",
  );
  assert.throws(
    () => makeStubDriver({ status: 3, stderr: "raw failure" }).changelogLatest(),
    (err: unknown) => err instanceof CutverError && err.code === "cli" && err.exitCode === 3,
  );
  const bump = makeStubDriver({
    stdout: JSON.stringify({ schemaVersion: 1, released: false, version: "1.0.0", tag: "v1.0.0" }),
  }).bumpLocalDeferred({ channel: "rc", skipPreflight: ["lint"], dryRun: true });
  assert.equal(bump.tag, "v1.0.0");

  const pub = makeStubDriver({
    stdout: JSON.stringify({ schemaVersion: 1, tag: "v1.0.0", commit: "abc" }),
  }).publish({ tag: "v1.0.0", commit: "abc", requireGates: ["smoke"], resume: true, dryRun: true });
  assert.equal(pub.commit, "abc");
});

test("runAction routes invalid mode, publish noop, Phase B, and Phase A dry-run", async () => {
  const stubGitHub = (merged: readonly GitHubPullRequest[]): GitHubClient => ({
    owner: "cutver",
    repo: "demo",
    async findOpenPr() {
      return null;
    },
    async createPr() {
      throw new Error("unexpected createPr");
    },
    async updatePr() {
      throw new Error("unexpected updatePr");
    },
    async ensureLabel() {
      return;
    },
    async addLabel() {
      return;
    },
    async removeLabel() {
      return;
    },
    async findMergedPrsForCommit() {
      return merged;
    },
  });

  await assert.rejects(() => runAction({ INPUT_MODE: "bogus" }), /Invalid mode 'bogus'/);

  await withTempDir(async (dir) => {
    runGit(dir, ["init", "-q"]);
    runGit(dir, ["config", "user.email", "t@example.com"]);
    runGit(dir, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(dir, "cutver.toml"), '[git]\ntag_prefix = "v"\n[release_notes]\n', "utf8");
    fs.writeFileSync(path.join(dir, "a.txt"), "hello\n", "utf8");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-q", "-m", "feat: init"]);
    const headSha = runGit(dir, ["rev-parse", "HEAD"]).stdout;
    const outputFile = path.join(dir, "out.txt");
    const summaryFile = path.join(dir, "summary.md");

    const stubCutver: CutverDriver = {
      plan() {
        return {
          schemaVersion: 1,
          level: "minor",
          current_version: "0.1.0",
          next_version: "0.2.0",
          tag: "v0.2.0",
          branch: "main",
          notes: "## [0.2.0]\n\n### Features\n- Init\n\n## [Unreleased]\n",
          manifests: [{ path: "package.json", from: "0.1.0", to: "0.2.0" }],
        };
      },
      bumpLocalDeferred() {
        return { schemaVersion: 1, released: false, version: "0.2.0", tag: "v0.2.0", commit: headSha };
      },
      promoteLocalDeferred() {
        return { schemaVersion: 1, released: false, version: "0.2.0", tag: "v0.2.0", commit: headSha };
      },
      publish({ tag }) {
        return { schemaVersion: 1, tag, commit: headSha };
      },
      changelogLatest() {
        return "";
      },
    };

    const publishNoop = await runAction(
      {
        INPUT_MODE: "publish",
        "INPUT_WORKING-DIRECTORY": dir,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      { cutver: stubCutver, github: stubGitHub([]), headSha },
    );
    assert.equal(publishNoop.phase, "noop");
    assert.equal(publishNoop.released, false);
    const noopSummary = fs.readFileSync(summaryFile, "utf8");
    assert.match(noopSummary, /\| Phase \| `noop` \|/);
    assert.match(noopSummary, /\| Version \| - \|/);
    assert.match(noopSummary, /\| Tag \| - \|/);
    assert.match(noopSummary, /\| Branch \| - \|/);
    assert.match(noopSummary, /\| PR \| - \|/);
    assert.match(noopSummary, new RegExp(`\\| Commit \\| \`${headSha}\` \\|`));
    assert.match(noopSummary, /\| Released \| `false` \|/);

    fs.rmSync(summaryFile, { force: true });
    const publishMatch = await runAction(
      {
        INPUT_MODE: "auto",
        "INPUT_WORKING-DIRECTORY": dir,
        "INPUT_DRY-RUN": "true",
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      {
        cutver: stubCutver,
        github: stubGitHub([
          {
            number: 9,
            html_url: "https://github.com/cutver/demo/pull/9",
            body: "<!-- cutver-release-pr:v1 tag=v0.2.0 branch=cutver/release-main -->",
            base: { ref: "main" },
            head: { ref: "cutver/release-main" },
            merged_at: "2026-12-27T00:00:00Z",
          },
        ]),
        headSha,
      },
    );
    assert.equal(publishMatch.phase, "publish");
    assert.equal(publishMatch.version, "0.2.0");
    const publishSummary = fs.readFileSync(summaryFile, "utf8");
    assert.match(publishSummary, /\| Phase \| `publish` \|/);
    assert.match(publishSummary, /\| Version \| `0\.2\.0` \|/);
    assert.match(publishSummary, /\| Tag \| `v0\.2\.0` \|/);
    assert.match(publishSummary, /\| Branch \| `cutver\/release-main` \|/);
    assert.match(publishSummary, /\| PR \| \[#9\]\(https:\/\/github\.com\/cutver\/demo\/pull\/9\) \|/);
    assert.match(publishSummary, new RegExp(`\\| Commit \\| \`${headSha}\` \\|`));
    assert.match(publishSummary, /\| Released \| `false` \|/);

    fs.rmSync(summaryFile, { force: true });
    const prepareDryRun = await runAction(
      {
        INPUT_MODE: "prepare",
        "INPUT_WORKING-DIRECTORY": dir,
        "INPUT_DRY-RUN": "true",
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
      { cutver: stubCutver, github: stubGitHub([]), headSha },
    );
    assert.equal(prepareDryRun.phase, "prepare");
    assert.equal(prepareDryRun.tag, "v0.2.0");
    assert.equal(runGit(dir, ["config", "--local", "user.name"]).stdout, "Test");
    const prepareSummary = fs.readFileSync(summaryFile, "utf8");
    assert.match(prepareSummary, /\| Phase \| `prepare` \|/);
    assert.match(prepareSummary, /\| Version \| `0\.2\.0` \|/);
    assert.match(prepareSummary, /\| Tag \| `v0\.2\.0` \|/);
    assert.match(prepareSummary, /\| Branch \| `cutver\/release-main` \|/);
    assert.match(prepareSummary, /\| PR \| - \|/);
    assert.match(prepareSummary, new RegExp(`\\| Commit \\| \`${headSha}\` \\|`));
    assert.match(prepareSummary, /\| Released \| `false` \|/);
  });
});

test("Phase A strips trailing ## [Unreleased] when seeding release notes file", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-seed-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });
  try {
    runGit(remote, ["init", "--bare", "-q"]);
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "t@example.com"]);
    runGit(work, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(work, "cutver.toml"), '[git]\ntag_prefix = "v"\n[release_notes]\n', "utf8");
    fs.writeFileSync(path.join(work, "index.txt"), "v1\n", "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "feat: seed"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "HEAD:main"]);
    const baseCommit = runGit(work, ["rev-parse", "HEAD"]).stdout;

    let capturedBody = "";
    const github: GitHubClient = {
      owner: "cutver",
      repo: "demo",
      async findOpenPr() {
        return null;
      },
      async createPr({ body }) {
        capturedBody = body;
        return { number: 77, html_url: "https://example.test/pull/77" };
      },
      async updatePr() {
        throw new Error("unused");
      },
      async ensureLabel() {
        return;
      },
      async addLabel() {
        return;
      },
      async removeLabel() {
        return;
      },
      async findMergedPrsForCommit() {
        return [];
      },
    };
    const cutver: CutverDriver = {
      plan() {
        return {
          schemaVersion: 1,
          level: "minor",
          current_version: "0.1.0",
          next_version: "0.2.0",
          tag: "v0.2.0",
          branch: "main",
          commit: baseCommit,
          notes: "## [0.2.0]\n\n### Features\n- Seed check\n\n### Contributors\n- @alice\n\n## [Unreleased]\n",
          manifests: [{ path: "package.json", from: "0.1.0", to: "0.2.0" }],
        };
      },
      bumpLocalDeferred() {
        return { schemaVersion: 1, released: true, version: "0.2.0", tag: "v0.2.0", commit: baseCommit };
      },
      promoteLocalDeferred() {
        throw new Error("unused");
      },
      publish() {
        throw new Error("unused");
      },
      changelogLatest() {
        return "";
      },
    };

    const outcome = await runPhaseA({ root: work, baseBranch: "main", cutver, github });
    assert.equal(outcome.phase, "prepare");
    assert.ok(!capturedBody.includes("[Unreleased]"));

    const seededNotes = runGit(remote, [
      "show",
      "refs/heads/cutver/release-main:.github/releases/v0.2.0.md",
    ]).stdout;
    assert.ok(seededNotes.includes("Seed check"));
    assert.ok(!seededNotes.includes("[Unreleased]"), `seeded file leaked Unreleased: ${seededNotes}`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("Phase A prefers plan.releasable=false over git rev-list fallback and skips bump", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-plan-releasable-"));
  const work = path.join(base, "work");
  fs.mkdirSync(work, { recursive: true });
  try {
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "t@example.com"]);
    runGit(work, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(work, "a.txt"), "v1\n", "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "chore: initial"]);
    runGit(work, ["tag", "-a", "v1.0.0", "-m", "Release 1.0.0"]);
    fs.writeFileSync(path.join(work, "b.txt"), "v2\n", "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "feat: new commit after tag"]);
    const headSha = runGit(work, ["rev-parse", "HEAD"]).stdout;

    let bumpCalled = false;
    let findOpenPrCalled = false;
    const github: GitHubClient = {
      owner: "cutver",
      repo: "demo",
      async findOpenPr() {
        findOpenPrCalled = true;
        return null;
      },
      async createPr() {
        throw new Error("unexpected createPr");
      },
      async updatePr() {
        throw new Error("unexpected updatePr");
      },
      async ensureLabel() {
        return;
      },
      async addLabel() {
        return;
      },
      async removeLabel() {
        return;
      },
      async findMergedPrsForCommit() {
        return [];
      },
    };
    const cutver: CutverDriver = {
      plan() {
        return {
          schemaVersion: 1,
          level: "minor",
          current_version: "1.0.0",
          next_version: "1.1.0",
          tag: "v1.1.0",
          releasable: false,
          tag_prefix: "v",
          notes_path: null,
          commit: headSha,
        };
      },
      bumpLocalDeferred() {
        bumpCalled = true;
        return { schemaVersion: 1, released: true, version: "1.1.0", tag: "v1.1.0", commit: headSha };
      },
      promoteLocalDeferred() {
        throw new Error("unused");
      },
      publish() {
        throw new Error("unused");
      },
      changelogLatest() {
        return "";
      },
    };

    const outcome = await runPhaseA({ root: work, baseBranch: "main", cutver, github });
    assert.equal(outcome.phase, "noop");
    assert.equal(outcome.released, false);
    assert.equal(outcome.version, "1.0.0");
    assert.equal(outcome.commit, headSha);
    assert.equal(bumpCalled, false);
    assert.equal(findOpenPrCalled, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("Phase A skips release notes seeding when plan.notes_path is null even if cutver.toml configures [release_notes]", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-notes-null-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });
  try {
    runGit(remote, ["init", "--bare", "-q"]);
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "t@example.com"]);
    runGit(work, ["config", "user.name", "Test"]);
    fs.writeFileSync(
      path.join(work, "cutver.toml"),
      '[git]\ntag_prefix = "v"\n[release_notes]\ndir = "release-notes"\n',
      "utf8",
    );
    fs.writeFileSync(path.join(work, "index.txt"), "v1\n", "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "feat: init"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "HEAD:main"]);
    const baseCommit = runGit(work, ["rev-parse", "HEAD"]).stdout;

    let capturedBody = "";
    const github: GitHubClient = {
      owner: "cutver",
      repo: "demo",
      async findOpenPr() {
        return null;
      },
      async createPr({ body }) {
        capturedBody = body;
        return { number: 88, html_url: "https://example.test/pull/88" };
      },
      async updatePr() {
        throw new Error("unused");
      },
      async ensureLabel() {
        return;
      },
      async addLabel() {
        return;
      },
      async removeLabel() {
        return;
      },
      async findMergedPrsForCommit() {
        return [];
      },
    };
    const cutver: CutverDriver = {
      plan() {
        return {
          schemaVersion: 1,
          level: "minor",
          current_version: "0.1.0",
          next_version: "0.2.0",
          tag: "v0.2.0",
          releasable: true,
          tag_prefix: "v",
          notes_path: null,
          branch: "main",
          commit: baseCommit,
          notes: "## [0.2.0]\n\n### Features\n- No file notes\n",
          manifests: [{ path: "package.json", from: "0.1.0", to: "0.2.0" }],
        };
      },
      bumpLocalDeferred() {
        return { schemaVersion: 1, released: true, version: "0.2.0", tag: "v0.2.0", commit: baseCommit };
      },
      promoteLocalDeferred() {
        throw new Error("unused");
      },
      publish() {
        throw new Error("unused");
      },
      changelogLatest() {
        return "";
      },
    };

    const outcome = await runPhaseA({ root: work, baseBranch: "main", cutver, github });
    assert.equal(outcome.phase, "prepare");
    assert.ok(!capturedBody.includes("release-notes/v0.2.0.md"));
    assert.ok(!capturedBody.includes(".github/releases/v0.2.0.md"));

    const shown = runGit(remote, ["show", "refs/heads/cutver/release-main:release-notes/v0.2.0.md"], {
      allowFailure: true,
    });
    assert.notEqual(shown.status, 0, "must not seed release notes when plan.notes_path is null");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("parseCutverVersion parses standard, prerelease, build metadata, and rejects unparseable strings", () => {
  assert.deepEqual(parseCutverVersion("cutver 2.3.0"), {
    major: 2,
    minor: 3,
    patch: 0,
    prerelease: null,
  });
  assert.deepEqual(parseCutverVersion("cutver 2.4.0-rc.1"), {
    major: 2,
    minor: 4,
    patch: 0,
    prerelease: "rc.1",
  });
  assert.deepEqual(parseCutverVersion("2.3.0"), {
    major: 2,
    minor: 3,
    patch: 0,
    prerelease: null,
  });
  assert.deepEqual(parseCutverVersion("cutver 2.3.0+build.42"), {
    major: 2,
    minor: 3,
    patch: 0,
    prerelease: null,
  });
  assert.deepEqual(parseCutverVersion("cutver 2.3.0-rc.1+sha.deadbeef\n"), {
    major: 2,
    minor: 3,
    patch: 0,
    prerelease: "rc.1",
  });
  assert.deepEqual(parseCutverVersion("cutver v2.5.1-alpha.2 (abc123)"), {
    major: 2,
    minor: 5,
    patch: 1,
    prerelease: "alpha.2",
  });
  assert.equal(parseCutverVersion(""), null);
  assert.equal(parseCutverVersion("cutver unknown"), null);
  assert.equal(parseCutverVersion("cutver 2.3"), null);
  assert.equal(parseCutverVersion("cutver 2.3.0-"), null);
  assert.equal(parseCutverVersion("cutver 2.3.0-rc..1"), null);
  assert.equal(parseCutverVersion("cutver 1.2.3.4"), null);
});

test("assertMinCutverVersion enforces SemVer 2.0.0 ordering with actionable errors", () => {
  assert.doesNotThrow(() => assertMinCutverVersion("cutver 2.3.0", "2.3.0", "mode: promote"));
  assert.doesNotThrow(() => assertMinCutverVersion("cutver 2.4.0", "2.3.0", "mode: promote"));
  assert.doesNotThrow(() => assertMinCutverVersion("cutver 2.4.0-alpha.1", "2.3.0", "mode: promote"));
  assert.doesNotThrow(() => assertMinCutverVersion("cutver 3.0.0", "2.3.0", "mode: promote"));
  assert.doesNotThrow(() => assertMinCutverVersion("2.3.0+build.7", "2.3.0", "mode: promote"));

  assert.throws(
    () => assertMinCutverVersion("cutver 2.2.0", "2.3.0", "mode: promote"),
    /mode: promote.*>= 2\.3\.0.*2\.2\.0.*cutver\/setup@v1.*version: "2\.x"/,
  );
  assert.throws(
    () => assertMinCutverVersion("cutver 2.3.0-rc.1", "2.3.0", "mode: promote"),
    /mode: promote.*>= 2\.3\.0.*2\.3\.0-rc\.1.*cutver\/setup@v1.*version: "2\.x"/,
  );
  assert.throws(
    () => assertMinCutverVersion("cutver dev-build", "2.3.0", "mode: promote"),
    /cutver dev-build.*2\.3\.0.*cutver\/setup@v1.*version: "2\.x"/,
  );
  assert.throws(
    () => assertMinCutverVersion("cutver 2.3.0-alpha.1", "2.3.0-alpha.2", "mode: promote"),
    />= 2\.3\.0-alpha\.2.*2\.3\.0-alpha\.1/,
  );
  assert.throws(
    () => assertMinCutverVersion("cutver 2.3.0-alpha.2", "2.3.0-alpha.10", "mode: promote"),
    />= 2\.3\.0-alpha\.10.*2\.3\.0-alpha\.2/,
  );
  assert.doesNotThrow(() => assertMinCutverVersion("cutver 2.3.0-beta.1", "2.3.0-alpha.1", "mode: promote"));
});

test("createCutverDriver.version invokes --version without --root or --no-ci and surfaces errors", () => {
  let capturedBinary = "";
  let capturedArgs: readonly string[] = [];
  const okDriver = createCutverDriver({
    binary: "/opt/bin/cutver",
    root: "/tmp/demo",
    spawnFn: ((bin: string, args: readonly string[]) => {
      capturedBinary = bin;
      capturedArgs = args;
      return { status: 0, stdout: "  cutver 2.3.0\n", stderr: "" };
    }) as unknown as typeof import("node:child_process").spawnSync,
  });
  assert.equal(okDriver.version?.(), "cutver 2.3.0");
  assert.equal(capturedBinary, "/opt/bin/cutver");
  assert.deepEqual(capturedArgs, ["--version"]);

  const spawnFailDriver = createCutverDriver({
    binary: "cutver",
    root: "/tmp/demo",
    spawnFn: (() => ({
      status: null,
      stdout: "",
      stderr: "",
      error: new Error("ENOENT"),
    })) as unknown as typeof import("node:child_process").spawnSync,
  });
  assert.throws(
    () => spawnFailDriver.version?.(),
    (err: unknown) => err instanceof CutverError && err.code === "spawn",
  );

  const exitFailDriver = createCutverDriver({
    binary: "cutver",
    root: "/tmp/demo",
    spawnFn: (() => ({
      status: 2,
      stdout: "",
      stderr: "unknown flag: --version",
    })) as unknown as typeof import("node:child_process").spawnSync,
  });
  assert.throws(
    () => exitFailDriver.version?.(),
    (err: unknown) => err instanceof CutverError && err.code === "cli" && err.exitCode === 2 && /unknown flag/.test(err.message),
  );
});
