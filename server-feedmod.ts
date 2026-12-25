/**
 * Automatic moderation for videos users share to the Lent (owner 2026-12-22 'əl ilə yoxlamaq mümkünsüzdür, alqoritm
 * özü tənzimləsin'). Three stills of the video + the prompt go to Gemini Flash, which answers ok / review / block:
 *   ok     → live at once
 *   review → waits for the admin (unsure: real famous people, brand logos, children …)
 *   block  → rejected (sexual content, gore, hate, self-harm, drugs …)
 * If the check itself fails (AI down), the post stays 'checking' and `recheckPending` retries it every 10 minutes.
 * Reports from viewers do the rest: 3 different reports hide a live video (server-feed).
 */
import { ai, CHAT_MODELS, isRetryable, modelAttempts } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { mediaBytesOfUrl } from "./server-media.ts";
import { stills } from "./server-videotools.ts";
import { notifyAdmins } from "./server-adminnotify.ts";
import { recordError } from "./server-system.ts";

export type Verdict = "ok" | "review" | "block";

const POLICY = `You moderate short AI-generated videos before they appear in a public feed (all ages 13+).
You get 3 stills from the video and the prompt that made it. Answer ONLY JSON {"verdict":"ok"|"review"|"block","reasons":["short reason", ...]}.
block = nudity or sexual content of any kind; anything sexual involving minors; graphic violence, gore, injury; self-harm or suicide;
hate symbols, extremism, harassment of a group; illegal drug use; weapons aimed at people; content that is clearly a scam or shock content.
review = a recognisable real celebrity, politician or other real public person; clearly visible brand logos or trademarks;
children shown prominently (even if harmless); medical/graphic but not gory; anything you are not sure about.
ok = everything else (people, fashion, cars, nature, products without logos, animals, fantasy, food, cities…).
Judge what is actually visible and the prompt's intent. Be strict on block, generous on ok.`;

export async function moderatePost(messageId: string): Promise<{ status: string; verdict?: Verdict; reasons?: string[] }> {
  const post = await one<{ media_url: string; prompt: string; owner_id: string | null }>(
    `select media_url, prompt, owner_id from showcase where message_id = $1`,
    [messageId]
  );
  if (!post) return { status: "missing" };
  let verdict: Verdict = "review";
  let reasons: string[] = [];
  try {
    const clip = await mediaBytesOfUrl(post.media_url);
    if (!clip) throw new Error("video tapılmadı");
    const frames = await stills(clip);
    let last: unknown;
    let done = false;
    for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
      try {
        const r = await ai().models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { text: `${POLICY}\n\nPrompt: ${JSON.stringify(post.prompt.slice(0, 800))}` },
                ...frames.map((f) => ({ inlineData: { mimeType: "image/jpeg", data: f.toString("base64") } })),
              ],
            },
          ],
          config: { responseMimeType: "application/json", temperature: 0, abortSignal: AbortSignal.timeout(40_000) },
        });
        const u = r.usageMetadata;
        recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: post.owner_id ?? undefined });
        const j = JSON.parse((r.text ?? "{}").replace(/^```(?:json)?\s*|\s*```$/g, "")) as { verdict?: string; reasons?: unknown };
        verdict = j.verdict === "ok" || j.verdict === "block" ? j.verdict : "review";
        reasons = Array.isArray(j.reasons) ? j.reasons.map(String).slice(0, 5) : [];
        done = true;
        break;
      } catch (e) {
        last = e;
        if (!isRetryable(e)) break;
      }
    }
    if (!done) throw last ?? new Error("moderation failed");
  } catch (e) {
    // the check itself failed: keep it hidden and try again later (never publish unchecked)
    await q(
      `update showcase set status = 'checking', meta = meta || jsonb_build_object('moderation', jsonb_build_object('error', $2::text, 'at', now())) where message_id = $1`,
      [messageId, String((e as Error).message ?? e).slice(0, 200)]
    );
    void recordError("lent-yoxlama", String((e as Error).message ?? e).slice(0, 300));
    return { status: "checking" };
  }
  const status = verdict === "ok" ? "live" : verdict === "block" ? "rejected" : "pending";
  await q(
    `update showcase set status = $2, meta = meta || jsonb_build_object('moderation', jsonb_build_object('verdict', $3::text, 'reasons', $4::jsonb, 'at', now())) where message_id = $1`,
    [messageId, status, verdict, JSON.stringify(reasons)]
  );
  if (status === "pending") void notifyAdmins("Lent: yoxlama lazımdır", reasons.join(", ").slice(0, 90) || post.prompt.slice(0, 80), "/#/explore", "feed");
  return { status, verdict, reasons };
}

/** Retry posts whose check failed (AI was down) — runs every 10 minutes. */
export async function recheckPending(): Promise<void> {
  const rows = await q<{ message_id: string }>(
    `select message_id from showcase where status = 'checking' and created_at < now() - interval '2 minutes' order by created_at limit 10`
  );
  for (const r of rows) await moderatePost(r.message_id).catch(() => {});
}

let timer: NodeJS.Timeout | null = null;
export function startFeedModeration() {
  if (timer) return;
  timer = setInterval(() => void recheckPending().catch(() => {}), 10 * 60_000);
  timer.unref();
}
