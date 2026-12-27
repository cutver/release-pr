// Minimal GitHub REST API client over Node 24's built-in fetch (zero runtime dependencies).

import type { GitHubClient, GitHubPullRequest } from "#types";

interface RequestOptions {
  readonly allow404?: boolean;
  readonly allow422?: boolean;
}

const DEFAULT_PENDING_LABEL_COLOR = "10b981";

const PR_CREATION_FORBIDDEN_SNIPPET = "GitHub Actions is not permitted to create or approve pull requests";
const PR_CREATION_REMEDIATION =
  'Action required: enable "Settings -> Actions -> General -> Workflow permissions -> Allow GitHub Actions to create and approve pull requests", or pass a GitHub App installation token via the `token` input when downstream workflows also need to trigger.';

function isPullRequestCreationForbidden(method: string, apiPath: string, status: number, body: string): boolean {
  return (
    method === "POST" &&
    apiPath.endsWith("/pulls") &&
    status === 403 &&
    body.includes(PR_CREATION_FORBIDDEN_SNIPPET)
  );
}

function formatGitHubApiError(method: string, apiPath: string, status: number, body: string): string {
  const baseMessage = `GitHub API ${method} ${apiPath} failed (${status}): ${body}`;
  if (!isPullRequestCreationForbidden(method, apiPath, status, body)) {
    return baseMessage;
  }
  return `${baseMessage}\n${PR_CREATION_REMEDIATION}`;
}

export interface CreateGitHubClientOptions {
  readonly token: string;
  readonly repository: string;
  readonly apiUrl?: string;
  readonly fetchFn?: typeof globalThis.fetch;
}

export function createGitHubClient({
  token,
  repository,
  apiUrl = "https://api.github.com",
  fetchFn = globalThis.fetch,
}: CreateGitHubClientOptions): GitHubClient {
  const [owner, repo] = String(repository ?? "").split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GITHUB_REPOSITORY '${repository}' (expected 'owner/repo')`);
  }
  if (!token) {
    throw new Error("Missing GitHub token: pass inputs.token or ensure GITHUB_TOKEN is set");
  }
  const baseUrl = apiUrl.replace(/\/$/, "");

  async function request<T>(
    method: string,
    apiPath: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T | null> {
    const response = await fetchFn(`${baseUrl}${apiPath}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "cutver-release-pr",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status === 404 && options.allow404) return null;
    if (response.status === 422 && options.allow422) return null;
    if (!response.ok) {
      const text = await response.text();
      throw new Error(formatGitHubApiError(method, apiPath, response.status, text));
    }
    if (response.status === 204) return null;
    return (await response.json()) as T;
  }

  return {
    owner,
    repo,

    async findOpenPr({ headBranch, baseBranch }) {
      const head = encodeURIComponent(`${owner}:${headBranch}`);
      const base = encodeURIComponent(baseBranch);
      const prs = await request<GitHubPullRequest[]>(
        "GET",
        `/repos/${owner}/${repo}/pulls?state=open&head=${head}&base=${base}&per_page=10`,
      );
      return Array.isArray(prs) && prs.length > 0 ? (prs[0] ?? null) : null;
    },

    async createPr({ title, body, headBranch, baseBranch }) {
      const created = await request<GitHubPullRequest>("POST", `/repos/${owner}/${repo}/pulls`, {
        title,
        body,
        head: headBranch,
        base: baseBranch,
      });
      if (!created) {
        throw new Error(`GitHub API POST /repos/${owner}/${repo}/pulls returned an empty payload`);
      }
      return created;
    },

    async updatePr({ number, title, body }) {
      const updated = await request<GitHubPullRequest>("PATCH", `/repos/${owner}/${repo}/pulls/${number}`, {
        title,
        body,
      });
      if (!updated) {
        throw new Error(`GitHub API PATCH /repos/${owner}/${repo}/pulls/${number} returned an empty payload`);
      }
      return updated;
    },

    async ensureLabel(name, color = DEFAULT_PENDING_LABEL_COLOR) {
      if (!name) return;
      await request(
        "POST",
        `/repos/${owner}/${repo}/labels`,
        {
          name,
          color,
          description: "Managed by cutver/release-pr",
        },
        { allow422: true },
      );
    },

    async addLabel(prNumber, label, color) {
      if (!label) return;
      await this.ensureLabel(label, color);
      await request("POST", `/repos/${owner}/${repo}/issues/${prNumber}/labels`, {
        labels: [label],
      });
    },

    async removeLabel(prNumber, label) {
      if (!label) return;
      await request(
        "DELETE",
        `/repos/${owner}/${repo}/issues/${prNumber}/labels/${encodeURIComponent(label)}`,
        undefined,
        { allow404: true },
      );
    },

    async findMergedPrsForCommit(commitSha) {
      const prs = await request<GitHubPullRequest[]>(
        "GET",
        `/repos/${owner}/${repo}/commits/${encodeURIComponent(commitSha)}/pulls`,
        undefined,
        { allow404: true },
      );
      if (!Array.isArray(prs)) return [];
      return prs.filter((pr) => Boolean(pr.merged_at));
    },
  };
}
