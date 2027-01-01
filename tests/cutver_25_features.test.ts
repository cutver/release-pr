// Unit and real-binary E2E tests for Cutver 2.4/2.5 features: --package, notes-sync, and gate verify.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runAction, validatePackageName } from "#action";
import { CutverError, createCutverDriver, parseCutverVersion, runGit } from "#cutver";
import { detectModifiedReleaseNoteTags, runNotesSync } from "#notes-sync";
import { runPhaseA } from "#phase-a";
import { findMergedReleasePr, runPhaseB } from "#phase-b";
import { buildMarker, parseMarker, renderPrBody, rollingBranchName, sanitizeBranchSegment } from "#pr-body";
import type { CutverDriver, GateVerifyResult, GitHubClient, GitHubPullRequest, NotesSyncResult, ReleasePlan } from "#types";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";

function resolveCutverBinary(): string {
  if (process.env.CUTVER_BIN && fs.existsSync(process.env.CUTVER_BIN)) {
    return process.env.CUTVER_BIN;
  }
  const probe = spawnSync("cutver", ["--version"], { encoding: "utf8" });
  if (!probe.error && probe.status === 0) return "cutver";
  const exe = process.platform === "win32" ? "cutver.exe" : "cutver";
  const sibling = path.resolve(TESTS_DIR, "..", "..", "cutver", "target", "debug", exe);
  if (fs.existsSync(sibling)) return sibling;
  return "cutver";
}

function makePlan(overrides: Partial<ReleasePlan> = {}): ReleasePlan {
  return {
    schemaVersion: 1,
    read_only: true,
    level: "minor",
    current_version: "1.0.0",
    next_version: "1.1.0",
    tag: "core-v1.1.0",
    branch: "main",
    commit: COMMIT_SHA,
    manifests: [{ path: "crates/core/Cargo.toml", from: "1.0.0", to: "1.1.0" }],
    notes: "### Features\n- Add independent release support",
    ...overrides,
  };
}

function makeNoopGitHub(initialMerged: readonly GitHubPullRequest[] = []): GitHubClient {
  return {
    owner: "cutver",
    repo: "demo",
    async findOpenPr() {
      return null;
    },
    async createPr({ title, body, headBranch, baseBranch }) {
      return {
        number: 1,
        title,
        body,
        html_url: "https://github.com/cutver/demo/pull/1",
        head: { ref: headBranch },
        base: { ref: baseBranch },
        labels: [],
      };
    },
    async updatePr({ number, title, body }) {
      return { number, title, body, html_url: `https://github.com/cutver/demo/pull/${number}` };
    },
    async ensureLabel() {},
    async addLabel() {},
    async removeLabel() {},
    async findMergedPrsForCommit() {
      return initialMerged;
    },
  };
}

function makeStubCutver(overrides: Partial<CutverDriver> = {}): CutverDriver {
  return {
    version: () => "cutver 2.5.0-rc.1",
    plan: () => makePlan({ releasable: false }),
    bumpLocalDeferred: () => ({ released: false }),
    promoteLocalDeferred: () => ({ released: false }),
    publish: ({ tag }) => ({ tag, version: "1.1.0", commit: COMMIT_SHA }),
    notesSync: ({ tag, dryRun = false }) => ({
      schemaVersion: 1,
      tag,
      version: "1.1.0",
      commit: COMMIT_SHA,
      source: `.github/releases/${tag}.md`,
      plugin: "github-publish",
      release_url: `https://github.com/cutver/demo/releases/tag/${tag}`,
      changed: !dryRun,
      dry_run: dryRun,
    }),
    gateVerify: ({ commit, gate }) => ({
      schemaVersion: 1,
      ok: true,
      commit,
      reports: [
        {
          gate: gate ?? "smoke",
          integrity: { status: "pass", detail: "signature verified" },
          compliance: { status: "pass", detail: "policy satisfied" },
          freshness: { status: "pass", detail: "fresh" },
        },
      ],
    }),
    changelogLatest: () => "",
    ...overrides,
  };
}

