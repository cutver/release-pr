// Unit tests for default Release PR body layout, notes sanitization, and empty-section omission.

import assert from "node:assert/strict";
import test from "node:test";

import { renderPrBody } from "#pr-body";
import { countChangelogEntries, demoteHeadingsForPreview, stripTrailingUnreleased } from "#pr-notes";
import type { ReleasePlan } from "#types";

function makeFullPlan(overrides: Partial<ReleasePlan> = {}): ReleasePlan {
  return {
    schemaVersion: 1,
    read_only: true,
    level: "minor",
    current_version: "1.2.0",
    next_version: "1.3.0",
    tag: "v1.3.0",
    floating_tag: "v1",
    commit: "abc1234def5678",
    branch: "main",
    manifests: [{ path: "package.json", from: "1.2.0", to: "1.3.0" }],
    changelog: { path: "CHANGELOG.md", prepends: "1.3.0" },
    notes: "## [1.3.0] - 2026-12-27\n\n### Features\n\n- Add custom templates\n\n## [Unreleased]\n",
    preflight: [{ name: "check", command: "pnpm run check", skipped: false }],
    phases: [
      { name: "validate", mutates: false, steps: ["working tree is clean"] },
      {
        name: "publish",
        mutates: true,
        steps: ["tag v1.3.0 (annotated)", "push branch 'main'", "push tag 'v1.3.0'", "move floating major tag 'v1'"],
      },
    ],
    artifacts: [{ glob: "dist/index.js", at_least: 1, description: "bundled entrypoint", matched: 1 }],
    gates: [{ name: "smoke", conclusion: "success", commit: "abc1234", verified_at: "2026-12-27", run: "42" }],
    needs: [{ phase: "publish", kind: "env", name: "NPM_TOKEN", status: "applied" }],
    blockers: ["Working tree is dirty"],
    ...overrides,
  };
}

test("default Release PR body keeps required section ordering and anti-slop prose", () => {
  const body = renderPrBody({
    plan: makeFullPlan(),
    branch: "cutver/release-main",
    notesPath: ".github/releases/v1.3.0.md",
    blockerMessage: "Missing compatibility declaration",
  });

  const lines = body.split("\n");
  assert.equal(lines[0], "<!-- cutver-release-pr:v1 tag=v1.3.0 branch=cutver/release-main -->");
  assert.ok(!body.includes("—"), "default copy must not contain em dashes");

  const leadIndex = body.indexOf("## Release `v1.3.0`");
  const actionLineIndex = body.indexOf("Merge this PR to publish `v1.3.0` (`1.2.0` -> `1.3.0`, `minor`) from `main`.");
  const warningIndex = body.indexOf("> [!WARNING]");
  const summaryIndex = body.indexOf("| Floating tag | `v1` |");
  const filesIndex = body.indexOf("## Files updated");
  const phaseBIndex = body.indexOf("## On merge (Phase B)");
  const notesIndex = body.indexOf("## Release notes");
  const footerIndex = body.indexOf("<summary>How this PR works and recovery</summary>");

  assert.ok(leadIndex > 0, "missing lead heading");
  assert.ok(actionLineIndex > leadIndex, "missing action lead sentence");
  assert.ok(warningIndex > actionLineIndex, "warning must sit below lead");
  assert.ok(summaryIndex > warningIndex, "warning must sit above summary table");
  assert.ok(filesIndex > summaryIndex, "summary must sit before Files updated");
  assert.ok(phaseBIndex > filesIndex, "Files updated must sit before On merge (Phase B)");
  assert.ok(notesIndex > phaseBIndex, "On merge must sit before Release notes");
  assert.ok(footerIndex > notesIndex, "recovery footer must sit at the end");

  assert.match(body, /Missing compatibility declaration/);
  assert.match(body, /Working tree is dirty/);
  assert.match(body, /`package\.json`.*`1\.2\.0` -> `1\.3\.0`/);
  assert.match(body, /`CHANGELOG\.md`.*`1\.3\.0`/);
  assert.match(body, /cutver release publish --tag v1\.3\.0/);
  assert.match(body, /pnpm run check/);
  assert.match(body, /dist\/index\.js/);
  assert.match(body, /smoke/);
  assert.match(body, /NPM_TOKEN/);
  assert.ok(!body.includes("push branch 'main'"), "Phase B publish steps must omit direct-bump push branch noise");
  assert.match(body, /\.\.\/edit\/cutver\/release-main\/\.github\/releases\/v1\.3\.0\.md/);
  assert.match(body, /<details open>/);
  assert.match(body, /1 entry/);
  assert.match(body, /cutver release publish --resume --tag v1\.3\.0 --commit <merge_sha>/);
  assert.ok(!body.includes("##### "), "PR body must not emit H5 headings");
  assert.ok(!body.includes("[Unreleased]"), "trailing ## [Unreleased] must be stripped");
});

