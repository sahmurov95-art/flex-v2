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

const SITE = () => (process.env.APP_URL?.trim() || "https://flexmind.app").replace(/\/$/, "");
const FOOT_LINE: Record<string, string> = {
  az: "Bu məktub Flex tərəfindən göndərilib.",
  en: "This email was sent by Flex.",
  tr: "Bu e-posta Flex tarafından gönderildi.",
  ru: "Это письмо отправлено Flex.",
};

/**
 * One Flex look for every mail (owner 2026-12-24 'bildiriş məktubları necə görünəcək'): neutral light page, the Flex
 * logo + name, a white card, violet button, small footer. Light on purpose — mail apps render it the same everywhere.
 * `brand` replaces the Flex header with a plain name (Viviinn replies).
 */
export function mailShell(o: { lang: string; inner: string; brand?: string; wide?: boolean }) {
  const site = SITE();
  const head = o.brand
    ? `<div translate="no" class="notranslate" style="font-size:22px;font-weight:700;letter-spacing:-.3px">${esc(o.brand)}</div>`
    : `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
<td style="padding:0 10px 0 0"><img src="${site}/icon-192.png" width="34" height="34" alt="" style="display:block;border-radius:9px"></td>
<td translate="no" class="notranslate" style="font-size:21px;font-weight:700;letter-spacing:-.3px;color:#1c1c1e">Flex</td></tr></table>`;
  return `<!doctype html><html lang="${esc(o.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="google" content="notranslate"></head>
<body style="margin:0;background:#f2f2f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1c1c1e">
<div style="max-width:${o.wide ? 560 : 480}px;margin:0 auto;padding:32px 18px">
<div style="margin:0 0 20px 4px">${head}</div>
<div style="background:#ffffff;border-radius:20px;padding:28px 24px;border:1px solid #e5e5ea;box-shadow:0 1px 2px rgba(0,0,0,.04)">
<div style="height:3px;width:44px;border-radius:3px;background:linear-gradient(90deg,#8b5cf6,#6d5dfc);margin:0 0 18px"></div>
${o.inner}
</div>
<p style="font-size:12px;line-height:1.5;color:#8e8e93;margin:18px 6px 0">${o.brand ? "" : `${FOOT_LINE[o.lang] ?? FOOT_LINE.en} · <a href="${site}" style="color:#8e8e93">${site.replace(/^https?:\/\//, "")}</a>`}</p>
</div></body></html>`;
}

/** Simple, readable branded mail with one button. */
export function actionMail(o: { lang: string; title: string; body: string; button: string; url: string; foot: string }) {
  const html = mailShell({
    lang: o.lang,
    inner: `<h1 style="font-size:21px;line-height:1.3;margin:0 0 12px;color:#1c1c1e">${esc(o.title)}</h1>
<p style="font-size:15px;line-height:1.55;margin:0 0 24px;color:#3a3a3c">${esc(o.body)}</p>
<a href="${esc(o.url)}" style="display:inline-block;background:#7c5cf7;background-image:linear-gradient(135deg,#8b5cf6,#6d5dfc);color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:999px">${esc(o.button)}</a>
<p style="font-size:12px;line-height:1.5;color:#8e8e93;margin:22px 0 0;word-break:break-all">${esc(o.url)}</p>
<p style="font-size:13px;line-height:1.5;color:#8e8e93;margin:18px 0 0;padding-top:16px;border-top:1px solid #f0f0f3">${esc(o.foot)}</p>`,
  });
  const text = `${o.title}\n\n${o.body}\n\n${o.button}: ${o.url}\n\n${o.foot}`;
  return { html, text };
}

/** Owner notices (backups etc.): title, short text, a small table of numbers, an optional grey note. */
export function noticeMail(o: { lang?: string; title: string; body: string; rows?: Array<[string, string | number]>; note?: string }) {
  const rows = (o.rows ?? [])
    .map(([k, v]) => `<tr><td style="padding:7px 0;font-size:14px;color:#6e6e73;border-bottom:1px solid #f0f0f3">${esc(k)}</td><td style="padding:7px 0;font-size:14px;font-weight:600;text-align:right;color:#1c1c1e;border-bottom:1px solid #f0f0f3">${esc(String(v))}</td></tr>`)
    .join("");
  const html = mailShell({
    lang: o.lang ?? "az",
    inner: `<h1 style="font-size:20px;line-height:1.3;margin:0 0 10px;color:#1c1c1e">${esc(o.title)}</h1>
<p style="font-size:15px;line-height:1.55;margin:0 0 ${rows ? 16 : 0}px;color:#3a3a3c">${esc(o.body)}</p>
${rows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rows}</table>` : ""}
${o.note ? `<p style="font-size:13px;line-height:1.5;color:#8e8e93;margin:16px 0 0">${esc(o.note)}</p>` : ""}`,
  });
  const text = `${o.title}\n\n${o.body}\n${(o.rows ?? []).map(([k, v]) => `${k}: ${v}`).join("\n")}${o.note ? `\n\n${o.note}` : ""}`;
  return { html, text };
}