function withTempRepo(run: (dir: string) => void | Promise<void>): void | Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-25-test-"));
  const finish = (): void => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const result = run(dir);
    if (result instanceof Promise) return result.finally(finish);
    finish();
  } catch (err) {
    finish();
    throw err;
  }
}

test("validatePackageName accepts scoped and unscoped identifiers and rejects invalid inputs", () => {
  for (const valid of ["", "core", "my-pkg_1", "@scope/pkg", "crates/cutver-core", "pkg.js"]) {
    assert.doesNotThrow(() => validatePackageName(valid), `expected '${valid}' to be valid`);
  }
  for (const invalid of ["bad pkg", "../escape", "a/../b", "/leading", "trailing/", "pkg;rm", "pkg\nline"]) {
    assert.throws(() => validatePackageName(invalid), /Invalid package/, `expected '${invalid}' to fail`);
  }
});

test("rollingBranchName, markers, and PR body handle package isolation and backwards compatibility", () => {
  assert.equal(sanitizeBranchSegment("@cutver/core"), "cutver-core");
  assert.equal(rollingBranchName({ baseBranch: "main" }), "cutver/release-main");
  assert.equal(rollingBranchName({ baseBranch: "main", channel: "rc" }), "cutver/release-main-rc");
  assert.equal(rollingBranchName({ baseBranch: "main", packageName: "core" }), "cutver/release-main-core");
  assert.equal(
    rollingBranchName({ baseBranch: "main", packageName: "@cutver/core", channel: "beta" }),
    "cutver/release-main-cutver-core-beta",
  );

  const legacyMarker = buildMarker({ tag: "v1.2.3", branch: "cutver/release-main" });
  assert.equal(legacyMarker, "<!-- cutver-release-pr:v1 tag=v1.2.3 branch=cutver/release-main -->");
  assert.deepEqual(parseMarker(legacyMarker), { tag: "v1.2.3", branch: "cutver/release-main" });

  const pkgMarker = buildMarker({ tag: "core-v1.1.0", branch: "cutver/release-main-core", packageName: "core" });
  assert.equal(pkgMarker, "<!-- cutver-release-pr:v1 tag=core-v1.1.0 branch=cutver/release-main-core package=core -->");
  assert.deepEqual(parseMarker(pkgMarker), {
    tag: "core-v1.1.0",
    branch: "cutver/release-main-core",
    packageName: "core",
  });

  const body = renderPrBody({
    plan: makePlan(),
    branch: "cutver/release-main-core",
    packageName: "core",
  });
  assert.equal(body.split("\n")[0], pkgMarker);
  assert.match(body, /\| Package \| `core` \|/);
  assert.match(body, /cutver release publish --package core --tag core-v1\.1\.0/);
  assert.match(body, /cutver release publish --resume --package core --tag core-v1\.1\.0 --commit <merge_sha>/);

  withTempRepo((dir) => {
    const tplPath = path.join(dir, "custom.md");
    fs.writeFileSync(tplPath, "Release {{tag}} for {{package}} on {{prBranch}}", "utf8");
    const custom = renderPrBody({
      plan: makePlan(),
      branch: "cutver/release-main-core",
      packageName: "core",
      root: dir,
      templatePath: tplPath,
    });
    assert.equal(custom.split("\n")[0], pkgMarker);
    assert.match(custom, /Release core-v1\.1\.0 for core on cutver\/release-main-core/);
  });
});

