// Published release-notes synchronization via `cutver release notes-sync` (ADR-0014).

import path from "node:path";

import { readReleaseNotesDir } from "#cutver-config";
import { runGit } from "#cutver";
import type { ActionLogger, ActionOutcome, CutverDriver } from "#types";

const SILENT_LOGGER: ActionLogger = { info() {}, notice() {}, warning() {} };

export interface ModifiedReleaseNoteTarget {
  readonly tag: string;
  readonly notesRelPath: string;
}

export interface NotesSyncOptions {
  readonly root: string;
  readonly tag?: string | undefined;
  readonly notesFile?: string | undefined;
  readonly plugin?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly cutver: CutverDriver;
  readonly log?: ActionLogger;
}

export function detectModifiedReleaseNoteTags(root: string): readonly ModifiedReleaseNoteTarget[] {
  const notesDir = (readReleaseNotesDir(root) ?? ".github/releases").replace(/\/+$/, "");
  const prefix = `${notesDir}/`;
  const diff = runGit(root, ["diff-tree", "--no-commit-id", "--name-only", "--diff-filter=AM", "-r", "HEAD"], {
    allowFailure: true,
  });
  if (diff.status !== 0 || !diff.stdout) return [];

  const seen = new Set<string>();
  const targets: ModifiedReleaseNoteTarget[] = [];
  for (const rawLine of diff.stdout.split(/\r?\n/)) {
    const relPath = rawLine.trim().replace(/\\/g, "/");
    if (!relPath.startsWith(prefix) || !relPath.endsWith(".md")) continue;
    const fileName = relPath.slice(prefix.length);
    if (!fileName || fileName.includes("/")) continue;
    const tag = path.posix.basename(fileName, ".md");
    if (!tag || seen.has(tag)) continue;

    const tagExists =
      runGit(root, ["rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`], { allowFailure: true }).status === 0;
    if (!tagExists) continue;

    seen.add(tag);
    targets.push({ tag, notesRelPath: relPath });
  }
  return targets.sort((a, b) => a.tag.localeCompare(b.tag));
}

export async function runNotesSync({
  root,
  tag = "",
  notesFile = "",
  plugin = "",
  dryRun = false,
  cutver,
  log = SILENT_LOGGER,
}: NotesSyncOptions): Promise<ActionOutcome> {
  if (typeof cutver.notesSync !== "function") {
    throw new Error("Cutver driver does not support notes-sync; upgrade cutver to >= v2.4.0.");
  }

  if (tag) {
    const result = cutver.notesSync({
      tag,
      notesFile: notesFile || null,
      plugin,
      dryRun,
    });
    const status = result.dry_run ? "Dry run" : result.changed ? "Updated" : "Unchanged";
    const urlSuffix = result.release_url ? ` (${result.release_url})` : "";
    log.info(`${status} release notes for ${result.tag} via ${result.plugin}${urlSuffix}.`);
    return {
      phase: "notes-sync",
      released: false,
      version: result.version,
      tag: result.tag,
      commit: result.commit,
      prNumber: "",
      prUrl: "",
      prBranch: "",
    };
  }

  const targets = detectModifiedReleaseNoteTags(root);
  if (targets.length === 0) {
    log.notice("No modified release notes for existing tags in HEAD; skipping notes-sync.");
    return {
      phase: "noop",
      released: false,
      version: "",
      tag: "",
      commit: runGit(root, ["rev-parse", "HEAD"], { allowFailure: true }).stdout,
      prNumber: "",
      prUrl: "",
      prBranch: "",
    };
  }
  if (targets.length > 1 && notesFile) {
    throw new Error(
      `Cannot combine explicit 'notes-file' with multiple auto-detected tags (${targets.map((t) => t.tag).join(", ")}); specify 'tag'.`,
    );
  }

  const tags: string[] = [];
  const versions: string[] = [];
  let lastCommit = "";
  for (const target of targets) {
    const result = cutver.notesSync({
      tag: target.tag,
      notesFile: notesFile || target.notesRelPath,
      plugin,
      dryRun,
    });
    const status = result.dry_run ? "Dry run" : result.changed ? "Updated" : "Unchanged";
    const urlSuffix = result.release_url ? ` (${result.release_url})` : "";
    log.info(`${status} release notes for ${result.tag} via ${result.plugin}${urlSuffix}.`);
    tags.push(result.tag);
    versions.push(result.version);
    lastCommit = result.commit;
  }

  return {
    phase: "notes-sync",
    released: false,
    version: versions.join(","),
    tag: tags.join(","),
    commit: lastCommit,
    prNumber: "",
    prUrl: "",
    prBranch: "",
  };
}
