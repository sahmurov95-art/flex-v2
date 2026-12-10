# Flex AI — Server-to-Server API (v1)

Built for calls from the viviinn.com Supabase Edge Function. JSON in, JSON out, no CORS.

## Base URL

```
https://<YOUR-FLEX-DOMAIN>          e.g. https://api.flex-ai.az
```

You get the URL after deploying (section 4). HTTPS is terminated by the host (Cloud Run).

## Endpoints

| Method | Path       | Auth                         | Success                 |
|--------|------------|------------------------------|-------------------------|
| GET    | `/health`  | none                         | `200 {"ok": true}`      |
| POST   | `/v1/chat` | `Authorization: Bearer <key>`| `200 {"text": "..."}`   |
| POST   | `/v1/tts`  | `Authorization: Bearer <key>`| `200` MP3 (`audio/mpeg`) |

### Request: `POST /v1/chat`

```json
{
  "system": "instructions text",
  "messages": [
    {"role": "user", "content": "..."},
    {"role": "assistant", "content": "..."},
    {"role": "user", "content": "..."}
  ],
  "max_tokens": 500
}
```

The following requests are rejected with `400 {"error":"bad_request"}`:
- `messages` is missing or has 0 or more than 8 items
- a role other than `user`/`assistant` is used
- a `content` is empty or longer than 1000 characters
- the last message is not from `user`
- `system` is not a string, or is longer than 8000 characters
- `max_tokens` is not a positive integer (when it is sent)
- the JSON is malformed, or the body is larger than 64 KB

`max_tokens` defaults to 500 and is capped at 2048.

### Errors (always `Content-Type: application/json`)

| Status | Body                         | When |
|--------|------------------------------|------|
| 400    | `{"error":"bad_request"}`    | Validation failed (see above) |
| 401    | `{"error":"unauthorized"}`   | Key is missing, wrong or revoked |
| 429    | `{"error":"rate_limit"}`     | More than 60 requests/min for one key (`V1_RATE_LIMIT_PER_MIN`), or more than 30 failed-auth requests/min from one IP |
| 500    | `{"error":"server_error"}`   | Model error, or no answer within 7.5 s. The caller should fall back to another AI |

**Latency:** the server aborts the model call at 7.5 s (`V1_DEADLINE_MS`), so the caller always gets a response before its 10 s timeout. The endpoint uses the fast model with minimal reasoning.

## Knowledge sync — `PUT /v1/knowledge`

Lets the partner site keep its assistant's knowledge base current (e.g. run it after every deploy, or nightly).
Same Bearer key as `/v1/chat`. Only the knowledge text changes — the assistant's name, persona and
"only talk about our site" rules stay controlled from the Flex admin panel.

```http
PUT /v1/knowledge
Authorization: Bearer flex_sk_...
Content-Type: application/json

{ "knowledge": "viviinn.com — travel platform...\n\nFAQ:\nQ: How do I cancel a hotel booking?\nA: ..." }
```

- `knowledge`: plain text / markdown, max 60 000 characters. Replaces the previous text completely.
- `200 {"ok": true, "chars": 18342}` · `400 bad_request` · `401 unauthorized` · `429 rate_limit`
- New text is used by `/v1/chat` within ~60 seconds.
- Put only public, customer-facing facts here (policies, FAQ, how-to, contacts). No customer data.

## Voice — Vi talks with Flex's voice

A visitor's browser talks to the assistant in real time (mic → Flex → speaker). The API key never reaches the browser:

1. **Your server** (Supabase Edge Function) asks for a one-time ticket:
   ```http
   POST /v1/voice/token
   Authorization: Bearer flex_sk_...
   Content-Type: application/json

   { "language": "az" }
   ```
   → `200 { "token": "...", "expires_in": 120, "url": "wss://<flex-host>/api/live" }` (single use, 2 minutes).

   Supabase Edge Function example (`vi-voice-token`):
   ```ts
   Deno.serve(async (req) => {
     const cors = { "Access-Control-Allow-Origin": "https://viviinn.com", "Access-Control-Allow-Headers": "content-type" };
     if (req.method === "OPTIONS") return new Response(null, { headers: cors });
     const { language = "az" } = await req.json().catch(() => ({}));
     const r = await fetch(`${Deno.env.get("FLEX_BASE_URL")}/v1/voice/token`, {
       method: "POST",
       headers: { Authorization: `Bearer ${Deno.env.get("FLEX_API_KEY")}`, "Content-Type": "application/json" },
       body: JSON.stringify({ language }),
     });
     return new Response(await r.text(), { status: r.status, headers: { ...cors, "Content-Type": "application/json" } });
   });
   ```