test("createCutverDriver forwards --package, notes-sync, and gate verify including exit 1 JSON reports", () => {
  const calls: string[][] = [];
  let nextResponse = { status: 0, stdout: "", stderr: "" };
  const driver = createCutverDriver({
    binary: "cutver",
    root: "/tmp/repo",
    spawnFn: ((_bin: string, args: readonly string[]) => {
      calls.push([...args]);
      return nextResponse;
    }) as unknown as typeof spawnSync,
  });

  nextResponse = { status: 0, stdout: JSON.stringify(makePlan()), stderr: "" };
  driver.plan({ level: "minor", channel: "rc", packageName: "core" });
  driver.bumpLocalDeferred({ level: "minor", channel: "rc", packageName: "core", dryRun: true });
  driver.promoteLocalDeferred({ channel: "stable", packageName: "core", dryRun: true });
  driver.publish({ tag: "core-v1.1.0", commit: COMMIT_SHA, packageName: "core", dryRun: true });

  assert.ok(calls[0]?.includes("--package") && calls[0]?.includes("core"));
  assert.ok(calls[1]?.includes("--package") && calls[1]?.includes("core"));
  assert.ok(calls[2]?.includes("--package") && calls[2]?.includes("core"));
  assert.ok(calls[3]?.includes("--package") && calls[3]?.includes("core"));

  const syncPayload: NotesSyncResult = {
    schemaVersion: 1,
    tag: "v1.2.3",
    version: "1.2.3",
    commit: COMMIT_SHA,
    source: ".github/releases/v1.2.3.md",
    plugin: "github-publish",
    changed: true,
    dry_run: false,
  };
  nextResponse = { status: 0, stdout: JSON.stringify(syncPayload), stderr: "" };
  const synced = driver.notesSync!({
    tag: "v1.2.3",
    notesFile: ".github/releases/v1.2.3.md",
    plugin: "github-publish",
    dryRun: true,
  });
  assert.equal(synced.changed, true);
  assert.deepEqual(calls[4], [
    "--root",
    "/tmp/repo",
    "--no-ci",
    "release",
    "notes-sync",
    "--tag",
    "v1.2.3",
    "--notes-file",
    ".github/releases/v1.2.3.md",
    "--plugin",
    "github-publish",
    "--dry-run",
    "--json",
  ]);

  const verifyFail: GateVerifyResult = {
    schemaVersion: 1,
    ok: false,
    commit: COMMIT_SHA,
    reports: [
      {
        gate: "smoke",
        integrity: { status: "fail", detail: "signature missing" },
        compliance: { status: "pass", detail: "ok" },
        freshness: { status: "pass", detail: "ok" },
      },
    ],
  };
  nextResponse = { status: 1, stdout: JSON.stringify(verifyFail), stderr: "" };
  const parsedFail = driver.gateVerify!({ commit: COMMIT_SHA, gate: "smoke" });
  assert.equal(parsedFail.ok, false);
  assert.equal(parsedFail.reports[0]?.integrity.status, "fail");
  assert.deepEqual(calls[5], [
    "--root",
    "/tmp/repo",
    "--no-ci",
    "gate",
    "verify",
    "smoke",
    "--commit",
    COMMIT_SHA,
    "--json",
  ]);

  nextResponse = {
    status: 1,
    stdout: "",
    stderr: JSON.stringify({ error: { code: "config", exitCode: 1, message: "missing [gates.trust]" } }),
  };
  assert.throws(
    () => driver.gateVerify!({ commit: COMMIT_SHA }),
    (err: unknown) => err instanceof CutverError && err.code === "config" && /gates\.trust/.test(err.message),
  );
});

