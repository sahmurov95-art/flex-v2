/**
 * Object storage for media (owner 2026-12-23 'birdə bu problem olmasın' — the Postgres volume filled up because every
 * picture/video lived in the database). Any S3-compatible bucket works: Railway Storage Buckets (variables BUCKET,
 * ENDPOINT, ACCESS_KEY_ID, SECRET_ACCESS_KEY, REGION — added to the service with 'Add to Service' or as references)
 * or Cloudflare R2 (same names with an S3_ prefix). No SDK: a small AWS Signature V4 signer over fetch.
 * Without the variables everything keeps working from the database as before.
 */
import crypto from "node:crypto";

const env = (...names: string[]) => names.map((n) => process.env[n]?.trim()).find((v) => v) ?? "";

export function objConfig() {
  const endpoint = env("S3_ENDPOINT", "ENDPOINT").replace(/\/+$/, "");
  const bucket = env("S3_BUCKET", "BUCKET");
  const keyId = env("S3_ACCESS_KEY_ID", "ACCESS_KEY_ID");
  const secret = env("S3_SECRET_ACCESS_KEY", "SECRET_ACCESS_KEY");
  const region = env("S3_REGION", "REGION") || "auto";
  const pathStyle = env("S3_PATH_STYLE") === "1" || env("S3_PATH_STYLE") === "true";
  return { endpoint, bucket, keyId, secret, region, pathStyle };
}
export const objEnabled = () => {
  const c = objConfig();
  return Boolean(c.endpoint && c.bucket && c.keyId && c.secret);
};

const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) => crypto.createHmac("sha256", key).update(data).digest();
const encodePath = (p: string) => p.split("/").map((s) => encodeURIComponent(s)).join("/");

/** AWS Signature V4 for one S3 request; returns the headers to send (exported for the test vector). */
export function signS3(opts: {
  method: string;
  host: string;
  path: string; // already encoded, starts with '/'
  headers: Record<string, string>; // extra headers to sign (lowercase names)
  payloadHash: string;
  keyId: string;
  secret: string;
  region: string;
  amzDate: string; // YYYYMMDDTHHMMSSZ
}): Record<string, string> {
  const date = opts.amzDate.slice(0, 8);
  const all: Record<string, string> = { ...opts.headers, host: opts.host, "x-amz-content-sha256": opts.payloadHash, "x-amz-date": opts.amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const canonHeaders = names.map((n) => `${n}:${String(all[n]).trim()}\n`).join("");
  const signed = names.join(";");
  const canonical = [opts.method, opts.path, "", canonHeaders, signed, opts.payloadHash].join("\n");
  const scope = `${date}/${opts.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", opts.amzDate, scope, sha256(canonical)].join("\n");
  const kDate = hmac(`AWS4${opts.secret}`, date);
  const kSigning = hmac(hmac(hmac(kDate, opts.region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(toSign).digest("hex");
  const out: Record<string, string> = {};
  for (const n of names) if (n !== "host") out[n] = all[n];
  out.authorization = `AWS4-HMAC-SHA256 Credential=${opts.keyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return out;
}

async function s3(method: "GET" | "PUT" | "DELETE", key: string, body?: Buffer, contentType?: string): Promise<Response> {
  const c = objConfig();
  const u = new URL(c.endpoint);
  const host = c.pathStyle ? u.host : `${c.bucket}.${u.host}`;
  const path = c.pathStyle ? `/${encodeURIComponent(c.bucket)}/${encodePath(key)}` : `/${encodePath(key)}`;
  const payloadHash = body ? sha256(body) : sha256("");
  const extra: Record<string, string> = {};
  if (contentType) extra["content-type"] = contentType;
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const headers = signS3({ method, host, path, headers: extra, payloadHash, keyId: c.keyId, secret: c.secret, region: c.region, amzDate });
  return fetch(`${u.protocol}//${host}${path}`, {
    method,
    headers,
    body: body ? new Uint8Array(body) : undefined,
    signal: AbortSignal.timeout(method === "GET" ? 60_000 : 120_000),
  });
}

export async function objPut(key: string, data: Buffer, contentType: string): Promise<void> {
  const res = await s3("PUT", key, data, contentType);
  if (!res.ok) throw new Error(`bucket PUT ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}
export async function objGet(key: string): Promise<Buffer | null> {
  const res = await s3("GET", key);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`bucket GET ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return Buffer.from(await res.arrayBuffer());
}
export async function objDelete(key: string): Promise<void> {
  const res = await s3("DELETE", key);
  if (!res.ok && res.status !== 404) throw new Error(`bucket DELETE ${res.status}`);
}
