// Deterministic Release PR marker, title, and body rendering from `cutver release plan --json`.

import { sanitizeNotesForPrPreview } from "#pr-notes";
import { renderCustomTemplate, resolveCustomTemplate } from "#pr-template";
import type { PlanArtifact, PlanGate, PlanNeed, PlanPhase, PlanPreflightStep, ReleasePlan, ReleasePrMarker } from "#types";

const MARKER_PATTERN =
  /<!--\s*cutver-release-pr:v1\s+tag=([^\s]+)\s+branch=([^\s]+)(?:\s+package=([^\s]+))?\s*-->/;
const COLLAPSE_ENTRY_THRESHOLD = 20;
const COLLAPSE_FILES_THRESHOLD = 15;

export function sanitizeBranchSegment(value: string): string {
  return value
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function rollingBranchName(options: {
  readonly prefix?: string;
  readonly baseBranch: string;
  readonly packageName?: string | undefined;
  readonly channel?: string;
}): string {
  const prefix = options.prefix ?? "cutver/release";
  const safeBase = options.baseBranch.replace(/[^a-zA-Z0-9._-]/g, "-");
  const parts = [prefix, safeBase];
  if (options.packageName) {
    const safePackage = sanitizeBranchSegment(options.packageName);
    if (safePackage) parts.push(safePackage);
  }
  if (options.channel) {
    parts.push(options.channel);
  }
  return parts.join("-");
}

export function renderPrTitle(options: { readonly prefix?: string; readonly tag: string }): string {
  const prefix = options.prefix ?? "chore(release):";
  return `${prefix} ${options.tag}`.trim();
}

export function buildMarker({ tag, branch, packageName }: ReleasePrMarker): string {
  const packageAttr = packageName ? ` package=${packageName}` : "";
  return `<!-- cutver-release-pr:v1 tag=${tag} branch=${branch}${packageAttr} -->`;
}

export function parseMarker(body: string | null | undefined): ReleasePrMarker | null {
  if (!body) return null;
  const match = MARKER_PATTERN.exec(body);
  if (!match?.[1] || !match[2]) return null;
  if (match[3]) {
    return { tag: match[1], branch: match[2], packageName: match[3] };
  }
  return { tag: match[1], branch: match[2] };
}

function encodePathSegments(relPath: string): string {
  return relPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function renderWarningSection(blockerMessage: string | null, blockers: readonly string[]): string {
  const items = [
    ...(blockerMessage ? blockerMessage.split(/\r?\n/).filter(Boolean) : []),
    ...blockers.map((blocker) => `- ${blocker}`),
  ];
  if (items.length === 0) return "";
  return [
    "> [!WARNING]",
    "> **Action required before this release can cut:**",
    ">",
    ...items.map((line) => `> ${line}`),
  ].join("\n");
}

function renderSummaryTable(
  plan: ReleasePlan,
  baseBranch: string,
  branch: string,
  packageName: string,
  channel: string,
): string {
  const rows: string[] = [
    `| Version | \`${plan.current_version}\` -> \`${plan.next_version}\` |`,
    `| Tag | \`${plan.tag}\` |`,
  ];
  if (packageName) rows.push(`| Package | \`${packageName}\` |`);
  if (channel) rows.push(`| Channel | \`${channel}\` |`);
  if (plan.floating_tag) rows.push(`| Floating tag | \`${plan.floating_tag}\` |`);
  rows.push(`| Target branch | \`${baseBranch}\` |`);
  rows.push(`| Rolling branch | \`${branch}\` |`);
  if (plan.commit) rows.push(`| Base commit | \`${plan.commit}\` |`);
  return ["| Field | Value |", "| :--- | :--- |", ...rows].join("\n");
}

function renderFilesUpdatedSection(plan: ReleasePlan): string {
  const rows: string[] = [];
  for (const manifest of plan.manifests ?? []) {
    rows.push(`| \`${manifest.path}\` | \`${manifest.from}\` -> \`${manifest.to}\` |`);
  }
  if (plan.changelog) {
    rows.push(`| \`${plan.changelog.path}\` | Prepend \`${plan.changelog.prepends}\` |`);
  }
  if (rows.length === 0) return "";
  const table = ["| File | Change |", "| :--- | :--- |", ...rows].join("\n");
  if (rows.length > COLLAPSE_FILES_THRESHOLD) {
    return ["## Files updated", "", `<details>\n<summary>Files updated (${rows.length} files)</summary>\n\n${table}\n\n</details>`].join("\n");
  }
  return ["## Files updated", "", table].join("\n");
}

function renderPreflightTable(steps: readonly PlanPreflightStep[]): string {
  if (steps.length === 0) return "";
  return [
    "### Preflight",
    "",
    "| Step | Command | Status |",
    "| :--- | :--- | :--- |",
    ...steps.map((step) => `| \`${step.name}\` | \`${step.command}\` | \`${step.skipped ? "skipped" : "enabled"}\` |`),
  ].join("\n");
}

function renderPublishSteps(phases: readonly PlanPhase[]): string {
  const publishPhase = phases.find((phase) => phase.name === "publish");
  const steps = (publishPhase?.steps ?? []).filter((step) => !/^push branch\b/.test(step));
  if (steps.length === 0) return "";
  return ["### Publish steps", "", ...steps.map((step) => `- ${step}`)].join("\n");
}

function renderArtifactsTable(artifacts: readonly PlanArtifact[]): string {
  if (artifacts.length === 0) return "";
  return [
    "### Artifacts",
    "",
    "| Glob | At least | Matched | Description |",
    "| :--- | :--- | :--- | :--- |",
    ...artifacts.map(
      (artifact) =>
        `| \`${artifact.glob}\` | \`${artifact.at_least}\` | \`${artifact.matched}\` | ${artifact.description ?? ""} |`,
    ),
  ].join("\n");
}

function formatGateRun(run: string | null | undefined): string {
  const trimmed = run?.trim() ?? "";
  if (!trimmed) return "`-`";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return `[View run](${parsed.href.replace(/\)/g, "%29")})`;
    }
  } catch (urlErr) {
    void urlErr;
  }
  return `\`${trimmed}\``;
}

