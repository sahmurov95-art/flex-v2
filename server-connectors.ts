/**
 * Connectors: users link their own accounts (GitHub first) so Flex can use them in chat via tools.
 *
 * - OAuth tokens are stored encrypted (AES-256-GCM, key derived from AUTH_SESSION_SECRET).
 * - Tools are read-only for now; Flex never writes to a user's account.
 * - Gemini function calling drives the tools (see `connectorTools` used by server-chat.ts).
 */
import { isAdminEmail } from "./server-config.ts";
import { getSettings } from "./server-settings.ts";
import crypto from "crypto";
import express from "express";
import type { Request, Response, Router } from "express";
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { ah, HttpError } from "./server-http.ts";
import { planOf } from "./server-billing.ts";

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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encPath = (p: string) =>
  String(p || "")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .map(encodeURIComponent)
    .join("/");

async function gh(token: string, path: string, init?: Omit<RequestInit, "body"> & { body?: unknown }): Promise<any> {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Flex-AI",
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...((init?.headers as Record<string, string>) ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) throw new Error("GitHub bağlantısının vaxtı keçib. Ayarlar → Qoşulmalar bölməsindən yenidən qoşun.");
  if (res.status === 404) throw new Error("Tapılmadı (repo/fayl yoxdur və ya giriş icazəsi yoxdur).");
  if (!res.ok) throw new Error(`GitHub xətası ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? {} : res.json();
}

const cut = (s: string, n: number) => (s && s.length > n ? s.slice(0, n) + `\n…[${s.length - n} simvol kəsildi]` : s || "");

function needRepo(a: Record<string, unknown>): string {
  const repo = String(a.repo ?? "").trim();
  if (!REPO_RE.test(repo)) throw new Error('repo "sahib/ad" formatında olmalıdır, məs. "octocat/hello-world".');
  return repo;
}

export interface Proposal {
  repo: string;
  number: number;
  url: string;
  title: string;
  base: string;
  branch: string;
  files: Array<{ path: string; status: string; additions: number; deletions: number }>;
  status?: "open" | "merged" | "closed" | "reverted";
  mergeSha?: string;
}

/** Thrown-away marker: a tool may hand a proposal card to the chat besides its model-facing result. */
type ToolOutput = unknown | { __result: unknown; __proposal: Proposal };

type ToolDef = {
  label: string;
  declaration: { name: string; description: string; parameters: Record<string, unknown> };
  run: (token: string, args: Record<string, unknown>) => Promise<ToolOutput>;
};

// ---- Writing: changes always go to a NEW branch + pull request. Publishing (merge) is a button the
// user presses in the chat — the model itself can never merge or push to the main branch.

const cleanPath = (p: unknown) => {
  const path = String(p ?? "").replace(/^\/+/, "").trim();
  if (!path || path.split("/").some((s) => !s || s === "." || s === ".." || s === ".git")) throw new Error(`Yanlış fayl yolu: "${path}"`);
  return path;
};

async function readText(t: string, repo: string, path: string, ref: string): Promise<string> {
  const f = await gh(t, `/repos/${repo}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
  if (Array.isArray(f) || f.encoding !== "base64") throw new Error(`${path}: mətn faylı deyil və ya çox böyükdür; tam "content" göndərin.`);
  return Buffer.from(f.content, "base64").toString("utf8");
}

async function proposeChanges(t: string, a: Record<string, unknown>): Promise<ToolOutput> {
  const repo = needRepo(a);
  const title = String(a.title ?? "").trim().slice(0, 120);
  if (!title) throw new Error("title lazımdır.");
  const files = Array.isArray(a.files) ? (a.files as Record<string, unknown>[]) : [];
  if (!files.length) throw new Error("files boşdur.");
  if (files.length > 40) throw new Error("Bir dəyişiklikdə ən çox 40 fayl.");

  const info = await gh(t, `/repos/${repo}`);
  const base = a.base ? String(a.base) : String(info.default_branch);
  const head = await gh(t, `/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`);
  const baseSha = head.object.sha as string;
  const baseCommit = await gh(t, `/repos/${repo}/git/commits/${baseSha}`);

  const tree: Array<Record<string, unknown>> = [];
  for (const f of files) {
    const path = cleanPath(f.path);
    if (f.delete === true) {
      tree.push({ path, mode: "100644", type: "blob", sha: null });
      continue;
    }
    let content: string;
    if (typeof f.content === "string") content = f.content;
    else if (Array.isArray(f.edits) && f.edits.length) {
      content = await readText(t, repo, path, baseSha);
      for (const [i, e] of (f.edits as Record<string, unknown>[]).entries()) {
        const find = String(e.find ?? "");
        const replace = String(e.replace ?? "");
        const count = find ? content.split(find).length - 1 : 0;
        if (count !== 1)
          throw new Error(
            `${path}, edit #${i + 1}: "find" mətni faylda ${count} dəfə tapıldı (dəqiq 1 olmalıdır). Faylı yenidən oxuyun və daha dəqiq parça seçin.`
          );
        content = content.replace(find, () => replace);
      }
    } else throw new Error(`${path}: "content", "edits" və ya "delete" lazımdır.`);
    if (content.length > 400_000) throw new Error(`${path}: fayl çox böyükdür.`);
    const blob = await gh(t, `/repos/${repo}/git/blobs`, { method: "POST", body: { content, encoding: "utf-8" } });
    tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }

  const newTree = await gh(t, `/repos/${repo}/git/trees`, { method: "POST", body: { base_tree: baseCommit.tree.sha, tree } });
  const commit = await gh(t, `/repos/${repo}/git/commits`, {
    method: "POST",
    body: { message: `${title}\n\nFlex tərəfindən hazırlanıb.`, tree: newTree.sha, parents: [baseSha] },
  });
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "change";
  const branch = `flex/${slug}-${Date.now().toString(36)}`;
  await gh(t, `/repos/${repo}/git/refs`, { method: "POST", body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
  const pr = await gh(t, `/repos/${repo}/pulls`, {
    method: "POST",
    body: { title, head: branch, base, body: `${String(a.description ?? "").slice(0, 4000)}\n\n---\n_Flex tərəfindən hazırlanıb. Flex söhbətindəki "Yayımla" düyməsi ilə birləşdirilir._` },
  });
  const changed = ((await gh(t, `/repos/${repo}/pulls/${pr.number}/files?per_page=100`)) as any[]).map((x) => ({
    path: x.filename as string,
    status: x.status as string,
    additions: x.additions as number,
    deletions: x.deletions as number,
  }));
  const proposal: Proposal = { repo, number: pr.number, url: pr.html_url, title, base, branch, files: changed, status: "open" };
  return {
    __result: {
      pull_request: pr.number,
      url: pr.html_url,
      branch,
      files: changed,
      note: "Proposal created. It is NOT live yet: the user publishes it with the 'Yayımla' button under your message.",
    },
    __proposal: proposal,
  };
}

// Gemini's schema enum is upper-case (STRING, OBJECT, …).
const str = (description: string) => ({ type: "STRING", description });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "OBJECT", properties, required });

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
          kind: { type: "STRING", enum: ["issue", "pr", "all"], description: "What to list (default all)" },
          state: { type: "STRING", enum: ["open", "closed", "all"], description: "Default open" },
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
      parameters: obj({ repo: str('"owner/name"'), number: { type: "INTEGER", description: "Issue/PR number" } }, ["repo", "number"]),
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
  {
    label: "Dəyişiklik hazırlanır",
    declaration: {
      name: "github_propose_changes",
      description:
        "Prepare code changes as a pull request on a new branch (never touches the main branch). " +
        "For each file give EITHER full new `content` (new or small files), OR `edits` (exact find/replace snippets, each `find` must occur exactly once in the current file — preferred for big files), OR `delete: true`. " +
        "Read the files first. The user reviews and publishes it with a button; you cannot merge.",
      parameters: obj(
        {
          repo: str('"owner/name"'),
          title: str("Short change title (becomes PR title and commit message)"),
          description: str("What changed and why, in the user's language"),
          base: str("Target branch; default branch if omitted"),
          files: {
            type: "ARRAY",
            items: obj(
              {
                path: str("File path in the repo"),
                content: str("Full new file content"),
                edits: {
                  type: "ARRAY",
                  items: obj({ find: str("Exact existing text (unique in the file)"), replace: str("Replacement text") }, ["find", "replace"]),
                },
                delete: { type: "BOOLEAN", description: "Delete this file" },
              },
              ["path"]
            ),
          },
        },
        ["repo", "title", "files"]
      ),
    },
    run: proposeChanges,
  },
];