test("default Release PR body omits all empty optional sections", () => {
  const minimalPlan: ReleasePlan = {
    level: "patch",
    current_version: "0.1.0",
    next_version: "0.1.1",
    tag: "v0.1.1",
    branch: "main",
    manifests: [{ path: "package.json", from: "0.1.0", to: "0.1.1" }],
    notes: "### Fixes\n- Resolve null check",
    floating_tag: null,
    changelog: null,
    preflight: [],
    phases: [],
    artifacts: [],
    gates: [],
    needs: [],
    blockers: [],
  };

  const body = renderPrBody({ plan: minimalPlan, branch: "cutver/release-main" });
  assert.ok(!body.includes("> [!WARNING]"), "omit warning when there are no blockers");
  assert.ok(!body.includes("Floating tag"), "omit floating tag row when unset");
  assert.ok(!body.includes("Base commit"), "omit base commit row when unset");
  assert.ok(!body.includes("### Preflight"), "omit empty preflight table");
  assert.ok(!body.includes("### Publish steps"), "omit empty publish steps");
  assert.ok(!body.includes("### Artifacts"), "omit empty artifacts table");
  assert.ok(!body.includes("### Gates"), "omit empty gates table");
  assert.ok(!body.includes("### Preconditions"), "omit empty needs table");
  assert.ok(!body.includes("../edit/"), "omit edit link when notesPath is null");
  assert.match(body, /## On merge \(Phase B\)/);
  assert.match(body, /## Release notes/);
});

test("notes sanitization strips trailing Unreleased, demotes headings, and collapses > 20 entries", () => {
  const raw = [
    "## [0.2.0] - 2026-12-27",
    "",
    "### Features",
    "",
    "```markdown",
    "## Keep heading inside code fence",
    "```",
    "",
    ...Array.from({ length: 21 }, (_, idx) => `- Item ${idx + 1}`),
    "",
    "### Contributors",
    "- @alice",
    "",
    "## [Unreleased]",
    "",
  ].join("\n");

  const stripped = stripTrailingUnreleased(raw);
  assert.ok(!stripped.includes("## [Unreleased]"));
  assert.ok(stripped.endsWith("- @alice"));

  const demoted = demoteHeadingsForPreview(stripped);
  assert.match(demoted, /^### \[0\.2\.0\] - 2026-12-27/m);
  assert.match(demoted, /^#### Features/m);
  assert.match(demoted, /^## Keep heading inside code fence$/m);
  assert.equal(countChangelogEntries(stripped), 22);

  const body = renderPrBody({
    plan: makeFullPlan({ notes: raw }),
    branch: "cutver/release-main",
  });
  const notesSection = body.slice(body.indexOf("## Release notes"), body.indexOf("<summary>How this PR works"));
  assert.match(notesSection, /<details>\n<summary>Changelog preview \(22 entries\)<\/summary>/);
  assert.ok(!notesSection.includes("<details open>"), "must collapse changelog above 20 entries");
  assert.ok(!notesSection.includes("##### "), "no H5 inside Release notes");
  assert.ok(!/^## /m.test(notesSection.replace("## Release notes", "").replace("## Keep heading inside code fence", "")), "no nested H2 inside Release notes");
});

test("gates table renders HTTP(S) run URLs as clickable links and keeps other values inline", () => {
  const body = renderPrBody({
    plan: makeFullPlan({
      gates: [
        {
          name: "verify",
          conclusion: "success",
          commit: "b9360f3",
          verified_at: "2026-12-27",
          run: "https://github.com/Row0902/engram-openbot-app/actions/runs/52086808426",
        },
        {
          name: "internal",
          conclusion: "success",
          commit: "b9360f3",
          verified_at: "2026-12-27",
          run: "http://ci.internal/runs/9",
        },
        {
          name: "parens",
          conclusion: "success",
          commit: "b9360f3",
          verified_at: "2026-12-27",
          run: "https://example.com/runs/1(a)",
        },
        {
          name: "numeric",
          conclusion: "success",
          commit: "b9360f3",
          verified_at: "2026-12-27",
          run: "42",
        },
        {
          name: "empty",
          conclusion: null,
          commit: null,
          verified_at: null,
          run: null,
        },
        {
          name: "unsafe",
          conclusion: "success",
          commit: "b9360f3",
          verified_at: "2026-12-27",
          run: "javascript:alert(1)",
        },
      ],
    }),
    branch: "cutver/release-main",
  });

  assert.match(
    body,
    /\| `verify` \| `success` \| `2026-12-27` \| \[View run\]\(https:\/\/github\.com\/Row0902\/engram-openbot-app\/actions\/runs\/52086808426\) \|/,
  );
  assert.ok(!body.includes("`https://github.com/Row0902/engram-openbot-app/actions/runs/52086808426`"));
  assert.match(body, /\| `internal` \| `success` \| `2026-12-27` \| \[View run\]\(http:\/\/ci\.internal\/runs\/9\) \|/);
  assert.match(body, /\| `parens` \| `success` \| `2026-12-27` \| \[View run\]\(https:\/\/example\.com\/runs\/1\(a%29\) \|/);
  assert.match(body, /\| `numeric` \| `success` \| `2026-12-27` \| `42` \|/);
  assert.match(body, /\| `empty` \| `pending` \| `-` \| `-` \|/);
  assert.match(body, /\| `unsafe` \| `success` \| `2026-12-27` \| `javascript:alert\(1\)` \|/);
});
