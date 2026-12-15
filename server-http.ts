import type { NextFunction, Request, Response, RequestHandler } from "express";

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Wraps async route handlers so thrown errors reach the error middleware. */
export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** In-memory sliding-window limiter. Good for one instance; swap for Redis when scaling out. */
export function rateLimit(opts: {
  windowMs: number;
  max: number;
  key: (req: Request) => string;
}): RequestHandler {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const cutoff = Date.now() - opts.windowMs;
    for (const [k, list] of hits) {
      const fresh = list.filter((t) => t > cutoff);
      if (fresh.length) hits.set(k, fresh);
      else hits.delete(k);
    }
  }, 60_000).unref();

  return (req, res, next) => {
    const k = opts.key(req);
    const now = Date.now();
    const list = (hits.get(k) ?? []).filter((t) => t > now - opts.windowMs);
    if (list.length >= opts.max) {
      const retry = Math.ceil((list[0] + opts.windowMs - now) / 1000);
      res.setHeader("Retry-After", String(retry));
      res.status(429).json({
        error: "Çox sürətli sorğu göndərirsiniz. Bir az gözləyin.",
        code: "RATE_LIMITED",
      });
      return;
    }
    list.push(now);
    hits.set(k, list);
    next();
  };
}

export interface AttachmentPayload {
  data: string;
  mimeType: string;
  name?: string;
}

export const IMAGE_MIME = /^image\/(png|jpeg|webp|gif)$/i;
/** Documents the chat model can read. Text-like files always travel as text/plain (never served as HTML). */
export const DOC_MIME = /^(application\/pdf|text\/plain|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))$/i;
export const isImageAttachment = (a: AttachmentPayload | null) => !!a && IMAGE_MIME.test(a.mimeType);

export function isValidAttachment(att: unknown): att is AttachmentPayload {
  if (!att || typeof att !== "object") return false;
  const a = att as Record<string, unknown>;
  return (
    typeof a.data === "string" &&
    typeof a.mimeType === "string" &&
    (IMAGE_MIME.test(a.mimeType) || DOC_MIME.test(a.mimeType)) &&
    (a.name === undefined || (typeof a.name === "string" && a.name.length <= 200)) &&
    a.data.length > 0 &&
    a.data.length <= 10_000_000
  );
}
