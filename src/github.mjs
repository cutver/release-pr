// Minimal GitHub REST API client over Node 24's built-in fetch (zero external packages).

export function createGitHubClient({ token, repository, apiUrl = "https://api.github.com" }) {
  const [owner, repo] = String(repository ?? "").split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GITHUB_REPOSITORY '${repository}' (expected 'owner/repo')`);
  }
  if (!token) {
    throw new Error("Missing GitHub token: pass inputs.token or ensure GITHUB_TOKEN is set");
  }
  const base = apiUrl.replace(/\/$/, "");

  async function request(method, path, body = undefined, { allow404 = false, allow422 = false } = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "cutver-release-pr",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404 && allow404) return null;
    if (res.status === 422 && allow422) return null;
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub API ${method} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  return {
    owner,
    repo,

    async findOpenPr({ headBranch, baseBranch }) {
      const head = encodeURIComponent(`${owner}:${headBranch}`);
      const base = encodeURIComponent(baseBranch);
      const prs = await request(
        "GET",
        `/repos/${owner}/${repo}/pulls?state=open&head=${head}&base=${base}&per_page=10`,
      );
      return Array.isArray(prs) && prs.length > 0 ? prs[0] : null;
    },

    async createPr({ title, body, headBranch, baseBranch }) {
      return request("POST", `/repos/${owner}/${repo}/pulls`, {
        title,
        body,
        head: headBranch,
        base: baseBranch,
      });
    },

    async updatePr({ number, title, body }) {
      return request("PATCH", `/repos/${owner}/${repo}/pulls/${number}`, { title, body });
    },

    async ensureLabel(name) {
      if (!name) return;
      await request(
        "POST",
        `/repos/${owner}/${repo}/labels`,
        {
          name,
          color: "10b981",
          description: "Managed by cutver/release-pr",
        },
        { allow422: true },
      );
    },

    async addLabel(prNumber, label) {
      if (!label) return;
      await this.ensureLabel(label);
      await request("POST", `/repos/${owner}/${repo}/issues/${prNumber}/labels`, {
        labels: [label],
      });
    },

    async findMergedPrsForCommit(commitSha) {
      const prs = await request(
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
