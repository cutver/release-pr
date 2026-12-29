// Regression tests for Issue #1 (Phase B channel isolation & tag_prefix) and Issue #3 (actionable 403).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runGit } from "#cutver";
import { createGitHubClient } from "#github";
import { findMergedReleasePr, runPhaseB } from "#phase-b";
import { buildMarker } from "#pr-body";
import type { CutverDriver, GitHubClient, GitHubPullRequest, PublishResult } from "#types";

const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const PR_CREATION_FORBIDDEN_MESSAGE =
  '{"message":"GitHub Actions is not permitted to create or approve pull requests."}';
const EXPECTED_SETTINGS_PATH =
  "Settings -> Actions -> General -> Workflow permissions -> Allow GitHub Actions to create and approve pull requests";

function makeStubGitHub(mergedPrs: readonly GitHubPullRequest[]): GitHubClient {
  return {
    owner: "cutver",
    repo: "demo",
    async findOpenPr() {
      return null;
    },
    async createPr() {
      throw new Error("unused");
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
      return mergedPrs;
    },
  };
}

function makeStubCutver(publishResult: PublishResult): CutverDriver {
  return {
    plan() {
      throw new Error("unused");
    },
    bumpLocalDeferred() {
      throw new Error("unused");
    },
    promoteLocalDeferred() {
      throw new Error("unused");
    },
    publish() {
      return publishResult;
    },
    changelogLatest() {
      return "";
    },
  };
}