test("runAction enforces upfront cutver version checks for package, notes-sync, and verify-gates", async () => {
  await assert.rejects(
    () =>
      runAction(
        { INPUT_PACKAGE: "core", INPUT_MODE: "prepare", GITHUB_REPOSITORY: "cutver/demo" },
        { cutver: makeStubCutver({ version: () => "cutver 2.3.0" }), github: makeNoopGitHub(), headSha: COMMIT_SHA },
      ),
    /package requires cutver >= 2\.4\.0/,
  );

  await assert.rejects(
    () =>
      runAction(
        { INPUT_MODE: "notes-sync", INPUT_TAG: "v1.0.0", GITHUB_REPOSITORY: "cutver/demo" },
        { cutver: makeStubCutver({ version: () => "cutver 2.3.0" }), github: makeNoopGitHub(), headSha: COMMIT_SHA },
      ),
    /mode: notes-sync requires cutver >= 2\.4\.0/,
  );

  await assert.rejects(
    () =>
      runAction(
        { INPUT_MODE: "publish", "INPUT_VERIFY-GATES": "true", GITHUB_REPOSITORY: "cutver/demo" },
        { cutver: makeStubCutver({ version: () => "cutver 2.4.0" }), github: makeNoopGitHub(), headSha: COMMIT_SHA },
      ),
    /verify-gates requires cutver >= 2\.5\.0-rc\.1/,
  );

  const okOutcome = await runAction(
    { INPUT_MODE: "notes-sync", INPUT_TAG: "v1.1.0", GITHUB_REPOSITORY: "cutver/demo" },
    { cutver: makeStubCutver({ version: () => "cutver 2.5.0-rc.1" }), github: makeNoopGitHub(), headSha: COMMIT_SHA },
  );
  assert.equal(okOutcome.phase, "notes-sync");
  assert.equal(okOutcome.tag, "v1.1.0");
});

test("findMergedReleasePr isolates package markers even when publishAnyChannel is true", async () => {
  const corePr: GitHubPullRequest = {
    number: 11,
    title: "chore(release): core-v1.1.0",
    body: buildMarker({ tag: "core-v1.1.0", branch: "cutver/release-main-core", packageName: "core" }),
    head: { ref: "cutver/release-main-core" },
    base: { ref: "main" },
  };
  const gh = makeNoopGitHub([corePr]);

  const rootMatch = await findMergedReleasePr({
    github: gh,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    publishAnyChannel: true,
  });
  assert.equal(rootMatch, null);

  const wrongPkg = await findMergedReleasePr({
    github: gh,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    packageName: "cli",
    publishAnyChannel: true,
  });
  assert.equal(wrongPkg, null);

  const exactPkg = await findMergedReleasePr({
    github: gh,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    packageName: "core",
    publishAnyChannel: true,
  });
  assert.equal(exactPkg?.pr.number, 11);
  assert.equal(exactPkg?.marker?.packageName, "core");

  await withTempRepo(async (dir) => {
    runGit(dir, ["init", "-q"]);
    let publishedPkg: string | undefined;
    const cutver = makeStubCutver({
      publish: ({ tag, packageName }) => {
        publishedPkg = packageName;
        return { tag, version: "1.1.0", commit: COMMIT_SHA };
      },
    });
    const out = await runPhaseB({
      root: dir,
      commitSha: COMMIT_SHA,
      mergedPr: corePr,
      marker: exactPkg?.marker ?? null,
      packageName: "core",
      cutver,
    });
    assert.equal(publishedPkg, "core");
    assert.equal(out.version, "1.1.0");
    assert.equal(out.tag, "core-v1.1.0");
  });
});