// ---------------------------------------------------------------------------
// Google (Drive · Gmail · Calendar — read-only) and Notion
// ---------------------------------------------------------------------------

const GOOGLE_ID = () => env("GOOGLE_CLIENT_ID");
const GOOGLE_SECRET = () => env("GOOGLE_CLIENT_SECRET");
export const googleConfigured = () => Boolean(GOOGLE_ID() && GOOGLE_SECRET()) && env("GOOGLE_CONNECTOR_DISABLED") !== "true";
const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
].join(" ");

const NOTION_ID = () => env("NOTION_CLIENT_ID");
const NOTION_SECRET = () => env("NOTION_CLIENT_SECRET");
export const notionConfigured = () => Boolean(NOTION_ID() && NOTION_SECRET());

interface GoogleTokens {
  access: string;
  refresh: string;
  exp: number;
}

/** Valid Google access token for the user (refreshes and re-saves when it expired). */
async function googleToken(userId: string): Promise<{ account: string; token: string } | null> {
  const conn = await getConnection(userId, "google");
  if (!conn) return null;
  let t: GoogleTokens;
  try {
    t = JSON.parse(conn.token);
  } catch {
    return null;
  }
  if (t.exp > Date.now() + 60_000) return { account: conn.account, token: t.access };
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: GOOGLE_ID(), client_secret: GOOGLE_SECRET(), refresh_token: t.refresh, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!j.access_token) return null;
  t = { ...t, access: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  await q("update connections set token = $1 where user_id = $2 and provider = 'google'", [encrypt(JSON.stringify(t)), userId]);
  return { account: conn.account, token: t.access };
}

