// Unit tests for custom PR body templates, auto-discovery, strict missing-path errors, and marker enforcement.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { renderPrBody } from "#pr-body";
import { DEFAULT_CUSTOM_TEMPLATE_PATH } from "#pr-template";
import type { ReleasePlan } from "#types";

const SAMPLE_PLAN: ReleasePlan = {
  schemaVersion: 1,
  read_only: true,
  level: "minor",
  current_version: "1.0.0",
  next_version: "1.1.0",
  tag: "v1.1.0",
  floating_tag: "v1",
  commit: "deadbeef1234",
  branch: "main",
  manifests: [{ path: "package.json", from: "1.0.0", to: "1.1.0" }],
  changelog: { path: "CHANGELOG.md", prepends: "1.1.0" },
  notes: "## [1.1.0]\n\n### Features\n- Added custom template support\n\n## [Unreleased]\n",
  preflight: [{ name: "check", command: "pnpm run check", skipped: false }],
  phases: [{ name: "publish", mutates: true, steps: ["tag v1.1.0 (annotated)"] }],
  artifacts: [{ glob: "dist/index.js", at_least: 1, matched: 1 }],
  gates: [{ name: "ci", conclusion: "success", commit: "deadbeef1234", verified_at: "2026-12-27", run: null }],
  needs: [{ phase: "publish", kind: "env", name: "TOKEN", status: "applied" }],
  blockers: [],
};

function withTempDir(run: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cutver-pr-template-"));
  try {
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("explicit pr-body-template renders verified fields and enforces line-1 marker when omitted", () => {
  withTempDir((root) => {
    const customRel = ".github/custom-release-pr.md";
    fs.mkdirSync(path.join(root, ".github"), { recursive: true });
    fs.writeFileSync(
      path.join(root, customRel),
      [
        "# Custom {{ tag }}",
        "",
        "From {{ current_version }} to {{ next_version }} ({{ level }}) on {{ branch }} via {{ prBranch }}",
        "Commit: {{ commit }}",
        "{{#if floating_tag}}Float: {{ floating_tag }}{{/if}}",
        "{{#if blockerMessage}}Blocked: {{ blockerMessage }}{{/if}}",
        "{{#if notesPath}}Notes file: {{ notesPath }}{{/if}}",
        "",
        "{{ release_notes_section }}",
      ].join("\n"),
      "utf8",
    );

    const rendered = renderPrBody({
      plan: SAMPLE_PLAN,
      branch: "cutver/release-main",
      notesPath: ".github/releases/v1.1.0.md",
      root,
      templatePath: customRel,
    });

    assert.equal(rendered.split("\n")[0], "<!-- cutver-release-pr:v1 tag=v1.1.0 branch=cutver/release-main -->");
    assert.match(rendered, /# Custom v1\.1\.0/);
    assert.match(rendered, /From 1\.0\.0 to 1\.1\.0 \(minor\) on main via cutver\/release-main/);
    assert.match(rendered, /Commit: deadbeef1234/);
    assert.match(rendered, /Float: v1/);
    assert.ok(!rendered.includes("Blocked:"), "empty conditional block must be omitted");
    assert.match(rendered, /Notes file: \.github\/releases\/v1\.1\.0\.md/);
    assert.ok(!rendered.includes("[Unreleased]"));
  });
});

test("auto-discovers .github/templates/cutver/RELEASE_PR.md and avoids duplicating existing marker", () => {
  withTempDir((root) => {
    const absPath = path.join(root, DEFAULT_CUSTOM_TEMPLATE_PATH);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(
      absPath,
      [
        "<!-- cutver-release-pr:v1 tag={{ tag }} branch={{ prBranch }} -->",
        "## Team Release {{ tag }}",
        "",
        "{{ files_updated_section }}",
      ].join("\n"),
      "utf8",
    );

    const rendered = renderPrBody({
      plan: SAMPLE_PLAN,
      branch: "cutver/release-main",
      root,
    });

    const markers = rendered.match(/cutver-release-pr:v1/g) ?? [];
    assert.equal(markers.length, 1, "marker must not be duplicated");
    assert.equal(rendered.split("\n")[0], "<!-- cutver-release-pr:v1 tag=v1.1.0 branch=cutver/release-main -->");
    assert.match(rendered, /## Team Release v1\.1\.0/);
    assert.match(rendered, /`package\.json`/);
  });
});

test("explicit missing pr-body-template throws loudly instead of falling back", () => {
  withTempDir((root) => {
    assert.throws(
      () =>
        renderPrBody({
          plan: SAMPLE_PLAN,
          branch: "cutver/release-main",
          root,
          templatePath: ".github/missing-template.md",
        }),
      /missing-template\.md/,
    );
  });
});