test("runPhaseB verifies gates before publish and fails closed with dimension details", async () => {
  await withTempRepo(async (dir) => {
    runGit(dir, ["init", "-q"]);
    const pr: GitHubPullRequest = { number: 22, head: { ref: "cutver/release-main" } };
    const marker = { tag: "v1.1.0", branch: "cutver/release-main" };

    const verifyCalls: Array<string | undefined> = [];
    let publishCalled = false;
    const passing = makeStubCutver({
      gateVerify: ({ commit, gate }) => {
        verifyCalls.push(gate);
        return {
          schemaVersion: 1,
          ok: true,
          commit,
          reports: [
            {
              gate: gate ?? "smoke",
              integrity: { status: "pass", detail: "ok" },
              compliance: { status: "pass", detail: "ok" },
              freshness: { status: "pass", detail: "ok" },
            },
          ],
        };
      },
      publish: ({ tag }) => {
        publishCalled = true;
        return { tag, version: "1.1.0", commit: COMMIT_SHA };
      },
    });
    await runPhaseB({
      root: dir,
      commitSha: COMMIT_SHA,
      mergedPr: pr,
      marker,
      requireGates: ["smoke", "build"],
      verifyGates: true,
      cutver: passing,
    });
    assert.deepEqual(verifyCalls, ["smoke", "build"]);
    assert.equal(publishCalled, true);

    verifyCalls.length = 0;
    publishCalled = false;
    await runPhaseB({
      root: dir,
      commitSha: COMMIT_SHA,
      mergedPr: pr,
      marker,
      verifyGates: true,
      cutver: passing,
    });
    assert.deepEqual(verifyCalls, [undefined]);
    assert.equal(publishCalled, true);

    publishCalled = false;
    const failing = makeStubCutver({
      gateVerify: ({ commit }) => ({
        schemaVersion: 1,
        ok: false,
        commit,
        reports: [
          {
            gate: "smoke",
            integrity: { status: "fail", detail: "bad Ed25519 signature" },
            compliance: { status: "pass", detail: "ok" },
            freshness: { status: "fail", detail: "attestation expired" },
          },
        ],
      }),
      publish: ({ tag }) => {
        publishCalled = true;
        return { tag, version: "1.1.0", commit: COMMIT_SHA };
      },
    });
    await assert.rejects(
      () => runPhaseB({ root: dir, commitSha: COMMIT_SHA, mergedPr: pr, marker, verifyGates: true, cutver: failing }),
      /integrity=fail: bad Ed25519 signature.*freshness=fail: attestation expired/,
    );
    assert.equal(publishCalled, false);
  });
});

test("runNotesSync auto-detects tagged note files, ignores untagged files, and rejects ambiguous notes-file", async () => {
  await withTempRepo(async (dir) => {
    runGit(dir, ["init", "-q"]);
    runGit(dir, ["config", "user.email", "test@example.com"]);
    runGit(dir, ["config", "user.name", "Test User"]);
    runGit(dir, ["checkout", "-B", "main"]);
    fs.mkdirSync(path.join(dir, ".github", "releases"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github", "releases", "v1.0.0.md"), "v1\n");
    fs.writeFileSync(path.join(dir, ".github", "releases", "v1.1.0.md"), "v1.1\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-q", "-m", "chore: init"]);
    runGit(dir, ["tag", "-a", "v1.0.0", "-m", "Release 1.0.0"]);
    runGit(dir, ["tag", "-a", "v1.1.0", "-m", "Release 1.1.0"]);

    // Untagged edit only -> noop.
    fs.writeFileSync(path.join(dir, ".github", "releases", "draft.md"), "not a tag\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-q", "-m", "docs: draft notes"]);
    assert.deepEqual(detectModifiedReleaseNoteTags(dir), []);
    const noopOut = await runNotesSync({ root: dir, cutver: makeStubCutver() });
    assert.equal(noopOut.phase, "noop");

    // Two tagged files edited in one commit -> sync both, reject explicit notesFile.
    fs.writeFileSync(path.join(dir, ".github", "releases", "v1.0.0.md"), "v1 updated\n");
    fs.writeFileSync(path.join(dir, ".github", "releases", "v1.1.0.md"), "v1.1 updated\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-q", "-m", "docs: update published notes"]);

    const syncedCalls: Array<{ tag: string; notesFile: string | null | undefined; dryRun: boolean | undefined }> = [];
    const driver = makeStubCutver({
      notesSync: ({ tag, notesFile, dryRun }) => {
        syncedCalls.push({ tag, notesFile, dryRun });
        return {
          schemaVersion: 1,
          tag,
          version: tag.slice(1),
          commit: COMMIT_SHA,
          source: notesFile ?? "",
          plugin: "github-publish",
          changed: !dryRun,
          dry_run: Boolean(dryRun),
        };
      },
    });

    await assert.rejects(
      () => runNotesSync({ root: dir, notesFile: "override.md", cutver: driver }),
      /Cannot combine explicit 'notes-file'/,
    );

    const multiOut = await runNotesSync({ root: dir, dryRun: true, cutver: driver });
    assert.equal(multiOut.phase, "notes-sync");
    assert.equal(multiOut.tag, "v1.0.0,v1.1.0");
    assert.equal(syncedCalls.length, 2);
    assert.equal(syncedCalls[0]?.dryRun, true);
    assert.equal(syncedCalls[0]?.notesFile, ".github/releases/v1.0.0.md");
  });
});

