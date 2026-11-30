/**
 * Contract check for the deployed API. Prints a ready-to-share curl example with the real response.
 *
 *   BASE_URL=https://api.example.com FLEX_KEY=flex_sk_... npm run smoke
 */
const BASE = (process.env.BASE_URL || "").replace(/\/+$/, "");
const KEY = process.env.FLEX_KEY || "";
if (!BASE || !KEY) {
  console.error("BASE_URL və FLEX_KEY təyin edin.");
  process.exit(1);
}

let failed = 0;
const check = (name: string, ok: boolean, extra = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${name}${extra ? `  (${extra})` : ""}`);
};

async function call(path: string, init: RequestInit = {}) {
  const t = Date.now();
  const res = await fetch(BASE + path, init);
  const ms = Date.now() - t;
  const type = res.headers.get("content-type") || "";
  const body = await res.json().catch(() => null);
  return { status: res.status, body, ms, type };
}

const post = (body: unknown, key: string | null = KEY) =>
  call("/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const example = {
  system: "You are Vi, the travel assistant of viviinn.com. Answer briefly and politely.",
  messages: [{ role: "user", content: "Salam! Bakıda 2 günə nə görə bilərəm?" }],
  max_tokens: 300,
};

(async () => {
  const h = await call("/health");
  check("GET /health → 200 {ok:true}", h.status === 200 && h.body?.ok === true);

  const noKey = await post(example, null);
  check("Açarsız → 401 unauthorized", noKey.status === 401 && noKey.body?.error === "unauthorized");

  const badKey = await post(example, "flex_sk_wrong");
  check("Yanlış açar → 401 unauthorized", badKey.status === 401 && badKey.body?.error === "unauthorized");

  const bad1 = await post("{not json");
  check("Pozuq JSON → 400 bad_request", bad1.status === 400 && bad1.body?.error === "bad_request");

  const bad2 = await post({ messages: [{ role: "assistant", content: "hi" }] });
  check("Son mesaj user deyil → 400", bad2.status === 400 && bad2.body?.error === "bad_request");

  const bad3 = await post({ messages: Array(9).fill({ role: "user", content: "x" }) });
  check("9 mesaj → 400", bad3.status === 400);

  const bad4 = await post({ messages: [{ role: "user", content: "x".repeat(1001) }] });
  check("1001 simvol → 400", bad4.status === 400);

  const ok = await post(example);
  check("Chat → 200 {text}", ok.status === 200 && typeof ok.body?.text === "string" && ok.body.text.length > 0, `${ok.ms} ms`);
  check("8 saniyədən tez", ok.ms < 8000, `${ok.ms} ms`);
  check("Content-Type: application/json", ok.type.includes("application/json"));

  for (const [lang, msg] of [
    ["en", "Hi! What can I see in Baku in 2 days?"],
    ["tr", "Merhaba! Bakü'de 2 günde neler görebilirim?"],
    ["ru", "Привет! Что посмотреть в Баку за 2 дня?"],
  ]) {
    const r = await post({ ...example, messages: [{ role: "user", content: msg }] });
    check(`Dil: ${lang}`, r.status === 200, `${r.ms} ms`);
  }

  const tr = await post({
    system: "Translate the user's text into English. Output only the translation.",
    messages: [{ role: "user", content: "Otelin hovuzu gecə saat 10-a qədər açıqdır." }],
    max_tokens: 100,
  });
  check("Tərcümə az→en", tr.status === 200, tr.body?.text);

  console.log("\n--- README üçün nümunə ---\n");
  console.log(`curl -sS ${BASE}/v1/chat \\
  -H "Authorization: Bearer FLEX_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(example)}'\n`);
  console.log(`HTTP ${ok.status}`);
  console.log(JSON.stringify(ok.body, null, 2));

  console.log(failed ? `\n${failed} yoxlama uğursuz oldu.` : "\nBütün yoxlamalar keçdi.");
  process.exit(failed ? 1 : 0);
})();
