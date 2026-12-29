// Minimal read-only scanner for `[release_notes]` and `[git]` keys in `cutver.toml`.
// Retained as the legacy fallback for `cutver` 2.2/2.3 when `plan.notes_path` or
// `plan.tag_prefix` are absent from `release plan --json`, and for Phase B (which does
// not invoke `plan`). Remove once the minimum supported `cutver` version moves past
// this transition.

import fs from "node:fs";
import path from "node:path";

const DEFAULT_RELEASE_NOTES_DIR = ".github/releases";
const DEFAULT_TAG_PREFIX = "v";

interface TomlLookupResult {
  readonly hasSection: boolean;
  readonly value: string | null;
}

function stripInlineComment(line: string): string {
  let activeQuote: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (ch === undefined) continue;
    const isQuote = ch === '"' || ch === "'";
    if (isQuote && line[index - 1] !== "\\") {
      activeQuote = activeQuote === ch ? null : activeQuote ?? ch;
      continue;
    }
    if (ch === "#" && activeQuote === null) {
      return line.slice(0, index).trim();
    }
  }
  return line.trim();
}

function unquoteTomlString(raw: string): string | null {
  const doubleQuoted = /^"([^"]*)"$/.exec(raw);
  if (doubleQuoted?.[1] !== undefined) return doubleQuoted[1];
  const singleQuoted = /^'([^']*)'$/.exec(raw);
  if (singleQuoted?.[1] !== undefined) return singleQuoted[1];
  return null;
}

function readTomlSectionValue(root: string, section: string, key: string): TomlLookupResult {
  const configPath = path.join(root, "cutver.toml");
  if (!fs.existsSync(configPath)) {
    return { hasSection: false, value: null };
  }
  const keyPattern = new RegExp(`^${key}\\s*=\\s*(.+)$`);
  const lines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
  let isInSection = false;
  let hasSection = false;

  for (const rawLine of lines) {
    const line = stripInlineComment(rawLine);
    if (!line) continue;
    if (line.startsWith("[")) {
      if (isInSection) break;
      isInSection = line === `[${section}]`;
      hasSection = hasSection || isInSection;
      continue;
    }
    if (!isInSection) continue;
    const match = keyPattern.exec(line);
    if (!match?.[1]) continue;
    return { hasSection: true, value: unquoteTomlString(match[1].trim()) };
  }
  return { hasSection, value: null };
}

export function readReleaseNotesDir(root: string): string | null {
  const lookup = readTomlSectionValue(root, "release_notes", "dir");
  if (!lookup.hasSection) return null;
  if (lookup.value === null || lookup.value.length === 0) {
    return DEFAULT_RELEASE_NOTES_DIR;
  }
  return lookup.value.replace(/\/+$/, "");
}

export function readTagPrefix(root: string): string {
  const lookup = readTomlSectionValue(root, "git", "tag_prefix");
  if (lookup.value === null) return DEFAULT_TAG_PREFIX;
  return lookup.value;
}
