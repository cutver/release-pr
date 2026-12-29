// TDD tests for Cutver 2.3.0 promote mode, custom channels, PR label lifecycle, publishAnyChannel, and workspace collapse.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runAction, validateChannel } from "#action";
import { createCutverDriver, runGit } from "#cutver";
import { createGitHubClient } from "#github";
import { runPhaseA } from "#phase-a";
import { findMergedReleasePr, runPhaseB } from "#phase-b";
import { buildMarker, renderPrBody } from "#pr-body";
import type { CutverDriver, GitHubClient, GitHubPullRequest, ReleasePlan } from "#types";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";

function makePlan(overrides: Partial<ReleasePlan> = {}): ReleasePlan {
  return {
    schemaVersion: 1,
    read_only: true,
    level: "minor",
    current_version: "1.2.0-rc.1",
    next_version: "1.2.0",
    tag: "v1.2.0",
    floating_tag: "v1",
    branch: "main",
    commit: COMMIT_SHA,
    manifests: [{ path: "package.json", from: "1.2.0-rc.1", to: "1.2.0" }],
    notes: "### Features\n- Promote rc to stable",
    ...overrides,
  };
}

function makeLabelTrackingGitHub(initialPrs: readonly GitHubPullRequest[] = []): {
  readonly client: GitHubClient;
  readonly added: Array<{ number: number; label: string; color?: string }>;
  readonly removed: Array<{ number: number; label: string }>;
  readonly openPrs: GitHubPullRequest[];
  readonly mergedByCommit: Map<string, GitHubPullRequest[]>;
} {
  let seq = 200;
  const openPrs: GitHubPullRequest[] = [...initialPrs];
  const mergedByCommit = new Map<string, GitHubPullRequest[]>();
  const added: Array<{ number: number; label: string; color?: string }> = [];
  const removed: Array<{ number: number; label: string }> = [];

  const client: GitHubClient = {
    owner: "cutver",
    repo: "demo",
    async findOpenPr({ headBranch, baseBranch }) {
      return openPrs.find((pr) => pr.head?.ref === headBranch && pr.base?.ref === baseBranch) ?? null;
    },
    async createPr({ title, body, headBranch, baseBranch }) {
      seq += 1;
      const pr: GitHubPullRequest = {
        number: seq,
        title,
        body,
        html_url: `https://github.com/cutver/demo/pull/${seq}`,
        head: { ref: headBranch },
        base: { ref: baseBranch },
        labels: [],
      };
      openPrs.push(pr);
      return pr;
    },
    async updatePr({ number, title, body }) {
      return { number, title, body, html_url: `https://github.com/cutver/demo/pull/${number}` };
    },
    async ensureLabel() {
      return;
    },
    async addLabel(number, label, color) {
      added.push(color !== undefined ? { number, label, color } : { number, label });
    },
    async removeLabel(number, label) {
      removed.push({ number, label });
    },
    async findMergedPrsForCommit(sha) {
      return mergedByCommit.get(sha) ?? [];
    },
  };
  return { client, added, removed, openPrs, mergedByCommit };
}

test("validateChannel accepts SemVer prerelease identifiers and rejects invalid names", () => {
  for (const valid of ["", "stable", "alpha", "beta", "rc", "canary", "preview", "dev-1"]) {
    assert.doesNotThrow(() => validateChannel(valid), `expected '${valid}' to be valid`);
  }
  for (const invalid of ["BETA", "my.channel", "123", "-rc", "rc-", "has space"]) {
    assert.throws(() => validateChannel(invalid), /Invalid channel/, `expected '${invalid}' to fail`);
  }
});

