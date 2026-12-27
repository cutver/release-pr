// Deterministic Release PR marker, title, and body rendering from `cutver release plan --json`.

import type { ReleasePlan, ReleasePrMarker } from "#types";

const MARKER_PATTERN = /<!--\s*cutver-release-pr:v1\s+tag=([^\s]+)\s+branch=([^\s]+)\s*-->/;

export function rollingBranchName(options: {
  readonly prefix?: string;
  readonly baseBranch: string;
  readonly channel?: string;
}): string {
  const prefix = options.prefix ?? "cutver/release";
  const safeBase = options.baseBranch.replace(/[^a-zA-Z0-9._-]/g, "-");
  if (options.channel) {
    return `${prefix}-${safeBase}-${options.channel}`;
  }
  return `${prefix}-${safeBase}`;
}

export function renderPrTitle(options: { readonly prefix?: string; readonly tag: string }): string {
  const prefix = options.prefix ?? "chore(release):";
  return `${prefix} ${options.tag}`.trim();
}

export function buildMarker({ tag, branch }: ReleasePrMarker): string {
  return `<!-- cutver-release-pr:v1 tag=${tag} branch=${branch} -->`;
}

export function parseMarker(body: string | null | undefined): ReleasePrMarker | null {
  if (!body) return null;
  const match = MARKER_PATTERN.exec(body);
  if (!match?.[1] || !match[2]) return null;
  return { tag: match[1], branch: match[2] };
}

export interface RenderPrBodyOptions {
  readonly plan: ReleasePlan;
  readonly branch: string;
  readonly notesPath?: string | null;
  readonly blockerMessage?: string | null;
}

export function renderPrBody({
  plan,
  branch,
  notesPath = null,
  blockerMessage = null,
}: RenderPrBodyOptions): string {
  const lines = [
    buildMarker({ tag: plan.tag, branch }),
    `## Release \`${plan.tag}\``,
    "",
    `Prepared automatically by \`cutver/release-pr\` from \`${plan.current_version}\` to \`${plan.next_version}\` (\`${plan.level}\`). Merging this PR triggers Phase B (\`cutver release publish --tag ${plan.tag}\`).`,
    "",
  ];

  if (blockerMessage) {
    lines.push(
      "> [!WARNING]",
      "> **Action required before this release can cut:**",
      ">",
      ...blockerMessage.split("\n").map((line) => `> ${line}`),
      "",
    );
  }

  if (Array.isArray(plan.manifests) && plan.manifests.length > 0) {
    lines.push(
      "### Manifest updates",
      "",
      "| Manifest | From | To |",
      "| :--- | :--- | :--- |",
      ...plan.manifests.map((m) => `| \`${m.path}\` | \`${m.from}\` | \`${m.to}\` |`),
      "",
    );
  }

  if (plan.notes && plan.notes.trim()) {
    lines.push("### Changelog preview", "", plan.notes.trim(), "");
  }

  if (notesPath) {
    lines.push(
      "### Release notes",
      "",
      `Draft notes live in \`${notesPath}\`. Edit that file directly on branch \`${branch}\` before merging — subsequent pushes to \`${plan.branch ?? "main"}\` preserve your edits.`,
      "",
    );
  }

  if (Array.isArray(plan.needs) && plan.needs.length > 0) {
    lines.push(
      "### Declared preconditions (`[needs]`)",
      "",
      "| Phase | Kind | Name | Status |",
      "| :--- | :--- | :--- | :--- |",
      ...plan.needs.map((n) => `| \`${n.phase}\` | \`${n.kind}\` | \`${n.name}\` | \`${n.status}\` |`),
      "",
    );
  }

  if (Array.isArray(plan.blockers) && plan.blockers.length > 0) {
    lines.push("### Plan blockers", "", ...plan.blockers.map((b) => `- ${b}`), "");
  }

  return `${lines.join("\n").trim()}\n`;
}
