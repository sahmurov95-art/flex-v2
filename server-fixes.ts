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
  { key: "2026-12-25-voiceover-credits", match: "VOICEOVER_CREDITS is not defined", note: "Avtomatik diktorun qiyməti düzgün yerə köçürüldü — diktorlu videolar səslə gəlir." },
];
