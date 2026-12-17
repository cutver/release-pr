// Unit and real-git E2E tests for `cutver/release-pr` (Phase A + Phase B + note preservation).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createCutverDriver, runGit } from "../src/cutver.mjs";
import { runPhaseA } from "../src/phase-a.mjs";
import { findMergedReleasePr, runPhaseB } from "../src/phase-b.mjs";
import { buildMarker, parseMarker, renderPrBody, rollingBranchName } from "../src/pr-body.mjs";

function resolveCutverBinary() {
  if (process.env.CUTVER_BIN && fs.existsSync(process.env.CUTVER_BIN)) {
    return process.env.CUTVER_BIN;
  }
  const exe = process.platform === "win32" ? "cutver.exe" : "cutver";
  const sibling = path.resolve(import.meta.dirname, "..", "..", "cutver", "target", "debug", exe);
  if (fs.existsSync(sibling)) return sibling;
  return "cutver";
}

function createFixtureRepo() {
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

function createFakeGitHub() {
  let seq = 100;
  const openPrs = [];
  const mergedByCommit = new Map();
  const labelsAdded = [];

  return {
    openPrs,
    mergedByCommit,
    labelsAdded,
    async findOpenPr({ headBranch, baseBranch }) {
      return openPrs.find((pr) => pr.head.ref === headBranch && pr.base.ref === baseBranch) ?? null;
    },
    async createPr({ title, body, headBranch, baseBranch }) {
      seq += 1;
      const pr = {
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
      const pr = openPrs.find((p) => p.number === number);
      assert.ok(pr, `PR #${number} must exist`);
      pr.title = title;
      pr.body = body;
      return pr;
    },
    async addLabel(number, label) {
      const pr = openPrs.find((p) => p.number === number);
      if (pr) pr.labels.push({ name: label });
      labelsAdded.push({ number, label });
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

    // 1. No releasable commits -> Phase A is a clean no-op (S3).
    const noop = await runPhaseA({
      root: fixture.work,
      baseBranch: "main",
      cutver,
      github,
    });
    assert.equal(noop.phase, "noop");
    assert.equal(github.openPrs.length, 0);

    // 2. Push a fix commit -> Phase A seeds v1.2.4 notes, runs local deferred bump, pushes rolling
    //    branch `cutver/release-main`, leaves `main` untouched, and opens PR #101.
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

    // 3. Human edits `.github/releases/v1.2.4.md` directly on the Release PR branch.
    const humanNotes = "## Handcrafted Release Notes\n\nReviewed and edited by maintainer.\n";
    runGit(fixture.work, ["fetch", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["checkout", "-B", "cutver/release-main", "FETCH_HEAD"]);
    fs.writeFileSync(path.join(fixture.work, ".github", "releases", "v1.2.4.md"), humanNotes);
    runGit(fixture.work, ["add", ".github/releases/v1.2.4.md"]);
    runGit(fixture.work, ["commit", "-q", "-m", "docs(release): refine notes"]);
    runGit(fixture.work, ["push", "-q", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["checkout", "main"]);

    // 4. A new `feat:` commit lands on `main` -> escalates from v1.2.4 to v1.3.0!
    //    Phase A updates the SAME PR #101 in place on `cutver/release-main` AND preserves human edits!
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

    // 5. Simulate merging PR #101 into `main` -> Phase B detects merged PR and runs real `cutver release publish`.
    runGit(fixture.work, ["fetch", "origin", "cutver/release-main"]);
    runGit(fixture.work, ["merge", "--ff-only", "FETCH_HEAD"]);
    runGit(fixture.work, ["push", "-q", "origin", "main"]);
    const mergedSha = runGit(fixture.work, ["rev-parse", "HEAD"]).stdout;
    github.mergedByCommit.set(mergedSha, [{ ...github.openPrs[0], merged_at: "2026-12-17T00:00:00Z" }]);

    const detected = await findMergedReleasePr({
      github,
      commitSha: mergedSha,
      baseBranch: "main",
      branchPrefix: "cutver/release",
      channel: "",
      label: "cutver:release",
    });
    assert.ok(detected, "Phase B must recognize merged Release PR");

    // Unset local git identity to simulate a fresh GitHub Actions runner entering Phase B directly.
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

    // 6. Verify changelogLatest() renders plain markdown notes (repos without [release_notes])
    //    and re-running Phase B on an already-tagged commit resumes cleanly via `--resume`.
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
