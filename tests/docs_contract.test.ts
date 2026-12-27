// Documentation contract tests: enforce the 200-line ceiling, relative link resolution,
// and full action.yml input/output parity in docs/reference.md.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_DOC_LINES = 200;

function collectDocs(): string[] {
  const docs = [path.join(REPO_ROOT, "README.md")];
  const docsDir = path.join(REPO_ROOT, "docs");
  if (fs.existsSync(docsDir)) {
    for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        docs.push(path.join(docsDir, entry.name));
      }
    }
  }
  return docs.sort();
}

function parseActionKeys(section: string): string[] {
  const lines = fs.readFileSync(path.join(REPO_ROOT, "action.yml"), "utf8").split(/\r?\n/);
  const keys: string[] = [];
  let active = false;
  for (const line of lines) {
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(line)) {
      active = line.trim() === `${section}:`;
      continue;
    }
    if (!active) continue;
    const match = /^  ([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (match?.[1]) keys.push(match[1]);
  }
  return keys;
}

test("README and docs pages stay under the 200-line ceiling", () => {
  const docs = collectDocs();
  assert.ok(docs.length >= 5, `expected README + docs facade pages, found ${docs.length}`);
  for (const file of docs) {
    const count = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").trimEnd().split("\n").length;
    assert.ok(
      count <= MAX_DOC_LINES,
      `${path.relative(REPO_ROOT, file)} has ${count} lines (ceiling ${MAX_DOC_LINES})`,
    );
  }
});

test("every relative Markdown link in README and docs resolves to an existing file", () => {
  const broken: string[] = [];
  const linkPattern = /\]\(([^)]+)\)/g;
  for (const file of collectDocs()) {
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(linkPattern)) {
      const target = match[1]?.trim() ?? "";
      if (
        !target ||
        target.startsWith("#") ||
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:")
      ) {
        continue;
      }
      const [relPath = ""] = target.split("#");
      const resolved = path.resolve(path.dirname(file), relPath);
      if (!fs.existsSync(resolved)) {
        broken.push(`${path.relative(REPO_ROOT, file)} -> ${target}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test("every input and output in action.yml is documented in docs/reference.md", () => {
  const reference = fs.readFileSync(path.join(REPO_ROOT, "docs", "reference.md"), "utf8");
  const inputs = parseActionKeys("inputs");
  const outputs = parseActionKeys("outputs");
  assert.ok(inputs.length > 0, "expected inputs in action.yml");
  assert.ok(outputs.length > 0, "expected outputs in action.yml");

  for (const name of inputs) {
    assert.ok(reference.includes(`\`${name}\``), `missing input \`${name}\` in docs/reference.md`);
  }
  for (const name of outputs) {
    assert.ok(reference.includes(`\`${name}\``), `missing output \`${name}\` in docs/reference.md`);
  }
});