function renderGatesTable(gates: readonly PlanGate[]): string {
  if (gates.length === 0) return "";
  return [
    "### Gates",
    "",
    "| Gate | Conclusion | Verified at | Run |",
    "| :--- | :--- | :--- | :--- |",
    ...gates.map(
      (gate) =>
        `| \`${gate.name}\` | \`${gate.conclusion ?? "pending"}\` | \`${gate.verified_at ?? "-"}\` | ${formatGateRun(gate.run)} |`,
    ),
  ].join("\n");
}

function renderNeedsTable(needs: readonly PlanNeed[]): string {
  if (needs.length === 0) return "";
  return [
    "### Preconditions (`[needs]`)",
    "",
    "| Phase | Kind | Name | Status |",
    "| :--- | :--- | :--- | :--- |",
    ...needs.map((need) => `| \`${need.phase}\` | \`${need.kind}\` | \`${need.name}\` | \`${need.status}\` |`),
  ].join("\n");
}

function renderPhaseBSection(plan: ReleasePlan, packageName: string): string {
  const packageFlag = packageName ? `--package ${packageName} ` : "";
  const header = `## On merge (Phase B)\n\nMerging this PR runs \`cutver release publish ${packageFlag}--tag ${plan.tag}\`.`;
  const subsections = [
    renderPreflightTable(plan.preflight ?? []),
    renderPublishSteps(plan.phases ?? []),
    renderArtifactsTable(plan.artifacts ?? []),
    renderGatesTable(plan.gates ?? []),
    renderNeedsTable(plan.needs ?? []),
  ].filter(Boolean);
  return [header, ...subsections].join("\n\n");
}

function formatPreviewSummary(entryCount: number): string {
  if (entryCount === 1) return "Changelog preview (1 entry)";
  if (entryCount > 1) return `Changelog preview (${entryCount} entries)`;
  return "Changelog preview";
}

function renderReleaseNotesSection(
  plan: ReleasePlan,
  baseBranch: string,
  branch: string,
  notesPath: string | null,
): string {
  const preview = sanitizeNotesForPrPreview(plan.notes);
  if (!notesPath && !preview.text) return "";

  const parts = ["## Release notes"];
  if (notesPath) {
    const editUrl = `../edit/${encodePathSegments(branch)}/${encodePathSegments(notesPath)}`;
    parts.push(
      `Edit [\`${notesPath}\`](${editUrl}) on \`${branch}\` before merging. Subsequent pushes to \`${baseBranch}\` preserve your edits.`,
    );
  }
  if (preview.text) {
    const openAttr = preview.entryCount > COLLAPSE_ENTRY_THRESHOLD ? "" : " open";
    const summary = formatPreviewSummary(preview.entryCount);
    parts.push(`<details${openAttr}>\n<summary>${summary}</summary>\n\n${preview.text}\n\n</details>`);
  }
  return parts.join("\n\n");
}

function renderRecoveryFooter(tag: string, baseBranch: string, branch: string, packageName: string): string {
  const packageFlag = packageName ? `--package ${packageName} ` : "";
  return [
    "<details>",
    "<summary>How this PR works and recovery</summary>",
    "",
    `This rolling PR tracks branch \`${branch}\`. New pushes to \`${baseBranch}\` update this same PR across version escalations while preserving edits to the release notes file.`,
    "",
    "If publishing fails after the tag is created, recover with:",
    "",
    "```bash",
    `cutver release publish --resume ${packageFlag}--tag ${tag} --commit <merge_sha>`,
    "```",
    "",
    "</details>",
  ].join("\n");
}

