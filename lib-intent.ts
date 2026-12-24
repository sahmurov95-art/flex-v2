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

// Songs (2026-12-25): a song word + make/write/sing verb → "music" (Chat asks to confirm before spending credits).
const SONG = new RegExp(`(?<!\\p{L})(mahnı${L}|mahni${L}|şərqi${L}|şarkı${L}|sarki${L}|song${L}|песн${L}|песен${L}|rep mahn${L}|rap song${L}|jingle${L}|lay-lay${L}|laylay${L}|lullaby${L}|колыбельн${L})`, "iu");
const SING = new RegExp(`(?<!\\p{L})(yaz${L}|oxu${L}|bəstələ${L}|söylə${L}|write${L}|sing${L}|compose${L}|напиш${L}|сочин${L}|спой${L}|исполн${L}|besteleyin|bestele${L})`, "iu");
const LYRICS_ONLY = new RegExp(`(?<!\\p{L})(sözlərini|sözləri|söz|lyrics|sözlerini|sözleri|текст)(?!\\p{L})`, "iu");

// Games (2026-12-25): a game word + make/write verb → "game" (Chat asks, then opens the Games section).
const GAME = new RegExp(`(?<!\\p{L})(oyun${L}|game${L}|игр${L})`, "iu");

export function detectMediaIntent(text: string, hasImage = false): "image" | "video" | "music" | "game" | null {
  const s = text.trim();
  if (!s || s.length > 1500 || QUESTION.test(s)) return null;
  if (GAME.test(s) && (MAKE.test(s) || SING.test(s)) && !VIDEO.test(s) && !IMAGE.test(s) && !/(?<!\p{L})(html|css|javascript|python|react|unity|godot)(?!\p{L})/iu.test(s)) return "game";
  if (NOT.test(s)) return null;
  if (SONG.test(s) && (MAKE.test(s) || SING.test(s)) && !VIDEO.test(s) && !(LYRICS_ONLY.test(s) && !/oxu|sing|спой|söyle/iu.test(s))) return "music";
  if (!MAKE.test(s)) return null;
  if (!hasImage && CONVERT.test(s) && !/\s\S+\s\S+\s\S+\s\S+/.test(s)) return null;
  if (VIDEO.test(s)) return "video";
  if (IMAGE.test(s) || DRAW.test(s)) return "image";
  return null;
}
