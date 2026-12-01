/**
 * Connectors: users link their own accounts (GitHub first) so Flex can use them in chat via tools.
 *
 * - OAuth tokens are stored encrypted (AES-256-GCM, key derived from AUTH_SESSION_SECRET).
 * - Tools are read-only for now; Flex never writes to a user's account.
 * - Gemini function calling drives the tools (see `connectorTools` used by server-chat.ts).
 */
import crypto from "crypto";
import express from "express";
import type { Request, Response, Router } from "express";
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { ah, HttpError } from "./server-http.ts";

const env = (k: string) => (process.env[k] ?? "").trim();
const GITHUB_ID = () => env("GITHUB_CLIENT_ID");
const GITHUB_SECRET = () => env("GITHUB_CLIENT_SECRET");
export const githubConfigured = () => Boolean(GITHUB_ID() && GITHUB_SECRET());

// ---------------------------------------------------------------------------
// Token encryption + signed OAuth state
// ---------------------------------------------------------------------------

const key = () => crypto.createHash("sha256").update(`${config.sessionSecret}:connectors:v1`).digest();

function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

function decrypt(blob: string): string {
  const [iv, tag, data] = blob.split(".").map((s) => Buffer.from(s, "base64url"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}

const hmac = (s: string) => crypto.createHmac("sha256", config.sessionSecret).update(`connector-state:${s}`).digest("base64url");

function makeState(userId: string): string {
  const payload = `${userId}.${Date.now() + 10 * 60_000}.${crypto.randomBytes(8).toString("hex")}`;
  return `${Buffer.from(payload).toString("base64url")}.${hmac(payload)}`;
}

function readState(state: string): string | null {
  const [b64, sig] = String(state).split(".");
  if (!b64 || !sig) return null;
  const payload = Buffer.from(b64, "base64url").toString("utf8");
  const expected = hmac(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [userId, exp] = payload.split(".");
  return Number(exp) > Date.now() ? userId : null;
}

function origin(req: Request): string {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

interface ConnectionRow {
  provider: string;
  account: string;
  token: string;
  created_at: string;
}

async function getConnection(userId: string, provider: string): Promise<{ account: string; token: string } | null> {
  const row = await one<ConnectionRow>("select * from connections where user_id = $1 and provider = $2", [userId, provider]);
  if (!row) return null;
  try {
    return { account: row.account, token: decrypt(row.token) };
  } catch {
    return null; // secret rotated → user simply reconnects
  }
}

// ---------------------------------------------------------------------------
// GitHub API + tools
// ---------------------------------------------------------------------------

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const encPath = (p: string) =>
  String(p || "")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .map(encodeURIComponent)
    .join("/");

async function gh(token: string, path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Flex-AI",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) throw new Error("GitHub bağlantısının vaxtı keçib. Ayarlar → Qoşulmalar bölməsindən yenidən qoşun.");
  if (res.status === 404) throw new Error("Tapılmadı (repo/fayl yoxdur və ya giriş icazəsi yoxdur).");
  if (!res.ok) throw new Error(`GitHub xətası ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const cut = (s: string, n: number) => (s && s.length > n ? s.slice(0, n) + `\n…[${s.length - n} simvol kəsildi]` : s || "");

function needRepo(a: Record<string, unknown>): string {
  const repo = String(a.repo ?? "").trim();
  if (!REPO_RE.test(repo)) throw new Error('repo "sahib/ad" formatında olmalıdır, məs. "octocat/hello-world".');
  return repo;
}

type ToolDef = {
  label: string;
  declaration: { name: string; description: string; parameters: Record<string, unknown> };
  run: (token: string, args: Record<string, unknown>) => Promise<unknown>;
};

const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

const GITHUB_TOOLS: ToolDef[] = [
  {
    label: "Repolar",
    declaration: {
      name: "github_list_repos",
      description: "List the user's GitHub repositories (own, collaborator and organization), most recently updated first.",
      parameters: obj({ query: str("Optional text to filter repo names/descriptions") }),
    },
    run: async (t, a) => {
      const list = (await gh(t, "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member")) as any[];
      const qy = String(a.query ?? "").toLowerCase();
      return list
        .filter((r) => !qy || `${r.full_name} ${r.description ?? ""}`.toLowerCase().includes(qy))
        .slice(0, 60)
        .map((r) => ({
          repo: r.full_name,
          private: r.private,
          description: r.description,
          language: r.language,
          default_branch: r.default_branch,
          updated: r.pushed_at,
        }));
    },
  },
  {
    label: "Fayl ağacı",
    declaration: {
      name: "github_repo_tree",
      description: "Get the full file list (paths) of a repository branch. Use before reading files to find the right paths.",
      parameters: obj({ repo: str('"owner/name"'), ref: str("Branch, tag or commit; default branch if omitted") }, ["repo"]),
    },
    run: async (t, a) => {
      const repo = needRepo(a);
      const ref = a.ref ? String(a.ref) : (await gh(t, `/repos/${repo}`)).default_branch;
      const tree = await gh(t, `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
      const files = (tree.tree as any[]).filter((x) => x.type === "blob").map((x) => x.path as string);
      return { ref, total: files.length, truncated: files.length > 1500 || tree.truncated, files: files.slice(0, 1500) };
    },
  },
  {
    label: "Fayl oxunur",
    declaration: {
      name: "github_read_file",
      description: "Read a text file from a repository.",
      parameters: obj({ repo: str('"owner/name"'), path: str("File path"), ref: str("Branch/tag/commit (optional)") }, ["repo", "path"]),
    },
    run: async (t, a) => {
      const repo = needRepo(a);
      const ref = a.ref ? `?ref=${encodeURIComponent(String(a.ref))}` : "";
      const f = await gh(t, `/repos/${repo}/contents/${encPath(String(a.path))}${ref}`);
      if (Array.isArray(f)) return { directory: true, entries: f.map((x: any) => ({ name: x.name, type: x.type, path: x.path })) };
      if (f.encoding !== "base64") return { path: f.path, note: "Fayl çox böyükdür və ya mətn deyil.", size: f.size };
      const text = Buffer.from(f.content, "base64").toString("utf8");
      if (text.includes("\u0000")) return { path: f.path, note: "Binar fayldır, oxunmur.", size: f.size };
      return { path: f.path, size: f.size, content: cut(text, 60_000) };
    },
  },
  {
    label: "Kodda axtarış",
    declaration: {
      name: "github_search_code",
      description: "Search code on GitHub. Restrict to a repo when possible.",
      parameters: obj({ query: str("Search terms"), repo: str('Optional "owner/name"') }, ["query"]),
    },
    run: async (t, a) => {
      const qy = String(a.query ?? "").slice(0, 200) + (a.repo ? ` repo:${needRepo(a)}` : "");
      const r = await gh(t, `/search/code?per_page=20&q=${encodeURIComponent(qy)}`);
      return { total: r.total_count, items: (r.items as any[]).map((i) => ({ repo: i.repository.full_name, path: i.path })) };
    },
  },
  {
    label: "Issue / PR siyahısı",
    declaration: {
      name: "github_list_issues",
      description: "List issues or pull requests of a repository.",
      parameters: obj(
        {
          repo: str('"owner/name"'),
          kind: { type: "string", enum: ["issue", "pr", "all"], description: "What to list (default all)" },
          state: { type: "string", enum: ["open", "closed", "all"], description: "Default open" },
        },
        ["repo"]
      ),
    },
    run: async (t, a) => {
      const repo = needRepo(a);
      const state = ["open", "closed", "all"].includes(String(a.state)) ? String(a.state) : "open";
      const list = (await gh(t, `/repos/${repo}/issues?state=${state}&per_page=40`)) as any[];
      return list
        .filter((i) => (a.kind === "issue" ? !i.pull_request : a.kind === "pr" ? !!i.pull_request : true))
        .map((i) => ({
          number: i.number,
          type: i.pull_request ? "pr" : "issue",
          title: i.title,
          state: i.state,
          author: i.user?.login,
          labels: (i.labels ?? []).map((l: any) => l.name),
          comments: i.comments,
          updated: i.updated_at,
        }));
    },
  },
  {
    label: "Issue / PR oxunur",
    declaration: {
      name: "github_get_issue",
      description: "Read one issue or pull request with its comments; for PRs also the changed files and diffs.",
      parameters: obj({ repo: str('"owner/name"'), number: { type: "integer", description: "Issue/PR number" } }, ["repo", "number"]),
    },
    run: async (t, a) => {
      const repo = needRepo(a);
      const n = Math.trunc(Number(a.number));
      if (!(n > 0)) throw new Error("number düzgün deyil.");
      const issue = await gh(t, `/repos/${repo}/issues/${n}`);
      const comments = (await gh(t, `/repos/${repo}/issues/${n}/comments?per_page=20`)) as any[];
      const out: Record<string, unknown> = {
        number: n,
        type: issue.pull_request ? "pr" : "issue",
        title: issue.title,
        state: issue.state,
        author: issue.user?.login,
        body: cut(issue.body ?? "", 8000),
        comments: comments.map((c) => ({ author: c.user?.login, body: cut(c.body ?? "", 2000) })),
      };
      if (issue.pull_request) {
        const files = (await gh(t, `/repos/${repo}/pulls/${n}/files?per_page=50`)) as any[];
        let budget = 40_000;
        out.files = files.map((f) => {
          const patch = budget > 0 ? cut(f.patch ?? "", Math.min(8000, budget)) : "(diff kəsildi)";
          budget -= patch.length;
          return { file: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch };
        });
      }
      return out;
    },
  },
  {
    label: "Commit-lər",
    declaration: {
      name: "github_list_commits",
      description: "Recent commits of a repository, optionally for one path or branch.",
      parameters: obj({ repo: str('"owner/name"'), path: str("Optional file/folder path"), ref: str("Optional branch") }, ["repo"]),
    },
    run: async (t, a) => {
      const repo = needRepo(a);
      const qs = new URLSearchParams({ per_page: "20" });
      if (a.path) qs.set("path", String(a.path));
      if (a.ref) qs.set("sha", String(a.ref));
      const list = (await gh(t, `/repos/${repo}/commits?${qs}`)) as any[];
      return list.map((c) => ({
        sha: c.sha.slice(0, 7),
        message: String(c.commit.message).split("\n")[0],
        author: c.commit.author?.name,
        date: c.commit.author?.date,
      }));
    },
  },
];

export interface ConnectorToolkit {
  declarations: ToolDef["declaration"][];
  prompt: string;
  labelFor: (name: string) => string;
  run: (name: string, args: Record<string, unknown>) => Promise<unknown>;
}

/** Tools available to this user's chat, or null when nothing is connected. */
export async function connectorTools(userId: string): Promise<ConnectorToolkit | null> {
  if (!githubConfigured()) return null;
  const conn = await getConnection(userId, "github");
  if (!conn) return null;
  const byName = new Map(GITHUB_TOOLS.map((t) => [t.declaration.name, t]));
  return {
    declarations: GITHUB_TOOLS.map((t) => t.declaration),
    prompt:
      `The user has connected their GitHub account (@${conn.account}). Use the github_* tools whenever the request is about ` +
      `their repositories, code, issues, pull requests or commits — look things up instead of guessing, read the relevant files ` +
      `before answering, and cite file paths. The tools are read-only: you cannot push, comment or create issues; if asked, give the ` +
      `exact content for the user to apply. Don't call tools for unrelated questions.`,
    labelFor: (name) => `GitHub · ${byName.get(name)?.label ?? name}`,
    run: async (name, args) => {
      const tool = byName.get(name);
      if (!tool) return { error: "Naməlum alət." };
      try {
        return { result: await tool.run(conn.token, args ?? {}) };
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Routes: /api/connectors
// ---------------------------------------------------------------------------

export function connectorsRouter(): Router {
  const r = express.Router();

  // OAuth callback comes from GitHub without our bearer token — it is authenticated by the signed state.
  r.get(
    "/github/callback",
    ah(async (req: Request, res: Response) => {
      const back = (status: string) => res.redirect(`${origin(req)}/#/settings/connectors?github=${status}`);
      const userId = readState(String(req.query.state ?? ""));
      if (!userId || !req.query.code || !githubConfigured()) return back("error");
      const tokRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: GITHUB_ID(),
          client_secret: GITHUB_SECRET(),
          code: String(req.query.code),
          redirect_uri: `${origin(req)}/api/connectors/github/callback`,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const tok = (await tokRes.json().catch(() => ({}))) as { access_token?: string; scope?: string };
      if (!tok.access_token) return back("error");
      const me = await gh(tok.access_token, "/user");
      await q(
        `insert into connections (user_id, provider, account, token, scopes)
         values ($1, 'github', $2, $3, $4)
         on conflict (user_id, provider) do update set account = excluded.account, token = excluded.token, scopes = excluded.scopes, created_at = now()`,
        [userId, String(me.login), encrypt(tok.access_token), tok.scope ?? ""]
      );
      back("connected");
    })
  );

  r.use(requireUser);

  r.get(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const rows = await q<{ provider: string; account: string; created_at: string }>(
        "select provider, account, created_at from connections where user_id = $1",
        [req.user!.id]
      );
      const gh = rows.find((x) => x.provider === "github");
      res.json({
        connectors: [
          {
            id: "github",
            available: githubConfigured(),
            connected: Boolean(gh),
            account: gh?.account ?? null,
            connectedAt: gh?.created_at ?? null,
          },
        ],
      });
    })
  );

  r.post(
    "/github/start",
    ah(async (req: AuthedRequest, res) => {
      if (!githubConfigured()) throw new HttpError(503, "GitHub qoşulması hələ aktiv deyil.");
      const qs = new URLSearchParams({
        client_id: GITHUB_ID(),
        redirect_uri: `${origin(req)}/api/connectors/github/callback`,
        scope: "repo read:user",
        state: makeState(req.user!.id),
        allow_signup: "true",
      });
      res.json({ url: `https://github.com/login/oauth/authorize?${qs}` });
    })
  );

  r.delete(
    "/github",
    ah(async (req: AuthedRequest, res) => {
      const conn = await getConnection(req.user!.id, "github");
      await q("delete from connections where user_id = $1 and provider = 'github'", [req.user!.id]);
      // Best effort: also revoke the grant on GitHub's side.
      if (conn && githubConfigured()) {
        fetch(`https://api.github.com/applications/${GITHUB_ID()}/grant`, {
          method: "DELETE",
          headers: {
            Authorization: `Basic ${Buffer.from(`${GITHUB_ID()}:${GITHUB_SECRET()}`).toString("base64")}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "Flex-AI",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ access_token: conn.token }),
        }).catch(() => {});
      }
      res.json({ ok: true });
    })
  );

  return r;
}
