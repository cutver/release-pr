// Zero-dependency loader and renderer for custom Release PR body templates.

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_CUSTOM_TEMPLATE_PATH = ".github/templates/cutver/RELEASE_PR.md";

const CONDITIONAL_BLOCK_PATTERN = /\{\{#if\s+([a-zA-Z0-9_.-]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g;
const TOKEN_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function resolveCustomTemplate(root: string | null | undefined, explicitPath = ""): string | null {
  if (explicitPath) {
    const resolved = root ? path.resolve(root, explicitPath) : path.resolve(explicitPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Custom PR body template '${explicitPath}' was not found at '${resolved}'`);
    }
    return fs.readFileSync(resolved, "utf8");
  }
  if (!root) return null;
  const discovered = path.join(root, DEFAULT_CUSTOM_TEMPLATE_PATH);
  if (!fs.existsSync(discovered)) return null;
  return fs.readFileSync(discovered, "utf8");
}

function interpolateTemplate(template: string, variables: Readonly<Record<string, string>>): string {
  const withConditionals = template.replace(CONDITIONAL_BLOCK_PATTERN, (_match, key: string, content: string) => {
    const value = variables[key];
    return value && value.trim().length > 0 ? content : "";
  });
  return withConditionals.replace(TOKEN_PATTERN, (_match, key: string) => variables[key] ?? "").trim();
}

export function renderCustomTemplate(
  template: string,
  variables: Readonly<Record<string, string>>,
  markerLine: string,
  hasMatchingLeadingMarker: (firstLine: string) => boolean,
): string {
  const rendered = interpolateTemplate(template, variables);
  const firstLine = rendered.split(/\r?\n/, 1)[0] ?? "";
  if (hasMatchingLeadingMarker(firstLine)) {
    return `${rendered}\n`;
  }
  if (!rendered) return `${markerLine}\n`;
  return `${markerLine}\n${rendered}\n`;
}
