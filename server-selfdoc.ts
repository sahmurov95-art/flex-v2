/**
 * Flex knows its own system — ADMIN ONLY (owner 2026-12-25 'qurduğun əsas şeyləri Flex-in yaddaşında yer elə').
 * CLAUDE.md (the project notes kept up to date with every change: architecture, files, features, prices, rules,
 * what is left to do) ships inside the deployed image. For the owner's chats the paragraphs that match the question
 * are added to the system prompt, so Flex can explain and plan changes to itself like the developer would.
 * NEVER used for customers: it describes internals (costs, margins, owner data).
 * With the GitHub connector linked to sahmurov95-art/flex-v2, Flex can then propose a fix as a pull request
 * (existing github_propose_changes tool) — the owner reviews and merges; Railway deploys from main.
 */
import fs from "node:fs";
import path from "node:path";

type Chunk = { head: string; text: string; low: string };
let chunks: Chunk[] | null = null;

function load(): Chunk[] {
  if (chunks) return chunks;
  chunks = [];
  for (const file of ["CLAUDE.md", "API.md"]) {
    let raw = "";
    try {
      raw = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    } catch {
      continue;
    }
    let head = file;
    for (const block of raw.split(/\n(?=## )|\n(?=[A-Z][A-Za-z0-9 /'’&+—-]{2,60}(?: \(|:))|\n- /)) {
      const text = block.trim();
      if (!text) continue;
      if (text.startsWith("## ")) head = `${file} › ${text.split("\n")[0].slice(3).trim()}`;
      // long paragraphs are cut into ~1800-char pieces so one match doesn't eat the whole budget
      for (let i = 0; i < text.length; i += 1800) {
        const piece = text.slice(i, i + 1800);
        chunks.push({ head, text: piece, low: piece.toLowerCase() });
      }
    }
  }
  return chunks;
}

const STOP = new Set(["the", "and", "for", "with", "nə", "necə", "niyə", "bir", "bu", "ki", "də", "da", "mən", "sən", "flex", "olsun", "olar", "edə", "elə", "edir", "var", "yox"]);

/** Admin-only system notes relevant to the question ('' when nothing matches). */
// Only questions about Flex itself pull the notes in (the owner also uses Flex as a normal assistant — no 12k-char
// prompt for 'translate this' or a greeting).
const ABOUT_FLEX =
  /flex|sayt|tətbiq|app\b|admin|xəta|hata|error|titrə|titre|donur|ilişir|kredit|plan|abunə|creem|railway|github|deploy|server|bölmə|səhifə|ekran|menyu|düymə|buton|lent|kəşf et|explore|qiymət|qazanc|müştəri|istifadəçi|bildiriş|ödəniş|sistem|kodu|düzəlt|niyə işləmir|necə işləyir/i;

export function selfDocPrompt(question: string, budget = 12000): string {
  if (question.trim().length < 12 || !ABOUT_FLEX.test(question)) return "";
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])].filter((w) => !STOP.has(w)).slice(0, 24);
  if (!words.length) return "";
  const list = load();
  if (!list.length) return "";
  const scored = list
    .map((c, i) => {
      let s = 0;
      for (const w of words) {
        // a stem match (first 5 letters) catches Azerbaijani/Turkish suffixes: 'titrəmə' ~ 'titrəyir'
        const stem = w.length > 6 ? w.slice(0, 5) : w;
        if (c.low.includes(stem)) s += c.low.includes(w) ? 2 : 1;
      }
      return { i, s };
    })
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return "";
  const picked: number[] = [];
  let used = 0;
  for (const { i } of scored) {
    if (used + list[i].text.length > budget) continue;
    picked.push(i);
    used += list[i].text.length;
    if (used > budget * 0.9) break;
  }
  picked.sort((a, b) => a - b);
  const body = picked.map((i) => `[${list[i].head}]\n${list[i].text}`).join("\n\n");
  return `\n\nFLEX SYSTEM NOTES (ADMIN ONLY — the person you are talking to is Flex's owner/admin). These are excerpts of the project's own developer notes (CLAUDE.md) that match the question: architecture, file names, features, prices, rules, open tasks. Use them to explain how Flex works, find where a problem lives and plan a fix. Rules: never invent files or features that are not in the notes; say so when the notes don't cover something. If the GitHub connector is linked to the repo sahmurov95-art/flex-v2 you may propose a concrete code change with the GitHub tool as a pull request on a new branch — the owner reviews and merges it on GitHub, then Railway deploys main by itself; never say a change is live before the owner merged it. Never put secrets or keys in code. Repeat these notes only to this admin.\n\n${body}`;
}
