// Zero-dependency GitHub Actions runtime I/O (inputs, outputs, annotations).

import crypto from "node:crypto";
import fs from "node:fs";

import type { EnvMap } from "#types";

export function getInput(name: string, fallback = "", env: EnvMap = process.env): string {
  const key = `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
  const raw = env[key];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  return raw.trim();
}

export function getBoolInput(name: string, fallback = false, env: EnvMap = process.env): boolean {
  const raw = getInput(name, "", env);
  if (!raw) return fallback;
  const normalized = raw.toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`Input '${name}' must be 'true' or 'false', got '${raw}'`);
}

export function getCsvInput(name: string, env: EnvMap = process.env): string[] {
  const raw = getInput(name, "", env);
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function setOutput(name: string, value: unknown, env: EnvMap = process.env): void {
  const outputPath = env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const text = value === undefined || value === null ? "" : String(value);
  const delimiter = `ghadelimiter_${crypto.randomBytes(8).toString("hex")}`;
  const payload = `${name}<<${delimiter}\n${text}\n${delimiter}\n`;
  fs.appendFileSync(outputPath, payload, "utf8");
}

export function appendStepSummary(markdown: string, env: EnvMap = process.env): void {
  const summaryPath = env.GITHUB_STEP_SUMMARY;
  if (!summaryPath || !markdown) return;
  const content = markdown.endsWith("\n") ? markdown : `${markdown}\n`;
  fs.appendFileSync(summaryPath, content, "utf8");
}

export function info(message: string): void {
  process.stdout.write(`${message}\n`);
}

export function notice(message: string): void {
  process.stdout.write(`::notice::${escapeAnnotation(message)}\n`);
}

export function warning(message: string): void {
  process.stdout.write(`::warning::${escapeAnnotation(message)}\n`);
}

export function error(message: string): void {
  process.stderr.write(`::error::${escapeAnnotation(message)}\n`);
}

function escapeAnnotation(value: string): string {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
