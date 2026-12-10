/**
 * Outgoing e-mail (password reset, e-mail confirmation) through Resend's REST API.
 * Off until RESEND_API_KEY is set in Railway → Variables. Optional EMAIL_FROM
 * (default "Flex <no-reply@flexmind.app>"; the domain must be verified in Resend).
 * The key and message bodies are never logged.
 */
const key = () => process.env.RESEND_API_KEY?.trim() || "";
const from = () => process.env.EMAIL_FROM?.trim() || "Flex <no-reply@flexmind.app>";
const REPLY_TO = "support@flexmind.app";

export const emailConfigured = () => Boolean(key());

export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  html: string,
  attachments?: { filename: string; content: string }[], // content: base64
  brand?: { from: string; replyTo?: string; key?: string } // e.g. Viviinn replies (own sender domain)
): Promise<boolean> {
  if (!emailConfigured() && !brand?.key) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${brand?.key || key()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: brand?.from || from(),
        to: [to],
        ...(brand ? (brand.replyTo ? { reply_to: brand.replyTo } : {}) : { reply_to: REPLY_TO }),
        subject,
        text,
        html,
        ...(attachments?.length ? { attachments } : {}),
      }),
      signal: AbortSignal.timeout(attachments?.length ? 60_000 : 10_000),
    });
    if (!res.ok) console.warn(`[email] Resend ${res.status}`);
    return res.ok;
  } catch (err) {
    console.warn("[email] göndərilmədi:", (err as Error).name);
    return false;
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Simple, readable branded mail with one button. */
export function actionMail(o: { lang: string; title: string; body: string; button: string; url: string; foot: string }) {
  const html = `<!doctype html><html lang="${esc(o.lang)}"><head><meta charset="utf-8"><meta name="google" content="notranslate"></head><body style="margin:0;background:#f4f3ee;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f1e1d">
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<div translate="no" class="notranslate" style="font-size:22px;font-weight:700;letter-spacing:-.3px;margin-bottom:24px">Flex</div>
<div style="background:#fff;border-radius:18px;padding:28px 24px;border:1px solid #e8e6df">
<h1 style="font-size:20px;margin:0 0 12px">${esc(o.title)}</h1>
<p style="font-size:15px;line-height:1.55;margin:0 0 24px;color:#3d3c39">${esc(o.body)}</p>
<a href="${esc(o.url)}" style="display:inline-block;background:#1f1e1d;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 22px;border-radius:999px">${esc(o.button)}</a>
<p style="font-size:12.5px;line-height:1.5;color:#8a8780;margin:24px 0 0;word-break:break-all">${esc(o.url)}</p>
</div>
<p style="font-size:12.5px;line-height:1.5;color:#8a8780;margin:18px 4px 0">${esc(o.foot)}</p>
</div></body></html>`;
  const text = `${o.title}\n\n${o.body}\n\n${o.button}: ${o.url}\n\n${o.foot}`;
  return { html, text };
}
