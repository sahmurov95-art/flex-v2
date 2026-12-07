# Flex — project notes (read this first)

Owner: Şərif Şahmurov (sole proprietor, VÖEN 1606189902), Baku. Talks to Claude in Azerbaijani — reply in Azerbaijani, short, mobile-friendly (iPhone 16 Pro Max).
Flex is a global AI assistant (like Claude/ChatGPT). It also powers "Vi" on viviinn.com through the `/v1` API (see API.md).

## Where things live
- Repo: `sahmurov95-art/flex-v2`. Push to `main` → Railway auto-deploys.
- Live: https://flexmind.app (custom domain on Railway, region US East). Old: https://flex-v2-production.up.railway.app
- Mail: support@flexmind.app and info@flexmind.app forward to the owner's Gmail (works).
- Admin account: sahmurov95@gmail.com. WhatsApp contact on the site: +994 55 222 16 86 (owner's personal; NOT viviinn's number).
- Secrets live ONLY in Railway → Variables. Never put keys in code, commits or chat. See env-example.txt for variable names.

## Stack
- Node 22 + Express + TypeScript run with tsx (`server-index.ts`). Flat file layout: `server-*.ts`, `ui-*.tsx`, `lib-*.ts`, `styles.css`, `index.html`, `main.tsx`, `App.tsx`, `state.tsx`.
- Vite/React 19 client, plain CSS. Postgres (Railway); migrations are the SQL string in `server-db.ts` (run on boot).
- Dockerfile: node:22-slim + ffmpeg, `npm install` (no lockfile).

## AI engines
- Chat: Google Gemini via `@google/genai` (`server-ai.ts`). Flex Flash = `gemini-4-hydrogen`, Flex Pro = `gemini-4-neon` (env FLEX_MODEL_FLASH / FLEX_MODEL_PRO override), fallbacks gemini-3.8-flash → gemini-3.5-flash.
- Partner chat (`server-providers.ts`): Claude Sonnet / Claude Opus (ANTHROPIC_API_KEY) and GPT (OPENAI_API_KEY). OFF until key is set AND Admin → Engines switch is on. Paid plans only, no tools, falls back to Gemini.
- Images: Gemini + fal.ai (Flux). Video: Gemini Veo, Runway gen4.5 (RUNWAY_API_KEY, default engine when set), fal.ai Seedance.
- Voice (Gemini Live, camera/screen share with `point_at` markers), TTS (`/v1/tts` for viviinn).
- Flex does not train models. "Memory" = up to 40 facts per user in DB, injected into the prompt.

## Product features (done)
Chat with effort levels, model sheet, answer versions, KaTeX/Mermaid, Python analysis, Word/PDF/Excel/PowerPoint files, projects (files as context), share links, archive, data export, memory, scheduled tasks + web push, Google/Notion/GitHub connectors (GitHub Plus/Pro), onboarding, admin command center (Bu gün, payments hub "Ödənişlər", costs, inbox, plans, users), landing page + legal (terms, privacy, refund), signup abuse limits.
Chat header: usage ring + usage sheet (`/api/billing/usage`), "Files in this chat" sheet with zip download, ⋯ menu (new, pin, find, outline, share, rename, project, archive, delete) — `ui-ChatTools.tsx`.
Performance: streamed tokens batched per frame, memoised messages, lazy-loaded screens, cached profile for instant launch.

## Pricing
Credits: image 3, Cinema video 150 / 5 s, Runway 40 / 5 s (×2 for 10 s). Plans: Free 40 msgs/day; paid 500 and 2000/day. Payments via Paddle (Merchant of Record).

## Known gotchas
- iOS 26 home-screen bug: keep `apple-mobile-web-app-status-bar-style` = `default` (opaque). Translucent leaves an unpaintable bottom strip. Changing it needs the icon re-added.
- Never call React hooks after an early return (caused the Asistent black screen).
- DOMPurify drops attribute values containing `-->` → URI-encode `data-*` payloads (mermaid, flexfile).
- Swipe-back gesture: add horizontally scrolling containers to `IGNORE` in `lib-swipe.ts`.

## Still to do (owner)
1. Google Cloud billing (card + 2FA) — Gemini is on free-tier quota.
2. Railway: move from Trial to Hobby before ~31 Dec.
3. Paddle: verify flexmind.app, create remaining price IDs, sandbox test.
4. Google OAuth: add flexmind.app redirect/origin. GitHub OAuth already moved to flexmind.app. Check any base-URL variable in Railway.
5. VÖEN activity code 62.01; USD bank account.
6. Optional: ANTHROPIC_API_KEY / OPENAI_API_KEY, RUNWAY_API_KEY, Notion keys, Apple ($99) / Google Play ($25).

## Ideas queued (code)
Sound effects with selectable packs (Web Audio, no files); "Upgrade" button in sidebar; image/video entry in menu; Turkish UI text check (default language must be Azerbaijani); team plan; crypto payments; native apps.

## Changelog
- 2026-12-02: speed work, iOS launch/bottom-gap fixes, lively UI, chat header tools, partner models.
- 2026-12-07: domain flexmind.app connected, support@/info@ mail forwarding working, CLAUDE.md added.
