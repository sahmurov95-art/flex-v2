# Flex — v1.0

Söhbət, şəkil, video və səsli rejimi olan süni intellekt köməkçisi.
Frontend: React + Vite. Backend: Node.js + Express. Baza: Postgres (Supabase). Model: Gemini.

## 1. Telefondan yükləmə və işə salma

Bütün fayllar **bir qovluqdadır**, alt qovluq yoxdur. Ona görə telefondan yükləyəndə heç nə itmir.

1. GitHub-da **yeni boş repo** yarat (məsələn, `flex-v2`). Köhnə repo-nu istifadə etmə, çünki oradakı köhnə fayllar build-i qırır.
2. Repo-da **Add file → Upload files** seç, sonra ZIP-dən açılan qovluğa keç, **bütün faylları seç** (47 fayl) və **Commit changes** bas.
3. Railway-də **New Project → Deploy from GitHub repo → flex-v2** seç. Railway `Dockerfile`-ı özü tapır.
4. Railway-də **Variables** bölməsinə `env-example.txt` faylındakı dəyərləri yaz və `NODE_ENV=production` əlavə et.
5. **Settings → Networking → Generate Domain** HTTPS ünvan verir. Həmin ünvanı `APP_URL` dəyişəninə yaz.

Kompüterdən işə salmaq üçün: `npm install`, sonra `npm run dev` (ünvan: `http://localhost:3000`).

## 2. Fayllar

| Ön söz | Nədir |
|---|---|
| `server-*.ts` | backend: giriş, chat, şəkil/video, səs, admin, `/v1` API |
| `ui-*.tsx` | interfeys komponentləri |
| `lib-*.ts` | API klienti, markdown, səs, dillər |
| `App.tsx`, `state.tsx`, `main.tsx`, `styles.css`, `index.html` | tətbiqin əsası və dizayn |
| `scripts-keys.ts`, `scripts-smoke.ts` | API açarları və yoxlama |
| `*.png`, `favicon.svg`, `manifest.webmanifest` | ikonlar (telefonda ana ekran üçün) |

API sənədi: [API.md](API.md). Telefona əlavə etmək üçün Safari-də saytı aç və Paylaş → Ana ekrana əlavə et.

## 3. Köhnə versiya ilə müqayisədə nə düzəldildi

| Problem | İndi |
|---|---|
| Chat/şəkil/video/səs girişsiz işləyirdi | Hamısı giriş tələb edir, ban edilmiş istifadəçi bloklanır |
| Kreditlər çıxılmırdı | Şəkil və video krediti atomik çıxılır, xəta olanda geri qaytarılır |
| Google girişində `postMessage("*")` boşluğu | Redirect axını; iPhone-da ana ekran tətbiqində də işləyir |
| Məlumatlar JSON faylda idi və restartda silinirdi | Postgres (Supabase) |
| Admin paneldə saxta istifadəçilər və statistika | Yalnız real məlumat |
| Video sorğusu 5 dəqiqə açıq qalırdı, standart 4K idi | Fon işi + yoxlama (polling), standart 1080p |
| Şəkillər base64 kimi göndərilirdi | `/api/media/:id` linki ilə, keşlənən formada |
| Rate limit yox idi | Chat: 30/dəq, media: 10/dəq, giriş: 20/15 dəq |
| Admin e-poçtu kodun içində idi | `ADMIN_EMAILS` mühit dəyişəni |
| İstifadəçilər öz API açarını göndərirdi | Açarlar yalnız serverdədir |

## 4. Növbəti addımlar (v1.1)
- Medianı Postgres-dən Supabase Storage / S3-ə köçürmək (çoxlu video olanda vacibdir)
- Bir neçə server nüsxəsi üçün rate limit və video növbəsini Redis-ə keçirmək
- Kredit almaq üçün ödəniş (Stripe / yerli bank)
- Söhbət başlığını model ilə avtomatik yaratmaq