2. **The page** loads the client and starts the call on a button click (browsers require a click for the microphone):
   ```html
   <script src="https://<flex-host>/flex-voice.js"></script>
   <script>
     let call = null;
     async function toggleVi() {
       if (call) { call.stop(); call = null; return; }
       FlexVoice.prepare(); // FIRST, before any await — unlocks sound on iPhone (otherwise Vi talks silently)
       const { token, url } = await supabase.functions.invoke("vi-voice-token", { body: { language: "az" } }).then(r => r.data);
       call = FlexVoice.start({
         token, url,
         onState: (s) => console.log("Vi:", s),            // connecting | listening | speaking | error | closed
         onTranscript: (who, text) => console.log(who, text), // live captions (user / assistant)
         onError: (m) => alert(m),
       });
     }
   </script>
   ```

- Vi uses the same assistant profile (name, rules, knowledge base) as `/v1/chat`, spoken briefly and naturally.
- A call lasts up to 10 minutes; up to 20 parallel calls per key (env `V1_VOICE_MAX_PARALLEL`).
- Audio and transcripts are not stored. Test it in Flex: Settings → Admin → API keys → Asistent → "Səslə sına".

## Text-to-speech — `POST /v1/tts`

Turns text into spoken audio (e.g. read Vi's answer aloud on viviinn.com).

```http
POST /v1/tts
Authorization: Bearer <FLEX_API_KEY>
Content-Type: application/json

{"text": "Salam! Qəbələ turu 120 manatdan başlayır.", "lang": "az", "voice": "female"}
```

| Field   | Type   | Rules |
|---------|--------|-------|
| `text`  | string | required, 1–1000 characters |
| `lang`  | string | 2-letter code; `az`, `en`, `tr`, `ru` guaranteed (others auto-detected). Default `az` |
| `voice` | string | `"female"` (default) or `"male"` |

- **200** → body is the MP3 file (`Content-Type: audio/mpeg`, mono, 64 kbit/s). Play it directly: `new Audio(URL.createObjectURL(await res.blob())).play()`.
- **400** `{"error":"bad_request"}` — missing/too long text, bad `lang` or `voice`.
- **401** `{"error":"unauthorized"}` — missing or wrong key.
- **429** `{"error":"rate_limit"}` — more than 60 TTS calls/min per key (env `V1_TTS_RATE_LIMIT_PER_MIN`) or the AI provider's quota is exhausted. Retry after a few seconds.
- **500** `{"error":"server_error"}` — generation failed or took longer than ~4.8 s (env `V1_TTS_DEADLINE_MS`).
- Long text is split into sentences and synthesized in parallel to stay within ~5 s.
- Call it from your **server** (Supabase Edge Function), never from the browser — the key must stay secret.
- Text and audio are not stored or logged. Voices: env `FLEX_TTS_VOICE_FEMALE` (default `Zephyr`, same as Flex live voice), `FLEX_TTS_VOICE_MALE` (default `Charon`); model: `FLEX_MODEL_TTS`.

```ts
// Supabase Edge Function: proxy TTS for the browser
const r = await fetch("https://flex-v2-production.up.railway.app/v1/tts", {
  method: "POST",
  headers: { Authorization: `Bearer ${Deno.env.get("FLEX_API_KEY")}`, "Content-Type": "application/json" },
  body: JSON.stringify({ text, lang: "az", voice: "female" }),
  signal: AbortSignal.timeout(6000),
});
if (!r.ok) return new Response(await r.text(), { status: r.status });
return new Response(r.body, { headers: { "Content-Type": "audio/mpeg" } });
```

## Contact form → Flex admin — `POST /v1/support`

Viviinn's contact form sends each message here (from the SERVER, with the API key — never from the browser).
It lands in Flex → Admin → Müraciətlər → **Viviinn**: Flex writes a private analysis for the owner and a reply draft;
the owner checks it and taps Göndər — the reply e-mail goes out as **Viviinn** (`VIVIINN_EMAIL_FROM`, default
`Viviinn <no-reply@viviinn.com>`; the domain must be verified in Resend).

```http
POST /v1/support
Authorization: Bearer flx_live_…
Content-Type: application/json

{ "email": "guest@mail.com", "name": "Aysel", "message": "Salam, rezervasiyanı ləğv etmək istəyirəm…", "page": "/contact", "language": "az" }
```
`201 {"ok": true, "id": "…"}` · `400 bad_request` (email/message missing) · `401` · `429`. Viviinn still sends its own
"we got your message" e-mail if it wants one. Viviinn's rules (refunds, cancellations…) belong in Flex → Admin → Bilik
(start entries with "Viviinn") so the analysis and replies follow them.

## Example

Replace `FLEX_KEY` with your key:

```bash
curl -sS https://<YOUR-FLEX-DOMAIN>/v1/chat \
  -H "Authorization: Bearer FLEX_KEY" \
  -H "Content-Type: application/json" \
  -d '{"system":"You are Vi, the travel assistant of viviinn.com. Answer briefly and politely.","messages":[{"role":"user","content":"Salam! Bakıda 2 günə nə görə bilərəm?"}],"max_tokens":300}'
```

```json
{"text":"Salam! 2 gün üçün: 1-ci gün İçərişəhər, Qız qalası və Şirvanşahlar sarayı, axşam isə Bulvar. 2-ci gün Heydər Əliyev Mərkəzi, Alov qüllələri və Yanardağ. Xoş səyahət!"}
```

> The response above is illustrative; the answer text differs on every call. To get the exact response from your live server, run `npm run smoke` (section 5). It prints this curl together with the real response it received.

### Supabase Edge Function (Deno)

```ts
const res = await fetch(`${Deno.env.get("FLEX_BASE_URL")}/v1/chat`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${Deno.env.get("FLEX_API_KEY")}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ system, messages, max_tokens: 500 }),
  signal: AbortSignal.timeout(10_000),
});
if (!res.ok) return fallbackAI(); // 400/401/429/500
const { text } = await res.json();
```

Store the key with `supabase secrets set FLEX_API_KEY=flex_sk_...`. Never put it in frontend code.

## 1. API keys

Keys look like `flex_sk_` followed by 43 random characters. Only a SHA-256 hash is stored, so the full key is shown **once**, at creation. Keys are never logged or returned again; the panel shows only a hint such as `flex_sk_AbCd…wXyZ`.

**Admin panel (works from a phone):** open Flex → profile menu → Admin panel → *API açarları*.
- **Create:** enter a name (e.g. `viviinn`), tap *Yeni açar yarat*, then copy the key.
- **Revoke:** tap *Ləğv et*. The key stops working immediately.

**Command line (on the server or locally with the same `DATABASE_URL`):**

```bash
npm run keys -- create viviinn        # prints the new key once
npm run keys -- list                  # id, hint, name, status, last used
npm run keys -- revoke <id|hint|name> # takes effect within 30 s
```

**To rotate a key without downtime:**
1. Create a new key.
2. Run `supabase secrets set FLEX_API_KEY=<new>`.
3. Redeploy the Edge Function.
4. Revoke the old key.

## 2. Privacy

- Messages are **not stored** by the server. `/v1/chat` writes nothing to the database except the key's `last_used_at`.
- Logs contain one JSON line per request with these fields only: time, key id, status, latency and token counts. They never contain the key, message text, emails or phone numbers. Upstream error text is also redacted.
- **Use a Gemini key from a Google Cloud project with billing enabled.** Under Google's terms, prompts and responses on the paid tier are not used to improve Google's products. On the free tier this protection does not apply.

## 3. Language quality

The caller's `system` text comes first and takes priority. Flex then adds fixed rules:
- Reply in the language the instructions request; otherwise, reply in the language of the user's last message.
- Write fluent text in every language, with extra emphasis on az/en/tr/ru.
- When asked to translate, output only the translation.
- Use plain text unless Markdown is requested.

## 4. Deploy 24/7 (Google Cloud Run, recommended)

Cloud Run provides HTTPS automatically. `--min-instances 1` keeps one server always running, so there are no cold starts (a cold start could exceed the 8 s budget).

```bash
# one-time setup
gcloud auth login
gcloud config set project <PROJECT_ID>

# deploy (from the project folder; uses the Dockerfile)
gcloud run deploy flex --source . --region europe-west1 \
  --allow-unauthenticated --min-instances 1 --max-instances 5 \
  --cpu 1 --memory 1Gi --no-cpu-throttling --timeout 600 \
  --set-env-vars "NODE_ENV=production,APP_URL=https://<YOUR-FLEX-DOMAIN>,ADMIN_EMAILS=you@example.com" \
  --set-env-vars "DATABASE_URL=...,GEMINI_API_KEY=...,AUTH_SESSION_SECRET=..."

# fixed custom domain (then add the DNS records it prints)
gcloud beta run domain-mappings create --service flex --domain <YOUR-FLEX-DOMAIN> --region europe-west1
```

`--allow-unauthenticated` only means Google does not block traffic in front of the server. `/v1/chat` is still protected by your `flex_sk_` keys.

## 5. Run, restart, verify

| Task | Command |
|---|---|
| Run locally | `npm install && npm run dev` |
| Run in production | `npm run build && npm start` |
| Restart on Cloud Run | `gcloud run services update flex --region europe-west1 --update-env-vars RESTART=$(date +%s)` |
| View logs | `gcloud run services logs read flex --region europe-west1` |
| Verify the contract | `BASE_URL=https://<YOUR-FLEX-DOMAIN> FLEX_KEY=flex_sk_... npm run smoke` |

`npm run smoke` checks the following, then prints the example curl with the real response:
- `/health`
- 401 for a missing key and for a wrong key
- 400 for each type of bad input
- a 200 answer in under 8 s
- the JSON content type
- answers in English, Turkish and Russian
- an Azerbaijani→English translation
