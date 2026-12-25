/**
 * FIXED ERRORS (owner 2026-12-25 'xəta düzələndə avtomatik yaşıl işarə olsun').
 * When a bug behind an Admin → Xətalar entry is fixed in code, add ONE line here in the same commit:
 *   key   — unique, never reused (date + short name)
 *   match — a piece of the error message (case-insensitive, plain text, not a regex)
 *   note  — short Azerbaijani note shown under the green ✓ 'Düzəldi'
 * On the next deploy every OPEN error whose message contains `match` (seen before this boot) turns green.
 * Each key runs once (settings 'error_fixes'), so if the error comes back later it stays open as 'Yenidən çıxdı'.
 */
export const ERROR_FIXES: { key: string; match: string; note: string }[] = [
  { key: "2026-12-25-tts-retries", match: "speechConfig", note: "Diktor/səsli oxu: əsas TTS modeli qısa xətada 3 dəfə yenidən yoxlanır, hər modelin öz səbəbi Xətalarda görünür." },
  { key: "2026-12-25-voiceover-credits", match: "VOICEOVER_CREDITS is not defined", note: "Avtomatik diktorun qiyməti düzgün yerə köçürüldü — diktorlu videolar səslə gəlir." },
  { key: "2026-12-25-disk-full", match: "No space left on device", note: "Şəkil/videolar ayrıca fayl anbarına köçürüldü, baza böyüdüldü və 75 %-də xəbərdarlıq qoyuldu." },
  { key: "2026-12-25-rewards-done", match: "column v.done does not exist", note: "Baxış mükafatı sorğusu düzgün sütuna (completed) keçirildi." },
  { key: "2026-12-25-cast-map", match: "reading 'map')", note: "Personajlarım siyahısı bazadan düzgün oxunur." },
  { key: "2026-12-25-cast-length", match: "castRefs", note: "Personajlarım siyahısı bazadan düzgün oxunur." },
  { key: "2026-12-25-tts-speechconfig", match: "speechConfig", note: "Səsli oxu düzgün TTS modelinə keçir (TTS olmayan model növbəti ilə əvəzlənir)." },
  { key: "2026-12-25-google-prepay", match: "prepayment credits are depleted", note: "Google Gemini balansı dolduruldu, avtomatik artırma açıqdır." },
  { key: "2026-12-25-google-free-tier", match: "Free Tier", note: "Google hesabı ödənişli plana keçdi — pulsuz limit artıq yoxdur." },
  { key: "2026-12-25-telegram-no-media", match: "telegram-media: no media", note: "Telegram şəkli saxlanılan mesajdan (media_url) düzgün götürür." },
  { key: "2026-12-25-chunk-import", match: "dynamically imported module", note: "Yeniləmədən sonra köhnə fayl tapılmayanda proqram özü təzələnir (bunlar artıq qeydə alınmır)." },
  { key: "2026-12-25-module-script", match: "Importing a module script failed", note: "Yeniləmədən sonra köhnə fayl tapılmayanda proqram özü təzələnir (bunlar artıq qeydə alınmır)." },
  { key: "2026-12-25-script-error", match: "Script error", note: "Brauzer əlavələrinin səs-küyü — artıq qeydə alınmır." },
  { key: "2026-12-25-content-refusal", match: "prohibited content", note: "Xəta deyil: model istifadəçinin promptunu təhlükəsizlik qaydasına görə rədd edib, kreditlər qaytarılır. Artıq qeydə alınmır." },
  { key: "2026-12-25-content-refusal-fal", match: "content_policy_violation", note: "Xəta deyil: model istifadəçinin promptunu təhlükəsizlik qaydasına görə rədd edib, kreditlər qaytarılır. Artıq qeydə alınmır." },
  { key: "2026-12-25-invalid-state", match: "InvalidStateError", note: "iPhone-da səs rejimi dəyişəndə çıxan xəta — bütün dəyişikliklər indi qorunan bir funksiyadan keçir." },
  { key: "2026-12-25-cast-length-msg", match: "(reading 'length')", note: "Personajlarım siyahısı bazadan düzgün oxunur (castRefs)." },
  { key: "2026-12-25-lite-ffprobe", match: "lent-yüngül: ffprobe", note: "Disk dolu olanda yarımçıq yazılmış video faylı: indi belə fayl üçün orijinal oynayır və bir daha yoxlanmır." },
];
