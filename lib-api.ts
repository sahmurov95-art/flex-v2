// Thin, typed client for the Flex server.

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  credits: number;
  isAdmin: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  updated_at: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "image" | "video";
  content: string;
  media_url: string | null;
  meta: {
    attachmentUrl?: string;
    sources?: { url: string; title: string }[];
    mode?: "image" | "video";
    [k: string]: unknown;
  };
  created_at?: string;
  // client-only state
  pending?: boolean;
  error?: string;
  localAttachment?: string;
}

export interface AppConfig {
  googleAuth: boolean;
  studioImages: boolean;
  runwayVideo?: boolean;
  pricing: { starterFreeCredits: number; imageCreditCost: number; videoCreditCost: number; runwayVideoCreditCost?: number };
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
    throw new ApiError(res.status, data?.error || "Xəta baş verdi. Yenidən cəhd edin.", data?.code);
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
    throw new ApiError(0, "İnternet bağlantısını yoxlayın.");
  }
  return handle<T>(res);
}

export type ChatEvent =
  | { type: "meta"; conversationId: string; title: string; created: boolean }
  | { type: "delta"; text: string }
  | { type: "done"; messageId?: string; sources?: { url: string; title: string }[] }
  | { type: "error"; error: string; code?: string };

/** POSTs a chat turn and streams server-sent events back. */
export async function streamChat(body: object, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", { method: "POST", headers: headers(), body: JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    throw new ApiError(0, "İnternet bağlantısını yoxlayın.");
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
            onEvent(JSON.parse(line.slice(6)));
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

export function fileToAttachment(file: File): Promise<{ data: string; mimeType: string; preview: string }> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return reject(new Error("Yalnız PNG, JPG, WEBP və ya GIF şəkillər."));
    if (file.size > 7 * 1024 * 1024) return reject(new Error("Şəkil 7 MB-dan böyük olmamalıdır."));
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ data: url.split(",")[1], mimeType: file.type, preview: url });
    };
    reader.onerror = () => reject(new Error("Fayl oxunmadı."));
    reader.readAsDataURL(file);
  });
}
