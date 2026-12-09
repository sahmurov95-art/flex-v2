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
- Partner chat (`server-providers.ts`): Claude Fable 5.2 (Pro plan only, `proOnly`), Opus 5.5, Sonnet 5.5, Haiku 5.5 (ANTHROPIC_API_KEY; prices in Xərclər: Fable $8/$40, Opus $4/$20, Sonnet $2/$10, Haiku $0.1/$0.5 per 1M) and GPT (OPENAI_API_KEY). OFF until key is set AND Admin → Engines switch is on. Paid plans only, no tools, falls back to Gemini.
- Images: Gemini + fal.ai (Flux). Video: Gemini Veo, Runway gen4.5 (RUNWAY_API_KEY, default engine when set), fal.ai Seedance.
- Voice (Gemini Live, camera/screen share with `point_at` markers; 8 selectable voices `LIVE_VOICES`/`VOICES` (shown as Mia, Nora, Lily, Ella, Leo, Adam, Max, Noah — `name` in lib-voice; the provider id stays internal), plasma-ball orb `ui-ElectricOrb.tsx` reacting to loudness; hands-free voice change: Live tool `set_voice` → server reconnects Gemini Live with the new voice + last 12 transcript lines, sends {type:'voice'} so the app saves it; `gen` counter ignores the old session's callbacks), TTS (`/v1/tts` for viviinn).
- Identity (`IDENTITY_RULES` in server-ai.ts, used by chat, voice, tasks — not by /v1 Vi): "founded in 2026 in Baku by Sharif Shahmurov (az: Şərif Şahmurov)" + mission — owner-approved exact text (2026-12-08): az "Flex 2026-cı ildə Bakıda Şərif Şahmurov tərəfindən qurulub. Məqsəd … bir sürətli və sadə platformada birləşdirməkdir." / en "Flex was founded in 2026 in Baku, Azerbaijan, by Sharif Shahmurov — to bring the world's most powerful AI tools … for everyone." Same text in About page and lib-seo, in the user's language; never invent company details; if asked about the tech, honestly mention partner models incl. Gemini.
- Travel partner: IDENTITY_RULES 'TRAVEL' line → for hotel/flight/tour questions Flex first recommends viviinn.com as its partner (once per chat, no invented prices or "cheapest" claims), then answers normally. Viviinn details go in Admin → Bilik.
- Flex does not train models. "Memory" = up to 40 facts per user in DB, injected into the prompt.
- Knowledge base (`server-knowledge.ts`, Admin → Bilik `ui-Knowledge.tsx`, /api/knowledge): (1) opt-in "Help improve Flex" (users.improve_opt_in, OFF by default, Settings → Privacy) → 👍 answers saved to training_examples WITHOUT user id, PII scrubbed (`scrub`), JSONL export for a future own model; (2) admin knowledge (table knowledge) searched per chat (`knowledgePrompt`, Postgres 'simple' FTS with prefix match) and injected into the system prompt; (3) facts auto-extracted from opted-in 👍 land as status 'pending' — used only after the owner approves. Never share one user's data with others without review. Privacy policy describes this; keep it in sync.

## Product features (done)
Chat with effort levels, model sheet, answer versions, KaTeX/Mermaid, Python analysis, Word/PDF/Excel/PowerPoint files, projects (files as context), share links, archive, data export, memory, scheduled tasks + web push, Google/Notion/GitHub connectors (GitHub Plus/Pro), onboarding, admin command center (Bu gün, payments hub "Ödənişlər", costs, inbox, plans, users), landing page + legal (terms, privacy, refund), signup abuse limits.
Claude-level touches (`lib-ux.ts`): temporary chat (ghost button on a new chat → conversations.temporary, hidden from the list, no memory, deleted after 24 h), read aloud (phone's speechSynthesis, free), long-press message menu on phones (copy/read/share/retry/select text — text is unselectable on touch until "Select text"), select text → "Ask Flex" quote into the composer, answer styles (model sheet → Üslub; `style` sent with chat → STYLE_RULES in server-chat), offline bar, text size (Settings → Appearance, html[data-text]: phones scale all text via text-size-adjust 90/115%, computers the chat text), shortcuts dialog ⌘/Ctrl+/ (+ ⌘⇧O new, ⌘K search, ⌘⇧S sidebar, ⌘⇧C copy last, Esc stop), haptic tick when an answer finishes.
Chat header: usage ring + usage sheet (`/api/billing/usage`), "Files in this chat" sheet with zip download, ⋯ menu (new, pin, find, outline, share, rename, project, archive, delete) — `ui-ChatTools.tsx`.
Performance: Landing/Auth/Chat are lazy chunks (App.tsx preloads Chat when a token exists, Landing+Auth when not) so first-time visitors don't download markdown/highlight/legal (landing JS 732K→447K raw); `LEGAL` contact info lives in tiny `lib-brand.ts`. Streamed tokens batched per frame, memoised messages, lazy-loaded screens (warmed on idle in App.tsx), cached profile for instant launch.
Accounts: sign in with Google, Apple (APPLE_* env), GitHub (GITHUB_CLIENT_*), magic e-mail link, or password; forgot password + e-mail confirmation (`server-email.ts`, Resend; RESEND_API_KEY). Reset bumps `users.session_version` (signs out other devices).
Sidebar: Create image / Create video shortcuts (`#/?mode=image|video`), Library, All files (`#/files`, `AllFilesPage` in ui-ChatTools + GET /api/files: docs, code, uploads from every chat), Tasks (→ settings/tasks), Upgrade button; chat list has "Seç" multi-select (bulk archive/delete) and project badges; account menu has plan chip, language picker, Help & support, Install app card (hidden in standalone/iOS app), About/Terms/Privacy links. UI: ice-glass buttons (CSS vars --ice-*), swipe-down to close sheets + haptics (`lib-gestures.ts`), chat skeleton, theme cross-fade, ice toasts, welcome aurora, focus rings. Sounds: `lib-sound.ts` (Web Audio packs) + Settings → Görünüş.
Language: like Claude — follows the device/browser language (`detectLang`, navigator.languages order); Settings picker has "Auto (device language)" + alphabetical list (`SORTED_LANGUAGES`). A manual pick is saved in `flex.lang`.
SEO: `lib-seo.ts` JSON-LD (Organization + SoftwareApplication + WebSite) injected into index.html at `<!--SEO-->` and into /about; `/llms.txt`; IndexNow (key file /70c0c5c8c0050346a1994371c32fe18c.txt, public pages pinged 60 s after each prod boot → Bing/Yandex without a Webmaster login); Google Search Console verified + sitemap submitted 2026-12-08; About page = LEGAL_DOCS id "about" (footer link). Landing: 4 core capability cards + Text/Image/Video/Code modes. Keep landing/SEO claims true: video max 1080p, no layers, no video editing.
Compliance/branding: AI images get IPTC/XMP "trainedAlgorithmicMedia" metadata on save (`lib-aimark.ts`, PNG iTXt / JPEG APP1); privacy policy has a GDPR section and lists every processor (keep it in sync when adding a provider). Share image `og-image.png` (1200×630, in ROOT_ASSETS). Unknown paths get a real 404 page (`NOT_FOUND_HTML`); SPA paths are only `/` and `/s/<id>`.
Growth/ops (`server-growth.ts`): welcome mail ~10 min after sign-up in users.lang (client POSTs /api/auth/lang); anonymous visitor hashes (table visits, daily salt, 60 days) + Admin → Bu gün 14-day chart; backup gz (accounts/plans/payments/teams/settings/finance, no chats/passwords) via Admin button and e-mailed to ADMIN_EMAILS nightly ~03:00 Baku; video posters GET /api/media/:id/poster (ffmpeg, cached in media_posters).
Library (`#/library`, `ui-Library.tsx`, GET `/api/library`): all images/videos Flex made for the user, filter tabs, full-screen viewer (swipe left/right = next/prev, swipe down = close, arrows/Esc on desktop; `.lib-viewer` is in the swipe IGNORE list). Opened by swiping left in a chat or from the sidebar.
Launch prep: Google connector hidden from non-admins until Admin → Mühərriklər → googleConnectors is on (after Google verification); support form sends an auto-reply mail (server-support.ts RECEIVED); Admin → Tərcümələr re-translates a language (POST /api/i18n/admin/reset); GET /api/status checks DB for uptime monitors (UptimeRobot keyword "ok").
Admin → Xidmətlər (`server-services.ts` SERVICES registry + `ui-Services.tsx`, GET /api/admin/services): every outside service with purpose, on/off (env checks only, no secrets), cost (from Xərclər subscriptions via costId) and autopay need (required / topup / none). Add new providers to SERVICES.
Errors: `server-errors.ts` + `lib-errors.ts` → table error_reports, Admin → Xətalar, push to admin on new error kinds.
Teams: `server-teams.ts` / `ui-Teams.tsx`. Admin creates team (invoice-paid), owner invites by link `#/join/<token>`, members get plan with plan_period='team'.
Local cards (AZN): `server-gateways.ts` — Epoint (EPOINT_PUBLIC_KEY/PRIVATE_KEY, signed sha1 callbacks) and Payriff (PAYRIFF_SECRET_KEY, callback re-checked via GET order). One flow: POST /api/billing/pay → hosted page (Visa/Mastercard, Apple/Google Pay if enabled on the merchant) → callback → `fulfilPurchase` (shared with crypto). Table gateway_orders. Plans page shows "🇦🇿 Kart (₼)" when a key is set.
Crypto (DORMANT — owner decided 2026-12-08: no crypto; NOWPayments doesn't onboard Azerbaijan; removed from legal docs and Xidmətlər; don't re-enable without updating them): `server-crypto.ts` NOWPayments invoices + signed IPN (NOWPAYMENTS_API_KEY, NOWPAYMENTS_IPN_SECRET); card/crypto switch on plans page.
Finance: `server-finance.ts` / `ui-Finance.tsx` → Admin → Maliyyə: income (Paddle earnings/fee/tax captured from webhook, crypto), AI costs, paid subscriptions, manual entries (finance_entries), simplified tax estimate (rate/DSMF/USD-AZN editable in settings key 'finance', default 2%, 1.7), profit, CSV export.
Native apps: `native/` Capacitor shell loading flexmind.app (UA "FlexApp"); `lib-native.ts` hides purchases inside the iOS app (App Store 3.1.1).

## Pricing
Credits: image 3, Cinema video 150 / 5 s, Runway 40 / 5 s (×2 for 10 s). Plans: Free 40 msgs/day; paid 500 and 2000/day. Card payments worldwide via **Creem** (Merchant of Record, `server-creem.ts`; CREEM_API_KEY + CREEM_WEBHOOK_SECRET; webhook /api/billing/webhook/creem; Creem product IDs prod_… go in Admin → Planlar). Creem rules for AI generation (in `server-creem.ts`): every image/video request first calls Creem moderation `POST /v1/moderation/prompt` (fail closed, flag = deny), then `spendGeneration` debits the user's Creem "generation" wallet (users.creem_wallet_id, cached balance users.creem_credits) with the moderation id, falling back to local users.credits (free/admin/Epoint); refunds go back the same way. Creem delivers purchased credits itself (product Delivery → AI generation credits) — never add local credits for Creem orders; `credits.granted` webhook refreshes the cache. Shown credits = credits + creem_credits. Paddle REJECTED Flex on 2026-12-08 (no AI/chatbot products) — its code stays dormant. Local AZN: Epoint/Payriff.

## Known gotchas
- iOS 26 home-screen bug: keep `apple-mobile-web-app-status-bar-style` = `default` (opaque). Translucent leaves an unpaintable bottom strip. Changing it needs the icon re-added.
- iPhone picks the launch image by the PHONE's light/dark mode; index.html inline script + `applyTheme` rewrite all apple-touch-startup-image hrefs to Flex's chosen theme, AND set cookie `flex_theme`; the server rewrites the splash hrefs in index.html from that cookie (iOS reads the served HTML when the icon is added). Fix needs: open flexmind.app in Safari once, then re-add the icon.
- Voice volume: UI sounds set Safari's page audioSession to "ambient" (quiet, silent-switch muted). VoiceSession switches it to "auto" for the call and back after, and plays Flex through a slow gentle compressor (-20 dB, 2.5:1, 30 ms/600 ms — fast settings made it "breathe") + 2.6× gain + limiter (-1.5 dB), starts each reply 180 ms ahead (jitter cushion), and lifts quiet mic speech with a soft AGC (up to 4×, `inGain`) (echo cancellation makes phones play quieter and pump). Android plays calls on the CALL volume — press volume-up during voice.
- Never call React hooks after an early return (caused the Asistent black screen).
- DOMPurify drops attribute values containing `-->` → URI-encode `data-*` payloads (mermaid, flexfile).
- Swipe nav (`lib-swipe.ts` + App `parentOf`/`fwdStack`): right = back on every non-chat screen (in a chat it opens the sidebar), left = forward. Add horizontally scrolling containers to `IGNORE`.
- Phone browsers can't share their screen live (no getDisplayMedia on iOS/Android). Voice mode has a "send screenshot" button instead (`VoiceSession.sendImage`). Real live phone-screen sharing needs the native app (ReplayKit / MediaProjection).

## Still to do (owner)
1. Google Cloud billing — account created, needs a $30 prepayment to activate (owner postponed all payments on 2026-12-07). Gemini stays on free-tier quota until then.
2. Railway: move from Trial to Hobby before ~31 Dec.
3. Creem (Paddle rejected AI): sign up at creem.io, KYC, create products (Plus/Pro month+year, packs), put prod_ IDs in Admin → Planlar, keys + webhook in Railway, test mode first.
4. Google OAuth: DONE 2026-12-07 — client "Flex" in Google Cloud project "My Project 51916", consent screen In production (no logo, basic scopes; logo later needs Search Console domain verification). Drive/Gmail/Calendar connector scopes are sensitive → need Google verification before public use.
5. VÖEN activity code 62.01; USD bank account.
6. Railway APP_URL=https://flexmind.app, GOOGLE_CLIENT_ID/SECRET: set 2026-12-07.
7. Resend: flexmind.app added 2026-12-07 via Cloudflare auto-configure (send/rsend CNAME DNS-only, DKIM, DMARC; receiving OFF so Cloudflare Email Routing MX stays). RESEND_API_KEY added to Railway 2026-12-07 (key name "Flex", sending only). Test magic link once domain shows Verified. Same Resend account as viviinn, separate key.
8. Epoint or Payriff merchant contract → put keys in Railway (see env-example) and set the result URL in the Epoint cabinet; enter the contract fee % in Maliyyə settings.
9. Optional: ANTHROPIC_API_KEY / OPENAI_API_KEY, RUNWAY_API_KEY, Notion keys, Apple ($99) / Google Play ($25) then build `native/`.

## Ideas queued (code)
Native push (APNs/FCM); Paddle self-serve team checkout.

## Changelog
- 2026-12-02: speed work, iOS launch/bottom-gap fixes, lively UI, chat header tools, partner models.
- 2026-12-07: domain flexmind.app connected, support@/info@ mail forwarding working, CLAUDE.md added. Password reset/e-mail confirm, sidebar shortcuts + upgrade, sounds, Azerbaijani default, error tracking, team plan, crypto payments, native app shell.
- 2026-12-07 (later): swipe back/forward on all screens; voice-mode screenshot button (Flex sees it and points at it).
- 2026-12-07 (night): Library screen (swipe left in a chat), language follows the device like Claude.
- 2026-12-08: landing restructured (4 core capabilities, modes), About page + JSON-LD + llms.txt, workspace switch in composer, Epoint/Payriff gateway layer, smoother swipes, tidier Library.
- 2026-12-08 (later): IndexNow, privacy processors + GDPR section, AI-image metadata marking, share image, 404 page, light-theme check.
- 2026-12-08 (night): welcome e-mail, visitor stats, nightly backups, video posters.
- 2026-12-08: owner preferred the earlier app look → removed the composer mode row, restored glass blur on top buttons, removed screen fade.
- 2026-12-08 (afternoon): Library viewer swipes; sidebar: all files, tasks, multi-select, project badges, plan chip, language, help, install, legal links.
- 2026-12-08 (evening): launch prep — Google connector gate, support auto-reply, translation rules + reset, /api/status, splash cookie, library skeleton fix.
- 2026-12-08 (late): Paddle rejected Flex → Creem integration (checkout, signed webhook, renewals via subscription.paid, customer portal link), legal/pricing/services/finance switched to Creem.
- 2026-12-08 (night): Creem review fixes — prompt moderation on all image/video generation, Creem Customer Credits wallet (debit with moderation id, refund on failure).
- 2026-12-09: instant chats/library (device cache + idle prefetch), calmer answer reveal, louder voice, voice display names, knowledge base (opt-in training set, admin knowledge, reviewed auto-learned facts).
- 2026-12-09 (evening): temporary chats, read aloud, long-press menu, ask-about-selection, answer styles, offline bar, text size, shortcuts dialog, haptics; fixed user-message copy bug.
- 2026-12-09 (night): faster first visit (lazy landing/auth/chat), ghost button in the top bar, voice change by voice command.
- 2026-12-09 (late night): Vi voice fixes in flex-voice.js (tap-unlocked playback context + separate mic context), voice output leveling, viviinn travel recommendation, calm motion (no 'pop' on active states), admin tabs gliding pill + sliding content, app-wide text size on phones.