async function gapi(token: string, url: string, raw = false): Promise<any> {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`Google ${r.status}: ${body.slice(0, 200)}`);
  }
  return raw ? r.text() : r.json();
}

const b64urlText = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
function gmailBody(payload: any): string {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) return b64urlText(payload.body.data);
  for (const part of payload.parts ?? []) {
    const t = gmailBody(part);
    if (t) return t;
  }
  if (payload.mimeType === "text/html" && payload.body?.data)
    return b64urlText(payload.body.data).replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return "";
}

type GTool = { label: string; declaration: { name: string; description: string; parameters: unknown }; run: (token: string, a: Record<string, unknown>) => Promise<unknown> };

const GOOGLE_TOOLS: GTool[] = [
  {
    label: "Drive axtarış",
    declaration: {
      name: "google_drive_search",
      description: "Search the user's Google Drive files by name or full text. Returns id, name, type, modified time, link.",
      parameters: obj({ query: str("Words to search for"), max: { type: "NUMBER", description: "Max results (default 10)" } }, ["query"]),
    },
    run: async (t, a) => {
      const term = String(a.query ?? "").replace(/'/g, "\\'");
      const qs = new URLSearchParams({
        q: `(name contains '${term}' or fullText contains '${term}') and trashed = false`,
        pageSize: String(Math.min(20, Number(a.max) || 10)),
        fields: "files(id,name,mimeType,modifiedTime,webViewLink,owners(displayName))",
        orderBy: "modifiedTime desc",
      });
      return (await gapi(t, `https://www.googleapis.com/drive/v3/files?${qs}`)).files;
    },
  },
  {
    label: "Drive faylı",
    declaration: {
      name: "google_drive_read",
      description: "Read the text content of a Google Drive file by id (Docs, Sheets as CSV, Slides, text files).",
      parameters: obj({ file_id: str("Drive file id") }, ["file_id"]),
    },
    run: async (t, a) => {
      const id = encodeURIComponent(String(a.file_id ?? ""));
      const meta = await gapi(t, `https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,mimeType,webViewLink`);
      const exportAs: Record<string, string> = {
        "application/vnd.google-apps.document": "text/plain",
        "application/vnd.google-apps.spreadsheet": "text/csv",
        "application/vnd.google-apps.presentation": "text/plain",
      };
      let text: string;
      if (exportAs[meta.mimeType]) text = await gapi(t, `https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=${encodeURIComponent(exportAs[meta.mimeType])}`, true);
      else if (/^text\/|json|xml|csv/.test(meta.mimeType)) text = await gapi(t, `https://www.googleapis.com/drive/v3/files/${id}?alt=media`, true);
      else return { ...meta, note: "This file type (e.g. PDF/image) can't be read as text here; ask the user to attach it to the chat instead." };
      return { name: meta.name, link: meta.webViewLink, content: cut(text, 60_000) };
    },
  },
  {
    label: "Gmail axtarış",
    declaration: {
      name: "gmail_search",
      description: "Search the user's Gmail with Gmail search syntax (e.g. 'from:bank newer_than:7d', 'is:unread'). Returns id, from, subject, date, snippet.",
      parameters: obj({ query: str("Gmail search query"), max: { type: "NUMBER", description: "Max results (default 10)" } }, ["query"]),
    },
    run: async (t, a) => {
      const qs = new URLSearchParams({ q: String(a.query ?? ""), maxResults: String(Math.min(20, Number(a.max) || 10)) });
      const list = await gapi(t, `https://gmail.googleapis.com/gmail/v1/users/me/messages?${qs}`);
      const out = [];
      for (const m of (list.messages ?? []).slice(0, 20)) {
        const d = await gapi(t, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
        const h = Object.fromEntries((d.payload?.headers ?? []).map((x: any) => [x.name.toLowerCase(), x.value]));
        out.push({ id: m.id, from: h.from, subject: h.subject, date: h.date, snippet: d.snippet });
      }
      return out;
    },
  },
  {
    label: "Gmail məktubu",
    declaration: {
      name: "gmail_read",
      description: "Read one Gmail message (headers + plain text body) by id.",
      parameters: obj({ message_id: str("Gmail message id") }, ["message_id"]),
    },
    run: async (t, a) => {
      const d = await gapi(t, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(String(a.message_id ?? ""))}?format=full`);
      const h = Object.fromEntries((d.payload?.headers ?? []).map((x: any) => [x.name.toLowerCase(), x.value]));
      return { from: h.from, to: h.to, subject: h.subject, date: h.date, body: cut(gmailBody(d.payload), 30_000) };
    },
  },
  {
    label: "Təqvim",
    declaration: {
      name: "calendar_events",
      description: "List events from the user's primary Google Calendar between now and N days ahead (optionally matching text).",
      parameters: obj({ days: { type: "NUMBER", description: "Days ahead (default 7, max 60)" }, query: str("Optional text to match") }),
    },
    run: async (t, a) => {
      const days = Math.min(60, Math.max(1, Number(a.days) || 7));
      const qs = new URLSearchParams({
        timeMin: new Date().toISOString(),
        timeMax: new Date(Date.now() + days * 86_400_000).toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "50",
        ...(a.query ? { q: String(a.query) } : {}),
      });
      const r = await gapi(t, `https://www.googleapis.com/calendar/v3/calendars/primary/events?${qs}`);
      return (r.items ?? []).map((e: any) => ({
        title: e.summary,
        start: e.start?.dateTime ?? e.start?.date,
        end: e.end?.dateTime ?? e.end?.date,
        location: e.location,
        attendees: (e.attendees ?? []).slice(0, 10).map((x: any) => x.email),
        link: e.htmlLink,
      }));
    },
  },
];

async function notion(token: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(`https://api.notion.com/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Notion ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
  return r.json();
}
const notionTitle = (p: any) => {
  for (const v of Object.values(p?.properties ?? {}) as any[]) if (v?.type === "title") return (v.title ?? []).map((x: any) => x.plain_text).join("");
  return (p?.title ?? []).map((x: any) => x.plain_text).join("") || "Untitled";
};

const NOTION_TOOLS: GTool[] = [
  {
    label: "Notion axtarış",
    declaration: {
      name: "notion_search",
      description: "Search the user's Notion pages and databases shared with Flex. Returns id, title, url, last edited.",
      parameters: obj({ query: str("Words to search for") }, ["query"]),
    },
    run: async (t, a) => {
      const r = await notion(t, "/search", { query: String(a.query ?? ""), page_size: 15 });
      return (r.results ?? []).map((p: any) => ({ id: p.id, type: p.object, title: notionTitle(p), url: p.url, edited: p.last_edited_time }));
    },
  },
  {
    label: "Notion səhifəsi",
    declaration: {
      name: "notion_read_page",
      description: "Read the text of a Notion page by id.",
      parameters: obj({ page_id: str("Notion page id") }, ["page_id"]),
    },
    run: async (t, a) => {
      const id = encodeURIComponent(String(a.page_id ?? ""));
      const page = await notion(t, `/pages/${id}`);
      const lines: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 5; i++) {
        const r = await notion(t, `/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`);
        for (const b of r.results ?? []) {
          const v = b[b.type];
          const text = (v?.rich_text ?? []).map((x: any) => x.plain_text).join("");
          if (!text && b.type !== "divider") continue;
          const prefix = ({ heading_1: "# ", heading_2: "## ", heading_3: "### ", bulleted_list_item: "- ", numbered_list_item: "1. ", to_do: v?.checked ? "[x] " : "[ ] ", quote: "> " } as Record<string, string>)[b.type] ?? "";
          lines.push(b.type === "divider" ? "---" : prefix + text);
        }
        if (!r.has_more) break;
        cursor = r.next_cursor;
      }
      return { title: notionTitle(page), url: page.url, content: cut(lines.join("\n"), 60_000) };
    },
  },
];

export interface ConnectorToolkit {
  declarations: ToolDef["declaration"][];
  prompt: string;
  labelFor: (name: string) => string;
  run: (name: string, args: Record<string, unknown>) => Promise<{ response: Record<string, unknown>; proposal?: Proposal }>;
}

/** Prompt line for users who have NOT connected some apps yet, so Flex points them to the right place. */
export async function connectorHint(userId: string): Promise<string> {
  const missing: string[] = [];
  if (githubConfigured() && !(await getConnection(userId, "github"))) missing.push("GitHub (their code/repos, changing their app or website)");
  if (googleConfigured() && !(await getConnection(userId, "google"))) missing.push("Google (Drive files, Gmail, Calendar)");
  if (notionConfigured() && !(await getConnection(userId, "notion"))) missing.push("Notion (pages)");
  if (!missing.length) return "";
  return (
    `These apps are NOT connected for this user: ${missing.join("; ")}. If they ask about data in one of them, tell them in one ` +
    `short sentence to open Settings → Connectors (Ayarlar → Qoşulmalar) and press “Connect” (Qoş) — then you can read it. ` +
    `Don't give generic manual instructions instead.`
  );
}

/** Tools available to this user's chat (all connected apps), or null when nothing is connected. */
export async function connectorTools(userId: string): Promise<ConnectorToolkit | null> {
  const declarations: ToolDef["declaration"][] = [];
  const prompts: string[] = [];
  const labels = new Map<string, string>();
  const runners = new Map<string, (args: Record<string, unknown>) => Promise<{ response: Record<string, unknown>; proposal?: Proposal }>>();

  const ghConn = githubConfigured() ? await getConnection(userId, "github") : null;
  if (ghConn) {
    for (const tool of GITHUB_TOOLS) {
      declarations.push(tool.declaration);
      labels.set(tool.declaration.name, `GitHub · ${tool.label}`);
      runners.set(tool.declaration.name, async (args) => {
        const out = (await tool.run(ghConn.token, args ?? {})) as any;
        if (out && typeof out === "object" && "__proposal" in out) return { response: { result: out.__result }, proposal: out.__proposal };
        return { response: { result: out } };
      });
    }
    prompts.push(
      `The user has connected their GitHub account (@${ghConn.account}). Use the github_* tools whenever the request is about ` +
        `their repositories, code, issues, pull requests or commits — look things up instead of guessing, read the relevant files ` +
        `before answering, and cite file paths. Don't call tools for unrelated questions.\n` +
        `CHANGING CODE (e.g. "change the design of X", "fix this bug on my site", "add a feature to Flex"): act as a careful senior engineer. ` +
        `1) Find the right repo and files (github_repo_tree, github_search_code, github_read_file) and read every file you will touch. ` +
        `2) Make the smallest complete change that fits the project's existing style and stack; keep everything else working; never add secrets to code. ` +
        `3) Call github_propose_changes ONCE with all files (prefer \`edits\` for existing large files). ` +
        `4) Then explain briefly what you changed, any risk, and tell the user to review and press "Yayımla" (publish) under your message; ` +
        `after publishing, the site redeploys automatically (Railway/Cloudflare) in a few minutes, and "Geri qaytar" undoes it. ` +
        `If the request is ambiguous or risky (payments, auth, deleting data), ask one short question before proposing. ` +
        `The Flex app itself lives in sahmurov95-art/flex-v2 (Node/Express + React, flat file layout, plain CSS in styles.css).`
    );
  }

  const g = googleConfigured() ? await googleToken(userId).catch(() => null) : null;
  if (g) {
    for (const tool of GOOGLE_TOOLS) {
      declarations.push(tool.declaration as ToolDef["declaration"]);
      labels.set(tool.declaration.name, `Google · ${tool.label}`);
      runners.set(tool.declaration.name, async (args) => ({ response: { result: await tool.run(g.token, args ?? {}) } }));
    }
    prompts.push(
      `The user has connected Google (${g.account}) read-only: Drive, Gmail and Calendar. Use google_drive_*, gmail_* and calendar_events ` +
        `when they ask about their files, emails or schedule (e.g. "what meetings do I have tomorrow", "find the contract in Drive", ` +
        `"summarise unread emails from today"). Search first, then read. Quote only what is needed; never forward or expose emails to anyone. ` +
        `You cannot send emails or change anything there.`
    );
  }

  const n = notionConfigured() ? await getConnection(userId, "notion") : null;
  if (n) {
    for (const tool of NOTION_TOOLS) {
      declarations.push(tool.declaration as ToolDef["declaration"]);
      labels.set(tool.declaration.name, `Notion · ${tool.label}`);
      runners.set(tool.declaration.name, async (args) => ({ response: { result: await tool.run(n.token, args ?? {}) } }));
    }
    prompts.push(`The user has connected Notion (${n.account}). Use notion_search then notion_read_page when they ask about their notes, docs or plans in Notion.`);
  }

  if (!declarations.length) return null;
  return {
    declarations,
    prompt: prompts.join("\n\n"),
    labelFor: (name) => labels.get(name) ?? name,
    run: async (name, args) => {
      const fn = runners.get(name);
      if (!fn) return { response: { error: "Naməlum alət." } };
      try {
        return await fn(args ?? {});
      } catch (e) {
        return { response: { error: (e as Error).message } };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Routes: /api/connectors
// ---------------------------------------------------------------------------

/** Google's sensitive scopes need Google's app verification first: until the admin switches it on, only admins see it. */
const googleOpen = (req: AuthedRequest) => googleConfigured() && (getSettings().engines.googleConnectors || isAdminEmail(req.user!.email));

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

  r.get(
    "/google/callback",
    ah(async (req: Request, res: Response) => {
      const back = (status: string) => res.redirect(`${origin(req)}/#/settings/connectors?google=${status}`);
      const userId = readState(String(req.query.state ?? ""));
      if (!userId || !req.query.code || !googleConfigured()) return back("error");
      const tokRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: String(req.query.code),
          client_id: GOOGLE_ID(),
          client_secret: GOOGLE_SECRET(),
          redirect_uri: `${origin(req)}/api/connectors/google/callback`,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const tok = (await tokRes.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
      if (!tok.access_token || !tok.refresh_token) return back("error");
      let email = "";
      try {
        email = JSON.parse(Buffer.from(String(tok.id_token).split(".")[1], "base64url").toString("utf8")).email ?? "";
      } catch {
        /* optional */
      }
      const blob: GoogleTokens = { access: tok.access_token, refresh: tok.refresh_token, exp: Date.now() + (tok.expires_in ?? 3600) * 1000 };
      await q(
        `insert into connections (user_id, provider, account, token, scopes) values ($1, 'google', $2, $3, $4)
         on conflict (user_id, provider) do update set account = excluded.account, token = excluded.token, scopes = excluded.scopes, created_at = now()`,
        [userId, email, encrypt(JSON.stringify(blob)), tok.scope ?? ""]
      );
      back("connected");
    })
  );

  r.get(
    "/notion/callback",
    ah(async (req: Request, res: Response) => {
      const back = (status: string) => res.redirect(`${origin(req)}/#/settings/connectors?notion=${status}`);
      const userId = readState(String(req.query.state ?? ""));
      if (!userId || !req.query.code || !notionConfigured()) return back("error");
      const tokRes = await fetch("https://api.notion.com/v1/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Basic ${Buffer.from(`${NOTION_ID()}:${NOTION_SECRET()}`).toString("base64")}` },
        body: JSON.stringify({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: `${origin(req)}/api/connectors/notion/callback` }),
        signal: AbortSignal.timeout(15_000),
      });
      const tok = (await tokRes.json().catch(() => ({}))) as { access_token?: string; workspace_name?: string };
      if (!tok.access_token) return back("error");
      await q(
        `insert into connections (user_id, provider, account, token, scopes) values ($1, 'notion', $2, $3, '')
         on conflict (user_id, provider) do update set account = excluded.account, token = excluded.token, created_at = now()`,
        [userId, tok.workspace_name ?? "Notion", encrypt(tok.access_token)]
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
      const locked = (await planOf(req.user!)).id === "free";
      const item = (id: string, available: boolean) => {
        const c = rows.find((x) => x.provider === id);
        return { id, available, locked, connected: Boolean(c), account: c?.account ?? null, connectedAt: c?.created_at ?? null };
      };
      res.json({ connectors: [item("github", githubConfigured()), item("google", googleOpen(req)), item("notion", notionConfigured())] });
    })
  );

  r.post(
    "/github/start",
    ah(async (req: AuthedRequest, res) => {
      if (!githubConfigured()) throw new HttpError(503, "GitHub qoşulması hələ aktiv deyil.");
      if ((await planOf(req.user!)).id === "free")
        throw new HttpError(403, "GitHub qoşulması Plus və Pro planlarında mövcuddur.", "PLAN_REQUIRED");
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

  /**
   * Proposal actions — only ever triggered by the user's button press in the chat.
   * body: { messageId, repo, number, action: "merge" | "close" | "revert" }
   */
  r.post(
    "/github/proposal",
    ah(async (req: AuthedRequest, res) => {
      const { messageId, action } = req.body ?? {};
      const number = Math.trunc(Number(req.body?.number));
      const repo = String(req.body?.repo ?? "");
      if (!UUID.test(String(messageId)) || !REPO_RE.test(repo) || !(number > 0) || !["merge", "close", "revert"].includes(action))
        throw new HttpError(400, "Yanlış sorğu.");
      const msg = await one<{ id: string; meta: Record<string, any> }>(
        `select m.id, m.meta from messages m join conversations c on c.id = m.conversation_id
         where m.id = $1 and c.user_id = $2 and m.role = 'assistant'`,
        [messageId, req.user!.id]
      );
      const proposals = (msg?.meta?.proposals ?? []) as Proposal[];
      const p = proposals.find((x) => x.repo === repo && x.number === number);
      if (!msg || !p) throw new HttpError(404, "Dəyişiklik tapılmadı.");
      const conn = await getConnection(req.user!.id, "github");
      if (!conn) throw new HttpError(400, "GitHub qoşulmayıb.");
      const t = conn.token;

      try {
        if (action === "merge") {
          if (p.status !== "open") throw new HttpError(400, "Bu dəyişiklik artıq açıq deyil.");
          const m = await gh(t, `/repos/${repo}/pulls/${number}/merge`, { method: "PUT", body: { merge_method: "squash", commit_title: `${p.title} (#${number})` } });
          p.status = "merged";
          p.mergeSha = m.sha;
          gh(t, `/repos/${repo}/git/refs/heads/${p.branch.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" }).catch(() => {});
        } else if (action === "close") {
          if (p.status !== "open") throw new HttpError(400, "Bu dəyişiklik artıq açıq deyil.");
          await gh(t, `/repos/${repo}/pulls/${number}`, { method: "PATCH", body: { state: "closed" } });
          p.status = "closed";
          gh(t, `/repos/${repo}/git/refs/heads/${p.branch.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" }).catch(() => {});
        } else {
          // Undo a published change: new commit on the branch whose files equal the state before the merge.
          if (p.status !== "merged" || !p.mergeSha) throw new HttpError(400, "Yalnız yayımlanmış dəyişiklik geri qaytarıla bilər.");
          const head = await gh(t, `/repos/${repo}/git/ref/heads/${encodeURIComponent(p.base)}`);
          if (head.object.sha !== p.mergeSha)
            throw new HttpError(
              409,
              "Bundan sonra başqa dəyişikliklər də yayımlanıb, ona görə avtomatik geri qaytarmaq təhlükəlidir. Flex-dən bu dəyişikliyi geri almasını söhbətdə istəyin."
            );
          const merged = await gh(t, `/repos/${repo}/git/commits/${p.mergeSha}`);
          const parent = await gh(t, `/repos/${repo}/git/commits/${merged.parents[0].sha}`);
          const commit = await gh(t, `/repos/${repo}/git/commits`, {
            method: "POST",
            body: { message: `Geri qaytarıldı: ${p.title} (#${number})`, tree: parent.tree.sha, parents: [p.mergeSha] },
          });
          await gh(t, `/repos/${repo}/git/refs/heads/${encodeURIComponent(p.base)}`, { method: "PATCH", body: { sha: commit.sha } });
          p.status = "reverted";
        }
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(502, (e as Error).message);
      }

      await q("update messages set meta = jsonb_set(meta, '{proposals}', $1::jsonb) where id = $2", [JSON.stringify(proposals), messageId]);
      res.json({ ok: true, proposal: p });
    })
  );

  r.post(
    "/:provider/start",
    ah(async (req: AuthedRequest, res) => {
      const provider = req.params.provider;
      if ((await planOf(req.user!)).id === "free") throw new HttpError(403, "Qoşulmalar Plus və Pro planlarında mövcuddur.", "PLAN_REQUIRED");
      if (provider === "google") {
        if (!googleOpen(req)) throw new HttpError(503, "Google qoşulması tezliklə aktiv olacaq.");
        const qs = new URLSearchParams({
          client_id: GOOGLE_ID(),
          redirect_uri: `${origin(req)}/api/connectors/google/callback`,
          response_type: "code",
          scope: GOOGLE_SCOPES,
          access_type: "offline",
          prompt: "consent",
          include_granted_scopes: "true",
          state: makeState(req.user!.id),
        });
        return res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${qs}` });
      }
      if (provider === "notion") {
        if (!notionConfigured()) throw new HttpError(503, "Notion qoşulması hələ aktiv deyil.");
        const qs = new URLSearchParams({
          client_id: NOTION_ID(),
          redirect_uri: `${origin(req)}/api/connectors/notion/callback`,
          response_type: "code",
          owner: "user",
          state: makeState(req.user!.id),
        });
        return res.json({ url: `https://api.notion.com/v1/oauth/authorize?${qs}` });
      }
      throw new HttpError(404, "Naməlum qoşulma.");
    })
  );

  r.delete(
    "/:provider(google|notion)",
    ah(async (req: AuthedRequest, res) => {
      const provider = req.params.provider;
      if (provider === "google") {
        const t = await googleToken(req.user!.id).catch(() => null);
        if (t) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.token)}`, { method: "POST" }).catch(() => {});
      }
      await q("delete from connections where user_id = $1 and provider = $2", [req.user!.id, provider]);
      res.json({ ok: true });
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
