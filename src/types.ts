// Strict domain types for `cutver/release-pr` over Cutver's `schemaVersion: 1` JSON contract.

export type EnvMap = Readonly<Record<string, string | undefined>>;

export type ActionMode = "auto" | "prepare" | "promote" | "publish" | "notes-sync";

export type ActionPhase = "prepare" | "publish" | "notes-sync" | "noop";

export interface PlanManifest {
  readonly path: string;
  readonly from: string;
  readonly to: string;
}

export interface PlanChangelog {
  readonly path: string;
  readonly prepends: string;
}

export interface PlanPreflightStep {
  readonly name: string;
  readonly command: string;
  readonly skipped: boolean;
}

export interface PlanPhase {
  readonly name: string;
  readonly mutates: boolean;
  readonly steps: readonly string[];
}

export interface PlanArtifact {
  readonly glob: string;
  readonly at_least: number;
  readonly description?: string | undefined;
  readonly matched: number;
}

export interface PlanGate {
  readonly name: string;
  readonly conclusion: "success" | "failure" | null;
  readonly commit: string | null;
  readonly verified_at: string | null;
  readonly run: string | null;
}

export interface PlanNeed {
  readonly phase: string;
  readonly kind: string;
  readonly name: string;
  readonly status: string;
}

export interface PackagePlan {
  readonly name: string;
  readonly manifest: string;
  readonly from: string;
  readonly to: string;
  readonly tag: string;
}

export interface ReleasePlan {
  readonly schemaVersion?: number;
  readonly read_only?: boolean;
  readonly level: string;
  readonly current_version: string;
  readonly next_version: string;
  readonly tag: string;
  readonly tag_prefix?: string | undefined;
  readonly releasable?: boolean | undefined;
  readonly notes_path?: string | null | undefined;
  readonly floating_tag?: string | null | undefined;
  readonly commit?: string | undefined;
  readonly branch?: string | null | undefined;
  readonly commit_message?: string | undefined;
  readonly notes?: string | undefined;
  readonly changelog?: PlanChangelog | null | undefined;
  readonly manifests?: readonly PlanManifest[] | undefined;
  readonly packages?: readonly PackagePlan[] | undefined;
  readonly preflight?: readonly PlanPreflightStep[] | undefined;
  readonly phases?: readonly PlanPhase[] | undefined;
  readonly artifacts?: readonly PlanArtifact[] | undefined;
  readonly gates?: readonly PlanGate[] | undefined;
  readonly needs?: readonly PlanNeed[] | undefined;
  readonly blockers?: readonly string[] | undefined;
}

export interface BumpResult {
  readonly schemaVersion?: number;
  readonly released: boolean;
  readonly deferred?: boolean;
  readonly version?: string;
  readonly tag?: string;
  readonly commit?: string;
}

export interface PublishResult {
  readonly schemaVersion?: number;
  readonly tag?: string;
  readonly version?: string;
  readonly commit?: string;
  readonly dry_run?: boolean;
  readonly tag_skipped?: boolean;
}

export interface NotesSyncResult {
  readonly schemaVersion?: number;
  readonly tag: string;
  readonly version: string;
  readonly commit: string;
  readonly source: string;
  readonly plugin: string;
  readonly release_id?: string | null | undefined;
  readonly release_url?: string | null | undefined;
  readonly changed: boolean;
  readonly dry_run: boolean;
}

export interface GateCheckVerdict {
  readonly status: string;
  readonly detail: string;
}

export interface GateVerificationReport {
  readonly gate: string;
  readonly integrity: GateCheckVerdict;
  readonly compliance: GateCheckVerdict;
  readonly freshness: GateCheckVerdict;
}

export interface GateVerifyResult {
  readonly schemaVersion?: number;
  readonly ok: boolean;
  readonly commit: string;
  readonly reports: readonly GateVerificationReport[];
}

export interface GitCommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CutverDriver {
  version?(): string;
  plan(options?: {
    level?: string;
    channel?: string;
    packageName?: string | undefined;
    skipPreflight?: readonly string[];
  }): ReleasePlan;
  bumpLocalDeferred(options?: {
    level?: string;
    channel?: string;
    packageName?: string | undefined;
    skipPreflight?: readonly string[];
    dryRun?: boolean;
  }): BumpResult;
  promoteLocalDeferred(options?: {
    channel?: string;
    packageName?: string | undefined;
    skipPreflight?: readonly string[];
    dryRun?: boolean;
  }): BumpResult;
  publish(options: {
    tag: string;
    commit?: string;
    packageName?: string | undefined;
    notesFile?: string | null;
    requireGates?: readonly string[];
    resume?: boolean;
    dryRun?: boolean;
  }): PublishResult;
  notesSync?(options: {
    tag: string;
    notesFile?: string | null | undefined;
    plugin?: string | undefined;
    dryRun?: boolean | undefined;
  }): NotesSyncResult;
  gateVerify?(options: { commit: string; gate?: string | undefined }): GateVerifyResult;
  changelogLatest(): string;
}

export interface GitHubLabel {
  readonly name?: string;
}

export interface GitHubPullRequest {
  readonly number: number;
  readonly title?: string;
  readonly body?: string | null;
  readonly html_url?: string;
  readonly merged_at?: string | null;
  readonly head?: { readonly ref?: string };
  readonly base?: { readonly ref?: string };
  readonly labels?: readonly GitHubLabel[];
}

export interface GitHubClient {
  readonly owner: string;
  readonly repo: string;
  findOpenPr(options: { headBranch: string; baseBranch: string }): Promise<GitHubPullRequest | null>;
  createPr(options: {
    title: string;
    body: string;
    headBranch: string;
    baseBranch: string;
  }): Promise<GitHubPullRequest>;
  updatePr(options: { number: number; title: string; body: string }): Promise<GitHubPullRequest>;
  ensureLabel(name: string, color?: string): Promise<void>;
  addLabel(prNumber: number, label: string, color?: string): Promise<void>;
  removeLabel(prNumber: number, label: string): Promise<void>;
  findMergedPrsForCommit(commitSha: string): Promise<readonly GitHubPullRequest[]>;
}

export interface ActionLogger {
  info(message: string): void;
  notice(message: string): void;
  warning(message: string): void;
}

export interface ActionOutcome {
  readonly phase: ActionPhase;
  readonly released: boolean;
  readonly version: string;
  readonly tag: string;
  readonly commit: string;
  readonly prNumber: string;
  readonly prUrl: string;
  readonly prBranch: string;
}

export interface ReleasePrMarker {
  readonly tag: string;
  readonly branch: string;
  readonly packageName?: string | undefined;
}