test("runPhaseB transitions PR labels only after non-dry-run publish succeeds", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-labels-"));
  try {
    runGit(repo, ["init", "-q"]);
    const pr: GitHubPullRequest = { number: 42, head: { ref: "cutver/release-main" } };
    const marker = { tag: "v1.2.0", branch: "cutver/release-main" };
    const okCutver: CutverDriver = {
      plan: () => makePlan(),
      bumpLocalDeferred: () => ({ released: false }),
      promoteLocalDeferred: () => ({ released: false }),
      publish: ({ tag }) => ({ tag, commit: COMMIT_SHA }),
      changelogLatest: () => "",
    };

    const okGh = makeLabelTrackingGitHub();
    await runPhaseB({ root: repo, commitSha: COMMIT_SHA, mergedPr: pr, marker, cutver: okCutver, github: okGh.client });
    assert.deepEqual(okGh.added, [{ number: 42, label: "cutver:released", color: "196942" }]);
    assert.deepEqual(okGh.removed, [{ number: 42, label: "cutver:release" }]);

    const dryGh = makeLabelTrackingGitHub();
    await runPhaseB({ root: repo, commitSha: COMMIT_SHA, mergedPr: pr, marker, dryRun: true, cutver: okCutver, github: dryGh.client });
    assert.deepEqual(dryGh.added, []);
    assert.deepEqual(dryGh.removed, []);

    const disabledGh = makeLabelTrackingGitHub();
    await runPhaseB({
      root: repo,
      commitSha: COMMIT_SHA,
      mergedPr: pr,
      marker,
      publishedLabel: "",
      cutver: okCutver,
      github: disabledGh.client,
    });
    assert.deepEqual(disabledGh.added, []);
    assert.deepEqual(disabledGh.removed, []);

    const failingGh = makeLabelTrackingGitHub();
    const failCutver: CutverDriver = {
      ...okCutver,
      publish() {
        throw new Error("publish boom");
      },
    };
    await assert.rejects(
      () => runPhaseB({ root: repo, commitSha: COMMIT_SHA, mergedPr: pr, marker, cutver: failCutver, github: failingGh.client }),
      /publish boom/,
    );
    assert.deepEqual(failingGh.added, []);
    assert.deepEqual(failingGh.removed, []);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("github.removeLabel calls DELETE with encoded label name and tolerates 404", async () => {
  const calls: string[] = [];
  const client = createGitHubClient({
    token: "ghs_test",
    repository: "cutver/demo",
    fetchFn: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      return new Response(null, { status: calls.length === 1 ? 204 : 404 });
    },
  });
  await client.removeLabel(15, "cutver:release");
  await client.removeLabel(15, "cutver:release");
  assert.deepEqual(calls, [
    "DELETE https://api.github.com/repos/cutver/demo/issues/15/labels/cutver%3Arelease",
    "DELETE https://api.github.com/repos/cutver/demo/issues/15/labels/cutver%3Arelease",
  ]);
});

test("findMergedReleasePr respects publishAnyChannel while isolating other prefixes and base branches", async () => {
  const betaPr: GitHubPullRequest = {
    number: 51,
    body: buildMarker({ tag: "v2.0.0-beta.1", branch: "cutver/release-main-beta" }),
    head: { ref: "cutver/release-main-beta" },
    base: { ref: "main" },
    merged_at: "2026-12-27T00:00:00Z",
  };
  const foreignPrefixPr: GitHubPullRequest = {
    number: 52,
    body: buildMarker({ tag: "v2.0.0-beta.1", branch: "other/release-main-beta" }),
    head: { ref: "other/release-main-beta" },
    base: { ref: "main" },
    merged_at: "2026-12-27T00:00:00Z",
  };
  const wrongBasePr: GitHubPullRequest = {
    number: 53,
    body: buildMarker({ tag: "v2.0.0-beta.1", branch: "cutver/release-main-beta" }),
    head: { ref: "cutver/release-main-beta" },
    base: { ref: "next" },
    merged_at: "2026-12-27T00:00:00Z",
  };
  const gh = makeLabelTrackingGitHub();
  gh.mergedByCommit.set(COMMIT_SHA, [foreignPrefixPr, wrongBasePr, betaPr]);

  assert.equal(await findMergedReleasePr({ github: gh.client, commitSha: COMMIT_SHA, baseBranch: "main" }), null);
  const anyMatch = await findMergedReleasePr({
    github: gh.client,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    publishAnyChannel: true,
  });
  assert.equal(anyMatch?.pr.number, 51);
});

test("promote mode bypasses zero-commit guard, calls promoteLocalDeferred, and maps stable to base rolling branch", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-promote-unit-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });
  try {
    runGit(remote, ["init", "--bare", "-q"]);
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "t@example.com"]);
    runGit(work, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(work, "cutver.toml"), '[git]\ntag_prefix = "v"\n', "utf8");
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "chore: release v1.2.0-rc.1"]);
    runGit(work, ["tag", "-a", "v1.2.0-rc.1", "-m", "rc.1"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "HEAD:main", "--tags"]);
    const headSha = runGit(work, ["rev-parse", "HEAD"]).stdout;

    const promotedChannels: string[] = [];
    const cutver: CutverDriver = {
      plan: (opts) =>
        makePlan({
          current_version: "1.2.0-rc.1",
          next_version: opts?.channel === "rc" ? "1.2.0-rc.2" : "1.2.0",
          tag: opts?.channel === "rc" ? "v1.2.0-rc.2" : "v1.2.0",
        }),
      bumpLocalDeferred() {
        throw new Error("bumpLocalDeferred must not be called in promote mode");
      },
      promoteLocalDeferred({ channel = "" } = {}) {
        promotedChannels.push(channel);
        return {
          schemaVersion: 1,
          released: true,
          version: channel === "rc" ? "1.2.0-rc.2" : "1.2.0",
          tag: channel === "rc" ? "v1.2.0-rc.2" : "v1.2.0",
          commit: headSha,
        };
      },
      publish: ({ tag }) => ({ tag, commit: headSha }),
      changelogLatest: () => "",
    };

    const gh = makeLabelTrackingGitHub();
    const stablePromotion = await runAction(
      { INPUT_MODE: "promote", "INPUT_WORKING-DIRECTORY": work },
      { cutver, github: gh.client, headSha },
    );
    assert.equal(stablePromotion.phase, "prepare");
    assert.equal(stablePromotion.prBranch, "cutver/release-main");
    assert.equal(stablePromotion.tag, "v1.2.0");
    assert.deepEqual(promotedChannels, ["stable"]);
    assert.match(gh.openPrs[0]?.body ?? "", /\| Channel \| `stable` \|/);

    const rcPromotion = await runPhaseA({
      root: work,
      baseBranch: "main",
      channel: "rc",
      promote: true,
      cutver,
      github: gh.client,
    });
    assert.equal(rcPromotion.prBranch, "cutver/release-main-rc");
    assert.deepEqual(promotedChannels, ["stable", "rc"]);

    await assert.rejects(() => runAction({ INPUT_MODE: "promote", INPUT_CHANNEL: "BAD" }), /Invalid channel 'BAD'/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("createCutverDriver.promoteLocalDeferred passes exact CLI flags", () => {
  let capturedArgs: readonly string[] = [];
  const driver = createCutverDriver({
    binary: "cutver",
    root: "/tmp/demo",
    spawnFn: ((_bin: string, args: readonly string[]) => {
      capturedArgs = args;
      return {
        status: 0,
        stdout: JSON.stringify({ schemaVersion: 1, released: false, version: "1.2.0-beta.1", tag: "v1.2.0-beta.1" }),
        stderr: "",
      };
    }) as unknown as typeof import("node:child_process").spawnSync,
  });
  driver.promoteLocalDeferred({ channel: "beta", skipPreflight: ["lint"], dryRun: true });
  assert.deepEqual(capturedArgs, [
    "--root",
    "/tmp/demo",
    "--no-ci",
    "release",
    "promote",
    "beta",
    "--skip-preflight",
    "lint",
    "--defer-publish",
    "--no-push",
    "--dry-run",
    "--json",
  ]);
});

test("renderPrBody displays Channel row and collapses Files updated above 15 files", () => {
  const manyManifests = Array.from({ length: 16 }, (_, idx) => ({
    path: `packages/pkg-${idx}/package.json`,
    from: "1.0.0",
    to: "1.1.0",
  }));
  const collapsed = renderPrBody({
    plan: makePlan({ manifests: manyManifests, changelog: null }),
    branch: "cutver/release-main-canary",
    channel: "canary",
  });
  assert.match(collapsed, /\| Channel \| `canary` \|/);
  assert.match(collapsed, /<details>\n<summary>Files updated \(16 files\)<\/summary>/);

  const inline = renderPrBody({
    plan: makePlan({ manifests: manyManifests.slice(0, 15), changelog: null }),
    branch: "cutver/release-main",
  });
  assert.ok(!inline.includes("| Channel |"));
  assert.ok(!inline.includes("<summary>Files updated"));
});

test("runAction in promote mode fails fast when cutver.version() is older than 2.3.0", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-version-gate-"));
  try {
    let planCalled = false;
    let promoteCalled = false;
    const cutver: CutverDriver = {
      version() {
        return "cutver 2.2.0";
      },
      plan() {
        planCalled = true;
        return makePlan();
      },
      bumpLocalDeferred() {
        throw new Error("unexpected bumpLocalDeferred");
      },
      promoteLocalDeferred() {
        promoteCalled = true;
        return { schemaVersion: 1, released: false };
      },
      publish() {
        throw new Error("unexpected publish");
      },
      changelogLatest() {
        return "";
      },
    };
    const gh = makeLabelTrackingGitHub();

    await assert.rejects(
      () =>
        runAction(
          { INPUT_MODE: "promote", "INPUT_WORKING-DIRECTORY": tempRoot },
          { cutver, github: gh.client },
        ),
      /mode: promote.*>= 2\.3\.0.*2\.2\.0.*cutver\/setup@v1.*version: "2\.x"/,
    );
    assert.equal(planCalled, false);
    assert.equal(promoteCalled, false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
