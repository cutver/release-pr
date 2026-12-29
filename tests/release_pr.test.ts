// Unit and real-git E2E tests for `cutver/release-pr` (Phase A + Phase B + note preservation).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createCutverDriver, runGit } from "#cutver";
import { runPhaseA } from "#phase-a";
import { findMergedReleasePr, runPhaseB } from "#phase-b";
import { buildMarker, parseMarker, renderPrBody, rollingBranchName } from "#pr-body";
import type { CutverDriver, GitHubClient, GitHubPullRequest } from "#types";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));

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

interface FixtureRepo {
  readonly base: string;
  readonly work: string;
  readonly remote: string;
  cleanup(): void;
}

function createFixtureRepo(): FixtureRepo {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-release-pr-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });

  runGit(remote, ["init", "--bare", "-q"]);
  fs.writeFileSync(path.join(work, "package.json"), '{\n  "name": "demo",\n  "version": "1.2.3"\n}\n');
  fs.writeFileSync(
    path.join(work, "CHANGELOG.md"),
    "# Changelog\n\n## [1.2.3] - 2026-01-01\n\n### Features\n\n- Initial release\n",
  );
  fs.mkdirSync(path.join(work, ".github", "releases"), { recursive: true });
  fs.writeFileSync(path.join(work, ".github", "releases", "v1.2.3.md"), "## v1.2.3\n\nInitial release.\n");
  fs.writeFileSync(
    path.join(work, "cutver.toml"),
    `[version]
current_source = "package.json"

[[manifest]]
path = "package.json"
kind = "json"
field = "version"

[changelog]
path = "CHANGELOG.md"

[git]
tag_prefix = "v"
require_clean_tree = true
require_branch = "main"

[release_notes]
since = "v1.2.3"

[publish]
push = true
`,
  );

  runGit(work, ["init", "-q"]);
  runGit(work, ["config", "user.email", "test@example.com"]);
  runGit(work, ["config", "user.name", "Test User"]);
  runGit(work, ["checkout", "-B", "main"]);
  runGit(work, ["add", "."]);
  runGit(work, ["commit", "-q", "-m", "chore: initial commit"]);
  runGit(work, ["tag", "-a", "v1.2.3", "-m", "Release 1.2.3"]);
  runGit(work, ["remote", "add", "origin", remote]);
  runGit(work, ["push", "-q", "-u", "origin", "main", "--tags"]);

  return {
    base,
    work,
    remote,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

interface MutablePr {
  number: number;
  title: string;
  body: string;
  html_url: string;
  head: { ref: string };
  base: { ref: string };
  labels: Array<{ name: string }>;
  merged_at?: string | null;
}

interface FakeGitHub extends GitHubClient {
  readonly openPrs: MutablePr[];
  readonly mergedByCommit: Map<string, GitHubPullRequest[]>;
  readonly labelsAdded: Array<{ number: number; label: string }>;
}

function createFakeGitHub(): FakeGitHub {
  let seq = 100;
  const openPrs: MutablePr[] = [];
  const mergedByCommit = new Map<string, GitHubPullRequest[]>();
  const labelsAdded: Array<{ number: number; label: string }> = [];

  return {
    owner: "example",
    repo: "demo",
    openPrs,
    mergedByCommit,
    labelsAdded,
    async findOpenPr({ headBranch, baseBranch }) {
      return openPrs.find((pr) => pr.head.ref === headBranch && pr.base.ref === baseBranch) ?? null;
    },
    async createPr({ title, body, headBranch, baseBranch }) {
      seq += 1;
      const pr: MutablePr = {
        number: seq,
        title,
        body,
        html_url: `https://github.com/example/demo/pull/${seq}`,
        head: { ref: headBranch },
        base: { ref: baseBranch },
        labels: [],
      };
      openPrs.push(pr);
      return pr;
    },
    async updatePr({ number, title, body }) {
      const pr = openPrs.find((item) => item.number === number);
      assert.ok(pr, `PR #${number} must exist`);
      pr.title = title;
      pr.body = body;
      return pr;
    },
    async ensureLabel() {
      return;
    },
    async addLabel(number, label) {
      const pr = openPrs.find((item) => item.number === number);
      if (pr) pr.labels.push({ name: label });
      labelsAdded.push({ number, label });
    },
    async removeLabel(number, label) {
      const pr = openPrs.find((item) => item.number === number);
      if (pr) pr.labels = pr.labels.filter((item) => item.name !== label);
    },
    async findMergedPrsForCommit(sha) {
      return mergedByCommit.get(sha) ?? [];
    },
  };
}

test("rollingBranchName and marker round-trip cleanly", () => {
  assert.equal(rollingBranchName({ baseBranch: "main" }), "cutver/release-main");
  assert.equal(rollingBranchName({ baseBranch: "main", channel: "beta" }), "cutver/release-main-beta");

  const marker = buildMarker({ tag: "v2.2.0", branch: "cutver/release-main" });
  assert.deepEqual(parseMarker(marker), { tag: "v2.2.0", branch: "cutver/release-main" });

  const body = renderPrBody({
    plan: {
      tag: "v2.2.0",
      current_version: "2.1.0",
      next_version: "2.2.0",
      level: "minor",
      branch: "main",
      manifests: [{ path: "Cargo.toml", from: "2.1.0", to: "2.2.0" }],
      notes: "### Features\n- Add MCP server",
      needs: [],
      blockers: [],
    },
    branch: "cutver/release-main",
    notesPath: ".github/releases/v2.2.0.md",
  });
  assert.deepEqual(parseMarker(body), { tag: "v2.2.0", branch: "cutver/release-main" });
  assert.match(body, /Cargo\.toml/);
  assert.match(body, /\.github\/releases\/v2\.2\.0\.md/);
});

test("full Release PR lifecycle: noop -> Phase A open -> human note edit preserved -> Phase B publish", async () => {
  const fixture = createFixtureRepo();
  try {
    const cutver = createCutverDriver({ binary: resolveCutverBinary(), root: fixture.work });
    const github = createFakeGitHub();

    const noop = await runPhaseA({
      root: fixture.work,
      baseBranch: "main",
      cutver,
      github,
    });
    assert.equal(noop.phase, "noop");
    assert.equal(github.openPrs.length, 0);

    fs.writeFileSync(path.join(fixture.work, "fix.txt"), "patched\n");
    runGit(fixture.work, ["add", "fix.txt"]);
    runGit(fixture.work, ["commit", "-q", "-m", "fix(core): handle edge case"]);
    runGit(fixture.work, ["push", "-q", "origin", "main"]);
    const mainAfterFix = runGit(fixture.work, ["rev-parse", "HEAD"]).stdout;

    const first = await runPhaseA({
      root: fixture.work,
      baseBranch: "main",
      cutver,
      github,
    });
    assert.equal(first.phase, "prepare");
    assert.equal(first.tag, "v1.2.4");
    assert.equal(first.prBranch, "cutver/release-main");
    assert.equal(first.prNumber, "101");
    assert.equal(runGit(fixture.work, ["rev-parse", "HEAD"]).stdout, mainAfterFix, "local main stays clean");
    assert.equal(
      runGit(fixture.remote, ["rev-parse", "refs/heads/main"]).stdout,
      mainAfterFix,
      "origin/main untouched",
    );
    assert.ok(runGit(fixture.remote, ["rev-parse", "refs/heads/cutver/release-main"]).stdout, "rolling branch pushed");

    const humanNotes = "## Handcrafted Release Notes\n\nReviewed and edited by maintainer.\n";
    runGit(fixture.work, ["fetch", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["checkout", "-B", "cutver/release-main", "FETCH_HEAD"]);
    fs.writeFileSync(path.join(fixture.work, ".github", "releases", "v1.2.4.md"), humanNotes);
    runGit(fixture.work, ["add", ".github/releases/v1.2.4.md"]);
    runGit(fixture.work, ["commit", "-q", "-m", "docs(release): refine notes"]);
    runGit(fixture.work, ["push", "-q", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["checkout", "main"]);

    fs.writeFileSync(path.join(fixture.work, "feat.txt"), "new feature\n");
    runGit(fixture.work, ["add", "feat.txt"]);
    runGit(fixture.work, [
      "commit",
      "-q",
      "-m",
      "feat(api): add status",
      "-m",
      "NO-BREAKING-CHANGE: additive endpoint",
    ]);
    runGit(fixture.work, ["push", "-q", "origin", "main"]);

    const second = await runPhaseA({
      root: fixture.work,
      baseBranch: "main",
      cutver,
      github,
    });
    assert.equal(second.phase, "prepare");
    assert.equal(second.tag, "v1.3.0");
    assert.equal(second.prNumber, "101", "D3: single rolling PR stays #101 across version escalation");
    assert.equal(github.openPrs.length, 1);

    const carriedNotes = runGit(fixture.remote, [
      "show",
      "refs/heads/cutver/release-main:.github/releases/v1.3.0.md",
    ]).stdout;
    assert.equal(carriedNotes.trim(), humanNotes.trim(), "D2: human notes preserved across escalation");

    runGit(fixture.work, ["fetch", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["merge", "--ff-only", "FETCH_HEAD"]);
    runGit(fixture.work, ["push", "-q", "origin", "main"]);
    const mergedSha = runGit(fixture.work, ["rev-parse", "HEAD"]).stdout;
    const mergedPr = github.openPrs[0];
    assert.ok(mergedPr, "expected open PR #101");
    github.mergedByCommit.set(mergedSha, [{ ...mergedPr, merged_at: "2026-12-17T00:00:00Z" }]);

    const detected = await findMergedReleasePr({
      github,
      commitSha: mergedSha,
      baseBranch: "main",
      branchPrefix: "cutver/release",
      channel: "",
      label: "cutver:release",
    });
    assert.ok(detected, "Phase B must recognize merged Release PR");

    runGit(fixture.work, ["config", "--unset", "user.name"], { allowFailure: true });
    runGit(fixture.work, ["config", "--unset", "user.email"], { allowFailure: true });

    const published = await runPhaseB({
      root: fixture.work,
      commitSha: mergedSha,
      mergedPr: detected.pr,
      marker: detected.marker,
      gitUserName: "cutver-release[bot]",
      gitUserEmail: "cutver-release[bot]@users.noreply.github.com",
      cutver,
    });
    assert.equal(runGit(fixture.work, ["config", "--local", "user.name"]).stdout, "cutver-release[bot]");
    assert.equal(
      runGit(fixture.work, ["config", "--local", "user.email"]).stdout,
      "cutver-release[bot]@users.noreply.github.com",
    );
    assert.equal(published.phase, "publish");
    assert.equal(published.released, true);
    assert.equal(published.tag, "v1.3.0");
    assert.equal(runGit(fixture.work, ["tag", "--list", "v1.3.0"]).stdout, "v1.3.0");
    assert.equal(runGit(fixture.remote, ["tag", "--list", "v1.3.0"]).stdout, "v1.3.0");

    const rendered = cutver.changelogLatest();
    assert.ok(rendered.includes("add status"), `expected rendered changelog entry, got: ${rendered}`);
    const resumed = await runPhaseB({
      root: fixture.work,
      commitSha: mergedSha,
      mergedPr: detected.pr,
      marker: detected.marker,
      cutver,
    });
    assert.equal(resumed.phase, "publish");
    assert.equal(resumed.tag, "v1.3.0");
  } finally {
    fixture.cleanup();
  }
});

test("Phase A uses plan.notes_path directly and carries forward prior notes from the same directory", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-custom-notes-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });
  try {
    runGit(remote, ["init", "--bare", "-q"]);
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "test@example.com"]);
    runGit(work, ["config", "user.name", "Test User"]);
    runGit(work, ["checkout", "-B", "main"]);
    fs.writeFileSync(
      path.join(work, "cutver.toml"),
      '[git]\ntag_prefix = "v"\n[release_notes]\ndir = "ignored-notes"\n',
      "utf8",
    );
    fs.writeFileSync(path.join(work, "app.txt"), "v1\n", "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "feat: initial"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "main"]);
    const baseCommit = runGit(work, ["rev-parse", "HEAD"]).stdout;

    const github = createFakeGitHub();
    let currentPlan = {
      schemaVersion: 1,
      level: "minor",
      current_version: "2.2.0",
      next_version: "2.3.0",
      tag: "v2.3.0",
      releasable: true,
      tag_prefix: "v",
      notes_path: "custom-notes/v2.3.0.md",
      branch: "main",
      commit: baseCommit,
      notes: "## [2.3.0]\n\n### Features\n- Initial custom notes\n",
      manifests: [{ path: "package.json", from: "2.2.0", to: "2.3.0" }],
    };

    const cutver: CutverDriver = {
      plan() {
        return currentPlan;
      },
      bumpLocalDeferred() {
        return {
          schemaVersion: 1,
          released: true,
          version: currentPlan.next_version,
          tag: currentPlan.tag,
          commit: runGit(work, ["rev-parse", "HEAD"]).stdout,
        };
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

    const first = await runPhaseA({ root: work, baseBranch: "main", cutver, github });
    assert.equal(first.phase, "prepare");
    assert.equal(first.tag, "v2.3.0");
    assert.match(github.openPrs[0]?.body ?? "", /custom-notes\/v2\.3\.0\.md/);
    assert.ok(
      !(github.openPrs[0]?.body ?? "").includes("ignored-notes/v2.3.0.md"),
      "must ignore cutver.toml when plan.notes_path is present",
    );

    const seededV230 = runGit(remote, [
      "show",
      "refs/heads/cutver/release-main:custom-notes/v2.3.0.md",
    ]).stdout;
    assert.ok(seededV230.includes("Initial custom notes"));
    assert.notEqual(
      runGit(remote, ["show", "refs/heads/cutver/release-main:ignored-notes/v2.3.0.md"], {
        allowFailure: true,
      }).status,
      0,
    );

    const humanNotes = "## Refined v2.3.0 Notes\n\nEdited on rolling branch.\n";
    runGit(work, ["fetch", "origin", "cutver/release-main"]);
    runGit(work, ["checkout", "-B", "cutver/release-main", "FETCH_HEAD"]);
    fs.writeFileSync(path.join(work, "custom-notes", "v2.3.0.md"), humanNotes, "utf8");
    runGit(work, ["add", "custom-notes/v2.3.0.md"]);
    runGit(work, ["commit", "-q", "-m", "docs(release): refine custom notes"]);
    runGit(work, ["push", "-q", "origin", "cutver/release-main"]);
    runGit(work, ["checkout", "main"]);

    currentPlan = {
      ...currentPlan,
      next_version: "2.4.0",
      tag: "v2.4.0",
      notes_path: "custom-notes/v2.4.0.md",
      notes: "## [2.4.0]\n\n### Features\n- Escalated feature\n",
    };

    const second = await runPhaseA({ root: work, baseBranch: "main", cutver, github });
    assert.equal(second.phase, "prepare");
    assert.equal(second.tag, "v2.4.0");
    assert.match(github.openPrs[0]?.body ?? "", /custom-notes\/v2\.4\.0\.md/);

    const carriedNotes = runGit(remote, [
      "show",
      "refs/heads/cutver/release-main:custom-notes/v2.4.0.md",
    ]).stdout;
    assert.equal(carriedNotes.trim(), humanNotes.trim());
    assert.notEqual(
      runGit(remote, ["show", "refs/heads/cutver/release-main:ignored-notes/v2.4.0.md"], {
        allowFailure: true,
      }).status,
      0,
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