interface TemplateContext {
  readonly plan: ReleasePlan;
  readonly baseBranch: string;
  readonly branch: string;
  readonly packageName: string;
  readonly channel: string;
  readonly notesPath: string | null;
  readonly blockerMessage: string | null;
  readonly warningSection: string;
  readonly summaryTable: string;
  readonly filesUpdatedSection: string;
  readonly phaseBSection: string;
  readonly releaseNotesSection: string;
  readonly recoveryFooter: string;
}

function buildTemplateVariables(ctx: TemplateContext): Record<string, string> {
  const { plan } = ctx;
  const preview = sanitizeNotesForPrPreview(plan.notes);
  return {
    current_version: plan.current_version,
    next_version: plan.next_version,
    level: plan.level,
    tag: plan.tag,
    package: ctx.packageName,
    channel: ctx.channel,
    floating_tag: plan.floating_tag ?? "",
    branch: ctx.baseBranch,
    commit: plan.commit ?? "",
    manifests: (plan.manifests ?? []).map((m) => `- \`${m.path}\`: \`${m.from}\` -> \`${m.to}\``).join("\n"),
    changelog: plan.changelog ? `${plan.changelog.path} (${plan.changelog.prepends})` : "",
    notes: preview.text,
    preflight: (plan.preflight ?? []).map((s) => `- \`${s.name}\`: \`${s.command}\``).join("\n"),
    phases: (plan.phases ?? []).map((p) => `- \`${p.name}\`: ${p.steps.join(", ")}`).join("\n"),
    artifacts: (plan.artifacts ?? []).map((a) => `- \`${a.glob}\` (${a.matched}/${a.at_least})`).join("\n"),
    gates: (plan.gates ?? []).map((g) => `- \`${g.name}\`: \`${g.conclusion ?? "pending"}\``).join("\n"),
    needs: (plan.needs ?? []).map((n) => `- \`${n.phase}\` \`${n.kind}\` \`${n.name}\`: \`${n.status}\``).join("\n"),
    blockers: (plan.blockers ?? []).map((b) => `- ${b}`).join("\n"),
    prBranch: ctx.branch,
    notesPath: ctx.notesPath ?? "",
    blockerMessage: ctx.blockerMessage ?? "",
    warning_section: ctx.warningSection,
    summary_table: ctx.summaryTable,
    files_updated_section: ctx.filesUpdatedSection,
    phase_b_section: ctx.phaseBSection,
    release_notes_section: ctx.releaseNotesSection,
    recovery_footer: ctx.recoveryFooter,
  };
}

export interface RenderPrBodyOptions {
  readonly plan: ReleasePlan;
  readonly branch: string;
  readonly packageName?: string | undefined;
  readonly channel?: string;
  readonly notesPath?: string | null;
  readonly blockerMessage?: string | null;
  readonly root?: string | null;
  readonly templatePath?: string;
}

export function renderPrBody({
  plan,
  branch,
  packageName = "",
  channel = "",
  notesPath = null,
  blockerMessage = null,
  root = null,
  templatePath = "",
}: RenderPrBodyOptions): string {
  const baseBranch = plan.branch ?? "main";
  const marker = buildMarker({ tag: plan.tag, branch, ...(packageName ? { packageName } : {}) });
  const warningSection = renderWarningSection(blockerMessage, plan.blockers ?? []);
  const summaryTable = renderSummaryTable(plan, baseBranch, branch, packageName, channel);
  const filesUpdatedSection = renderFilesUpdatedSection(plan);
  const phaseBSection = renderPhaseBSection(plan, packageName);
  const releaseNotesSection = renderReleaseNotesSection(plan, baseBranch, branch, notesPath);
  const recoveryFooter = renderRecoveryFooter(plan.tag, baseBranch, branch, packageName);

  const customTemplate = resolveCustomTemplate(root, templatePath);
  if (customTemplate !== null) {
    const variables = buildTemplateVariables({
      plan,
      baseBranch,
      branch,
      packageName,
      channel,
      notesPath,
      blockerMessage,
      warningSection,
      summaryTable,
      filesUpdatedSection,
      phaseBSection,
      releaseNotesSection,
      recoveryFooter,
    });
    return renderCustomTemplate(customTemplate, variables, marker, (firstLine) => {
      const parsed = parseMarker(firstLine);
      return parsed?.tag === plan.tag && parsed.branch === branch && (parsed.packageName ?? "") === packageName;
    });
  }

  const sections = [
    `${marker}\n## Release \`${plan.tag}\``,
    `Merge this PR to publish \`${plan.tag}\` (\`${plan.current_version}\` -> \`${plan.next_version}\`, \`${plan.level}\`) from \`${baseBranch}\`.`,
    warningSection,
    summaryTable,
    filesUpdatedSection,
    phaseBSection,
    releaseNotesSection,
    recoveryFooter,
  ].filter(Boolean);

  return `${sections.join("\n\n")}\n`;
}