function makeTempGitRepo(cutverToml: string | null): { readonly root: string; cleanup(): void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-phase-b-"));
  runGit(root, ["init", "-q"]);
  if (cutverToml !== null) {
    fs.writeFileSync(path.join(root, "cutver.toml"), cutverToml, "utf8");
  }
  return {
    root,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("findMergedReleasePr isolates rolling tracks when markers belong to another channel", async () => {
  const rcPr: GitHubPullRequest = {
    number: 12,
    title: "chore(release): v1.3.0-rc.1",
    body: buildMarker({ tag: "v1.3.0-rc.1", branch: "cutver/release-main-rc" }),
    head: { ref: "cutver/release-main-rc" },
    base: { ref: "main" },
    labels: [{ name: "cutver:release" }],
    merged_at: "2026-12-27T00:00:00Z",
  };
  const stablePr: GitHubPullRequest = {
    number: 11,
    title: "chore(release): v1.3.0",
    body: buildMarker({ tag: "v1.3.0", branch: "cutver/release-main" }),
    head: { ref: "cutver/release-main" },
    base: { ref: "main" },
    labels: [{ name: "cutver:release" }],
    merged_at: "2026-12-27T00:00:00Z",
  };
  const github = makeStubGitHub([rcPr, stablePr]);

  const stableMatch = await findMergedReleasePr({
    github,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    channel: "",
  });
  assert.equal(stableMatch?.pr.number, 11);

  const rcMatch = await findMergedReleasePr({
    github,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    channel: "rc",
  });
  assert.equal(rcMatch?.pr.number, 12);

  const betaMatch = await findMergedReleasePr({
    github,
    commitSha: COMMIT_SHA,
    baseBranch: "main",
    channel: "beta",
  });
  assert.equal(betaMatch, null);
});

test("findMergedReleasePr falls back to branch + label only when no marker is present", async () => {
  const mismatchedMarkerWithMatchingHead: GitHubPullRequest = {
    number: 20,
    body: buildMarker({ tag: "v1.0.0-rc.1", branch: "cutver/release-main-rc" }),
    head: { ref: "cutver/release-main" },
    base: { ref: "main" },
    labels: [{ name: "cutver:release" }],
    merged_at: "2026-12-27T00:00:00Z",
  };
  const unmarkedMatchingPr: GitHubPullRequest = {
    number: 21,
    body: "Manual Release PR description",
    head: { ref: "cutver/release-main" },
    base: { ref: "main" },
    labels: [{ name: "cutver:release" }],
    merged_at: "2026-12-27T00:00:00Z",
  };
  const wrongBasePr: GitHubPullRequest = {
    number: 22,
    body: buildMarker({ tag: "v1.0.0", branch: "cutver/release-main" }),
    head: { ref: "cutver/release-main" },
    base: { ref: "develop" },
    labels: [{ name: "cutver:release" }],
    merged_at: "2026-12-27T00:00:00Z",
  };

  const github = makeStubGitHub([wrongBasePr, mismatchedMarkerWithMatchingHead, unmarkedMatchingPr]);
  const match = await findMergedReleasePr({ github, commitSha: COMMIT_SHA, baseBranch: "main" });
  assert.equal(match?.pr.number, 21);
  assert.equal(match?.marker, null);
});

test("runPhaseB strips configured tag_prefix, supports empty prefix, and prefers result.version", async () => {
  const customRepo = makeTempGitRepo('[git]\ntag_prefix = "pkg-v"\n');
  const emptyPrefixRepo = makeTempGitRepo('[git]\ntag_prefix = ""\n');
  const defaultRepo = makeTempGitRepo(null);
  let capturedCustomTag = "";
  try {
    const customOutcome = await runPhaseB({
      root: customRepo.root,
      commitSha: COMMIT_SHA,
      mergedPr: { number: 30, title: "chore(release): pkg-v1.0.0", head: { ref: "cutver/release-main" } },
      marker: null,
      dryRun: true,
      cutver: {
        ...makeStubCutver({ tag: "pkg-v1.0.0", commit: COMMIT_SHA, dry_run: true }),
        publish({ tag }) {
          capturedCustomTag = tag;
          return { tag, commit: COMMIT_SHA, dry_run: true };
        },
      },
    });
    assert.equal(capturedCustomTag, "pkg-v1.0.0");
    assert.equal(customOutcome.version, "1.0.0");
    assert.equal(customOutcome.tag, "pkg-v1.0.0");
    assert.equal(customOutcome.released, false);

    const emptyPrefixOutcome = await runPhaseB({
      root: emptyPrefixRepo.root,
      commitSha: COMMIT_SHA,
      mergedPr: { number: 31, title: "chore(release): 1.0.0" },
      marker: { tag: "1.0.0", branch: "cutver/release-main" },
      dryRun: true,
      cutver: makeStubCutver({ tag: "1.0.0", commit: COMMIT_SHA, dry_run: true }),
    });
    assert.equal(emptyPrefixOutcome.version, "1.0.0");

    const defaultOutcome = await runPhaseB({
      root: defaultRepo.root,
      commitSha: COMMIT_SHA,
      mergedPr: { number: 32, title: "chore(release): v2.3.4" },
      marker: { tag: "v2.3.4", branch: "cutver/release-main" },
      dryRun: true,
      cutver: makeStubCutver({ tag: "v2.3.4", commit: COMMIT_SHA, dry_run: true }),
    });
    assert.equal(defaultOutcome.version, "2.3.4");

    const explicitVersionOutcome = await runPhaseB({
      root: customRepo.root,
      commitSha: COMMIT_SHA,
      mergedPr: { number: 33, title: "chore(release): pkg-v1.0.0" },
      marker: { tag: "pkg-v1.0.0", branch: "cutver/release-main" },
      dryRun: true,
      cutver: makeStubCutver({ tag: "pkg-v1.0.0", version: "1.0.0-custom", commit: COMMIT_SHA }),
    });
    assert.equal(explicitVersionOutcome.version, "1.0.0-custom");
  } finally {
    customRepo.cleanup();
    emptyPrefixRepo.cleanup();
    defaultRepo.cleanup();
  }
});

test("createPr enriches GitHub Actions PR-creation 403 error with remediation guidance", async () => {
  const client = createGitHubClient({
    token: "ghs_test",
    repository: "cutver/demo",
    fetchFn: async () => new Response(PR_CREATION_FORBIDDEN_MESSAGE, { status: 403 }),
  });

  await assert.rejects(
    () =>
      client.createPr({
        title: "chore(release): v1.0.0",
        body: "body",
        headBranch: "cutver/release-main",
        baseBranch: "main",
      }),
    (err: Error) => {
      assert.match(err.message, /403/);
      assert.match(err.message, /GitHub Actions is not permitted to create or approve pull requests/);
      assert.ok(err.message.includes(EXPECTED_SETTINGS_PATH), `missing settings path in: ${err.message}`);
      assert.match(err.message, /GitHub App installation token/);
      assert.match(err.message, /token/);
      return true;
    },
  );
});

test("unrelated 403 errors on createPr and other endpoints pass through unchanged", async () => {
  const unrelatedBody = '{"message":"Resource not accessible by integration"}';
  const client = createGitHubClient({
    token: "ghs_test",
    repository: "cutver/demo",
    fetchFn: async () => new Response(unrelatedBody, { status: 403 }),
  });

  await assert.rejects(
    () =>
      client.createPr({
        title: "t",
        body: "b",
        headBranch: "cutver/release-main",
        baseBranch: "main",
      }),
    (err: Error) => {
      assert.equal(err.message, `GitHub API POST /repos/cutver/demo/pulls failed (403): ${unrelatedBody}`);
      return true;
    },
  );

  const patchClient = createGitHubClient({
    token: "ghs_test",
    repository: "cutver/demo",
    fetchFn: async () => new Response(PR_CREATION_FORBIDDEN_MESSAGE, { status: 403 }),
  });

  await assert.rejects(
    () => patchClient.updatePr({ number: 7, title: "t", body: "b" }),
    (err: Error) => {
      assert.equal(
        err.message,
        `GitHub API PATCH /repos/cutver/demo/pulls/7 failed (403): ${PR_CREATION_FORBIDDEN_MESSAGE}`,
      );
      return true;
    },
  );
});

test("createGitHubClient validates inputs and handles REST lifecycle endpoints", async () => {
  assert.throws(() => createGitHubClient({ token: "t", repository: "invalid" }), /Invalid GITHUB_REPOSITORY/);
  assert.throws(() => createGitHubClient({ token: "", repository: "cutver/demo" }), /Missing GitHub token/);

  const calls: string[] = [];
  const client = createGitHubClient({
    token: "ghs_ok",
    repository: "cutver/demo",
    apiUrl: "https://api.example.test/",
    fetchFn: async (url, init) => {
      const target = String(url);
      calls.push(`${init?.method ?? "GET"} ${target}`);
      if (target.includes("state=open")) {
        return new Response(JSON.stringify([{ number: 5 }]), { status: 200 });
      }
      if (target.includes("/issues/5/labels")) {
        return new Response(null, { status: 204 });
      }
      if (target.endsWith("/labels") && init?.method === "POST") {
        return new Response("", { status: 422 });
      }
      if (target.includes("/commits/abc/pulls")) {
        return new Response(
          JSON.stringify([
            { number: 1, merged_at: null },
            { number: 2, merged_at: "2026-12-27T00:00:00Z" },
          ]),
          { status: 200 },
        );
      }
      if (target.includes("/commits/missing/pulls")) {
        return new Response("", { status: 404 });
      }
      return new Response(JSON.stringify({ number: 5 }), { status: 200 });
    },
  });

  assert.equal((await client.findOpenPr({ headBranch: "cutver/release-main", baseBranch: "main" }))?.number, 5);
  assert.equal((await client.createPr({ title: "t", body: "b", headBranch: "h", baseBranch: "main" })).number, 5);
  assert.equal((await client.updatePr({ number: 5, title: "t", body: "b" })).number, 5);
  await client.addLabel(5, "cutver:release");
  const merged = await client.findMergedPrsForCommit("abc");
  assert.deepEqual(
    merged.map((pr) => pr.number),
    [2],
  );
  assert.deepEqual(await client.findMergedPrsForCommit("missing"), []);
  assert.ok(calls.length >= 6);
});

test("runPhaseB emits a warning when changelogLatest fails during publish notes resolution", async () => {
  const repo = makeTempGitRepo('[git]\ntag_prefix = "v"\n');
  const warnings: string[] = [];
  let capturedNotesFile: string | null | undefined;
  try {
    await runPhaseB({
      root: repo.root,
      commitSha: COMMIT_SHA,
      mergedPr: { number: 40, title: "chore(release): v1.2.3", head: { ref: "cutver/release-main" } },
      marker: { tag: "v1.2.3", branch: "cutver/release-main" },
      dryRun: true,
      cutver: {
        ...makeStubCutver({ tag: "v1.2.3", commit: COMMIT_SHA, dry_run: true }),
        publish({ tag, notesFile }) {
          capturedNotesFile = notesFile;
          return { tag, commit: COMMIT_SHA, dry_run: true };
        },
        changelogLatest() {
          throw new Error("changelog CLI failed");
        },
      },
      log: {
        info() {},
        notice() {},
        warning(message) {
          warnings.push(message);
        },
      },
    });
    assert.equal(capturedNotesFile, null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /changelog CLI failed/);
    assert.match(warnings[0] ?? "", /without a generated notes file/i);
  } finally {
    repo.cleanup();
  }
});