test("E2E: independent workspace --package flow runs against real cutver >= 2.4.0", async (t) => {
  const cutverBin = resolveCutverBinary();
  const versionProbe = spawnSync(cutverBin, ["--version"], { encoding: "utf8" });
  const parsed = versionProbe.status === 0 ? parseCutverVersion(versionProbe.stdout) : null;
  if (!parsed || parsed.major < 2 || (parsed.major === 2 && parsed.minor < 4)) {
    t.skip(`requires cutver >= 2.4.0 (found: ${versionProbe.stdout.trim() || "unavailable"})`);
    return;
  }

  await withTempRepo(async (base) => {
    const work = path.join(base, "work");
    const remote = path.join(base, "origin.git");
    fs.mkdirSync(path.join(work, "packages", "core"), { recursive: true });
    fs.mkdirSync(path.join(work, "packages", "cli"), { recursive: true });
    fs.mkdirSync(remote, { recursive: true });
    runGit(remote, ["init", "--bare", "-q"]);

    fs.writeFileSync(
      path.join(work, "packages", "core", "package.json"),
      '{\n  "name": "core",\n  "version": "1.0.0"\n}\n',
    );
    fs.writeFileSync(
      path.join(work, "packages", "cli", "package.json"),
      '{\n  "name": "cli",\n  "version": "1.0.0"\n}\n',
    );
    fs.writeFileSync(
      path.join(work, "CHANGELOG.md"),
      "# Changelog\n\n## [1.0.0] - 2026-01-01\n\n### Features\n\n- Initial release\n",
    );
    fs.writeFileSync(
      path.join(work, "cutver.toml"),
      `[workspace]
versioning = "independent"
release_units = "independent"

[[manifest]]
path = "packages/core/package.json"
kind = "json"
field = "version"
package = "core"
primary = true

[[manifest]]
path = "packages/cli/package.json"
kind = "json"
field = "version"
package = "cli"

[changelog]
path = "CHANGELOG.md"

[git]
tag_prefix = "v"
require_clean_tree = true
require_branch = "main"

[publish]
push = true
`,
    );

    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "test@example.com"]);
    runGit(work, ["config", "user.name", "Test User"]);
    runGit(work, ["checkout", "-B", "main"]);
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "chore: init workspace"]);
    runGit(work, ["tag", "-a", "core-v1.0.0", "-m", "Release core 1.0.0"]);
    runGit(work, ["tag", "-a", "cli-v1.0.0", "-m", "Release cli 1.0.0"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "main", "--tags"]);

    fs.writeFileSync(path.join(work, "packages", "core", "index.js"), "export const answer = 42;\n");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "fix(core): return 42"]);
    runGit(work, ["push", "-q", "origin", "main"]);

    const cutver = createCutverDriver({ binary: cutverBin, root: work });
    const gh = makeNoopGitHub();
    const coreOut = await runPhaseA({ root: work, baseBranch: "main", packageName: "core", cutver, github: gh });
    assert.equal(coreOut.phase, "prepare");
    assert.equal(coreOut.tag, "core-v1.0.1");
    assert.equal(coreOut.prBranch, "cutver/release-main-core");

    const cliOut = await runPhaseA({ root: work, baseBranch: "main", packageName: "cli", cutver, github: gh });
    assert.equal(cliOut.phase, "noop");
  });
});
