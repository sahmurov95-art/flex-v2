/**
 * "Flex picks the function itself" (owner 2026-12-22): a plain chat message that clearly asks for a picture or a video
 * is sent to image / video generation. Needs BOTH a media word and a make-verb (az / tr / en / ru), and nothing that
 * points to code or a website — so questions about images, or "write about a photo", stay in chat.
 */
const L = "\\p{L}*";
const VIDEO = new RegExp(`(?<!\\p{L})(video${L}|видео${L}|klip${L}|clip${L}|animasiya${L}|animation${L}|ролик${L}|reels?)`, "iu");
const IMAGE = new RegExp(
  `(?<!\\p{L})(şəkil${L}|şəkl${L}|rəsm${L}|foto${L}|görsel${L}|resim${L}|fotoğraf${L}|image${L}|picture${L}|photo${L}|illustration${L}|poster${L}|logo${L}|wallpaper${L}|avatar${L}|картин${L}|изображен${L}|рисун${L}|логотип${L}|постер${L})`,
  "iu"
);
const MAKE = new RegExp(
  `(?<!\\p{L})(çək${L}|yarat${L}|düzəlt${L}|hazırla${L}|çiz${L}|oluştur${L}|yap${L}|üret${L}|draw${L}|generate${L}|create${L}|make${L}|design${L}|render${L}|paint${L}|film${L}|shoot${L}|animate${L}|нарису${L}|сгенерир${L}|созда${L}|сделай${L}|сними${L}|çevir${L}|turn into|convert)`,
  "iu"
);
const NOT = new RegExp(`(?<!\\p{L})(kod${L}|code${L}|html|css|python|javascript|react|sayt${L}|website${L}|web site${L}|landing|app${L}|tətbiq${L}|сайт${L}|код${L}|excel|word|pdf|cədvəl${L}|table)`, "iu");
// Questions about images ("how do I make a photo…", "necə çəkim") stay in chat.
const QUESTION = new RegExp(`(?<!\\p{L})(necə|nece|niyə|how to|how do|nasıl|как|почему|what is|nədir)(?!\\p{L})`, "iu");

// Verbs that mean "draw a picture" on their own.
const DRAW = new RegExp(`(?<!\\p{L})(çiz${L}|draw${L}|paint${L}|нарису${L})`, "iu");
// "Turn this into a video" only makes sense with a photo attached.
const CONVERT = new RegExp(`(?<!\\p{L})(çevir${L}|turn into|convert${L}|превра${L})`, "iu");

export function detectMediaIntent(text: string, hasImage = false): "image" | "video" | null {
  const s = text.trim();
  if (!s || s.length > 1500 || NOT.test(s) || QUESTION.test(s) || !MAKE.test(s)) return null;
  if (!hasImage && CONVERT.test(s) && !/\s\S+\s\S+\s\S+\s\S+/.test(s)) return null;
  if (VIDEO.test(s)) return "video";
  if (IMAGE.test(s) || DRAW.test(s)) return "image";
  return null;
}
