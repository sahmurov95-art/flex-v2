/**
 * One definition of "phone-style layout" for the whole app (owner 2026-12-22 'planşet yarımçıqdı — telefonda nə varsa
 * planşetdə də olsun'). Phones AND tablets in portrait (touch screens up to 1100 px wide: iPad mini/Air/Pro portrait)
 * get the phone layout: menu slides over the chat, swipe gestures, pull-down sheets, share sheet. Wider touch screens
 * (iPad landscape) and computers keep the side-by-side layout. styles.css uses the same query (COMPACT_MQ).
 */
export const COMPACT_MQ = "(max-width: 820px), (pointer: coarse) and (max-width: 1100px)";
export const isCompact = () => typeof matchMedia !== "undefined" && matchMedia(COMPACT_MQ).matches;
/** iPhone, iPod and iPad — iPadOS Safari calls itself "Macintosh", so touch points give it away. */
export const isIOS = () =>
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
