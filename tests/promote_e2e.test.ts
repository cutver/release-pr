// Real-git E2E test for Cutver 2.3.0 channel promotion and PR label transition.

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
import type { GitHubClient, GitHubPullRequest } from "#types";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveCutverBinary(): string {
  if (process.env.CUTVER_BIN && fs.existsSync(process.env.CUTVER_BIN)) {
    return process.env.CUTVER_BIN;
  }
  const probe = spawnSync("cutver", ["--version"], { encoding: "utf8" });
  if (!probe.error && probe.status === 0) return "cutver";
  const exe = process.platform === "win32" ? "cutver.exe" : "cutver";
  const sibling = path.resolve(TESTS_DIR, "..", "..", "cutver", "target", "debug", exe);
  return fs.existsSync(sibling) ? sibling : "cutver";
}

function makeFakeGitHub(): {
  readonly client: GitHubClient;
  readonly added: string[];
  readonly removed: string[];
  readonly openPrs: GitHubPullRequest[];
  readonly mergedByCommit: Map<string, GitHubPullRequest[]>;
} {
  let seq = 300;
  const openPrs: GitHubPullRequest[] = [];
  const mergedByCommit = new Map<string, GitHubPullRequest[]>();
  const added: string[] = [];
  const removed: string[] = [];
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
      return { number, title, body };
    },
    async ensureLabel() {
      return;
    },
    async addLabel(_number, label) {
      added.push(label);
    },
    async removeLabel(_number, label) {
      removed.push(label);
    },
    async findMergedPrsForCommit(sha) {
      return mergedByCommit.get(sha) ?? [];
    },
  };
  return { client, added, removed, openPrs, mergedByCommit };
}

test("real cutver 2.3.0 E2E: promote v1.2.4-rc.1 -> stable PR -> merge -> tag & PR label transition", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-promote-e2e-"));
  const work = path.join(base, "work");
  const remote = path.join(base, "origin.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(remote, { recursive: true });
  try {
    runGit(remote, ["init", "--bare", "-q"]);
    fs.writeFileSync(path.join(work, "package.json"), '{\n  "name": "demo",\n  "version": "1.2.4-rc.1"\n}\n');
    fs.writeFileSync(path.join(work, "CHANGELOG.md"), "# Changelog\n\n## [1.2.4-rc.1] - 2026-12-27\n\n- RC cut\n");
    fs.writeFileSync(
      path.join(work, "cutver.toml"),
      '[version]\ncurrent_source = "package.json"\n[[manifest]]\npath = "package.json"\nkind = "json"\nfield = "version"\n[changelog]\npath = "CHANGELOG.md"\n[git]\ntag_prefix = "v"\nrequire_clean_tree = true\nrequire_branch = "main"\n[publish]\npush = true\n',
    );
    runGit(work, ["init", "-q"]);
    runGit(work, ["config", "user.email", "test@example.com"]);
    runGit(work, ["config", "user.name", "Test User"]);
    runGit(work, ["checkout", "-B", "main"]);
    runGit(work, ["add", "."]);
    runGit(work, ["commit", "-q", "-m", "chore(release): v1.2.4-rc.1"]);
    runGit(work, ["tag", "-a", "v1.2.4-rc.1", "-m", "Release 1.2.4-rc.1"]);
    runGit(work, ["remote", "add", "origin", remote]);
    runGit(work, ["push", "-q", "-u", "origin", "main", "--tags"]);

    const cutver = createCutverDriver({ binary: resolveCutverBinary(), root: work });
    const gh = makeFakeGitHub();

    const prepared = await runPhaseA({
      root: work,
      baseBranch: "main",
      channel: "stable",
      promote: true,
      cutver,
      github: gh.client,
    });
    assert.equal(prepared.phase, "prepare");
    assert.equal(prepared.tag, "v1.2.4");
    assert.equal(prepared.prBranch, "cutver/release-main");
    assert.deepEqual(gh.added, ["cutver:release"]);

    runGit(work, ["fetch", "origin", "cutver/release-main"]);
    runGit(work, ["merge", "--ff-only", "FETCH_HEAD"]);
    runGit(work, ["push", "-q", "origin", "main"]);
    const mergedSha = runGit(work, ["rev-parse", "HEAD"]).stdout;
    const pr = gh.openPrs[0];
    assert.ok(pr);
    gh.mergedByCommit.set(mergedSha, [{ ...pr, merged_at: "2026-12-27T00:00:00Z" }]);

    const detected = await findMergedReleasePr({
      github: gh.client,
      commitSha: mergedSha,
      baseBranch: "main",
      publishAnyChannel: true,
    });
    assert.ok(detected);
    const published = await runPhaseB({
      root: work,
      commitSha: mergedSha,
      mergedPr: detected.pr,
      marker: detected.marker,
      cutver,
      github: gh.client,
    });
    assert.equal(published.phase, "publish");
    assert.equal(published.tag, "v1.2.4");
    assert.equal(published.version, "1.2.4");
    assert.equal(runGit(remote, ["tag", "--list", "v1.2.4"]).stdout, "v1.2.4");
    assert.deepEqual(gh.removed, ["cutver:release"]);
    assert.deepEqual(gh.added, ["cutver:release", "cutver:released"]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
