import { localizeServer } from "./lib-i18n";
// Thin, typed client for the Flex server.

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  credits: number;
  isAdmin: boolean;
  plan: string;
  planUntil: string | null;
  planPeriod: string | null;
  planPortal: string | null;
  emailVerified?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  updated_at: string;
  pinned?: boolean;
  archived?: boolean;
  project_id?: string | null;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "image" | "video" | "audio";
  content: string;
  media_url: string | null;
  meta: {
    attachmentUrl?: string;
    sources?: { url: string; title: string }[];
    mode?: "image" | "video" | "music";
    [k: string]: unknown;
  };
  created_at?: string;
  // client-only state
  pending?: boolean;
  error?: string;
  localAttachment?: string;
  localFile?: string;
}

export interface AppConfig {
  googleAuth: boolean;
  studioImages: boolean;
  runwayVideo?: boolean;
  /** Partner chat models the admin turned on (Claude, GPT). */
  appleAuth?: boolean;
  githubAuth?: boolean;
  /** Outgoing e-mail configured (password reset, confirmation). */
  email?: boolean;
  partnerModels?: Array<{ key: string; label: string; provider: "anthropic" | "openai"; desc: { az: string; en: string }; proOnly?: boolean }>;
  pricing: { starterFreeCredits: number; imageCreditCost: number; videoCreditCost: number; runwayVideoCreditCost?: number; cinemaVideoCreditCost?: number; musicCreditCost?: number; gameCreditCost?: number; gameEditCreditCost?: number };
  engines: Record<string, boolean>;
  announcement: string | null;
  version?: string;
}

const TOKEN_KEY = "flex.token";

export const session = {
  get token(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(token: string) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* private mode */
    }
  },
  clear() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem("flex.chats.v1"); // cached chats/library belong to the signed-in person
      localStorage.removeItem("flex.lib.v1");
    } catch {
      /* ignore */
    }
  },
};

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function headers(json = true): HeadersInit {
  const h: Record<string, string> = {};
  if (json) h["Content-Type"] = "application/json";
  const t = session.token;
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
}

async function handle<T>(res: Response): Promise<T> {
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    if (res.status === 401 && session.token) {
      session.clear();
      window.dispatchEvent(new Event("flex:logout"));
    }
    throw new ApiError(res.status, localizeServer(data?.error || "Xəta baş verdi. Yenidən cəhd edin."), data?.code);
  }
  return data as T;
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body ? "POST" : "GET"),
      headers: headers(),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, localizeServer("İnternet bağlantısını yoxlayın."));
  }
  return handle<T>(res);
}

export type ChatEvent =
  | { type: "meta"; conversationId: string; title: string; created: boolean; userMessageId?: string | null }
  | { type: "delta"; text: string }
  | { type: "tool"; label: string }
  | { type: "thought"; text: string }
  | { type: "proposal"; proposal: Record<string, unknown> }
  | { type: "done"; messageId?: string; sources?: { url: string; title: string }[]; versions?: Array<{ content: string; meta?: Record<string, unknown> }> }
  | { type: "error"; error: string; code?: string };

/** POSTs a chat turn and streams server-sent events back. */
export async function streamChat(body: object, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", { method: "POST", headers: headers(), body: JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    throw new ApiError(0, localizeServer("İnternet bağlantısını yoxlayın."));
  }
  if (!res.ok || !res.body) {
    await handle(res);
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const chunk = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of chunk.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          try {
            const ev = JSON.parse(line.slice(6));
            if (ev?.type === "error" && typeof ev.error === "string") ev.error = localizeServer(ev.error);
            onEvent(ev);
          } catch {
            /* skip malformed */
          }
        }
      }
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") throw e;
  }
}

/** Text-like files Flex can read (sent as text/plain). */
export const TEXT_EXT = "txt md markdown csv tsv json jsonl xml yaml yml toml ini log html htm css scss js mjs cjs jsx ts tsx py rb php java kt swift go rs c h cpp hpp cs sql sh bash ps1 r dart vue svelte env".split(" ");
export const OFFICE_EXT: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const FILE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,application/pdf,.pdf,.docx,.xlsx,.pptx," + TEXT_EXT.map((e) => "." + e).join(",");

export function fileToAttachment(
  file: File
): Promise<{ data: string; mimeType: string; preview: string; name: string; kind: "image" | "file" }> {
  return new Promise((resolve, reject) => {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const isImage = /^image\/(png|jpeg|webp|gif)$/.test(file.type);
    const isPdf = file.type === "application/pdf" || ext === "pdf";
    const office = OFFICE_EXT[ext];
    const isText = !isImage && !isPdf && !office && (TEXT_EXT.includes(ext) || file.type.startsWith("text/"));
    if (!isImage && !isPdf && !isText && !office)
      return reject(new Error(localizeServer("Bu fayl növü dəstəklənmir. Şəkil, PDF, Word, Excel, PowerPoint və ya mətn faylı seçin.")));
    if (file.size > 7 * 1024 * 1024) return reject(new Error(localizeServer("Fayl 7 MB-dan böyük olmamalıdır.")));
    const mimeType = isImage ? file.type : isPdf ? "application/pdf" : office ?? "text/plain";
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ data: url.split(",")[1], mimeType, preview: isImage ? url : "", name: file.name, kind: isImage ? "image" : "file" });
    };
    reader.onerror = () => reject(new Error(localizeServer("Fayl oxunmadı.")));
    reader.readAsDataURL(file);
  });
}
