/**
 * "Personajlarım" (owner 2026-12-22 'insanlar öz şəklini əlavə edib film, reels, video, şəkil düzəldə bilsinlər;
 * şəkillərin altına isimlərini qeyd etsinlər'): a row of the user's own people above the composer in image/video mode.
 * Tap a face to put that person in the next picture/video (or just write their name in the prompt); "+" adds a person
 * (photo + name + consent). The server (`server-cast.ts`) sends the faces to the image model as reference photos.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
import { reportError } from "./lib-errors";
import { useApp, useDismiss } from "./state";
import { IconCheck, IconPlus, IconTrash, IconX } from "./ui-Icons";

/** Most people in one picture/video — Gemini image keeps up to 5 faces consistent (server MAX_REFS). */
export const CAST_PICK_MAX = 5;

export interface CastPerson {
  id: string;
  name: string;
  url: string;
}

// ---- tiny shared store (list + selection), so Chat can read the selection when it sends ----
let people: CastPerson[] | null = null;
let max = 8;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
let selected = new Set<string>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem("flex.castSel") ?? "[]") as string[];
    } catch {
      return [];
    }
  })()
);
const saveSel = () => {
  try {
    localStorage.setItem("flex.castSel", JSON.stringify([...selected]));
  } catch {
    /* private mode */
  }
};

let loading: Promise<void> | null = null;
const justAdded = new Map<string, { p: CastPerson; at: number }>();
export function loadCast(force = false) {
  if (loading && !force) return loading;
  loading = api<{ items: CastPerson[]; max: number }>("/cast")
    .then((r) => {
      // people saved in the last minute stay even if this answer is older than the save (a cached/slow GET)
      const fresh = [...justAdded.values()].filter((x) => Date.now() - x.at < 60_000 && !r.items.some((i) => i.id === x.p.id)).map((x) => x.p);
      people = [...r.items, ...fresh];
      max = r.max;
      // forget picks of people that no longer exist
      selected = new Set([...selected].filter((id) => people!.some((p) => p.id === id)));
      saveSel();
      emit();
    })
    .catch(() => {
      people = people ?? [];
      emit();
    });
  return loading;
}

/** A person the server just saved: shown at once, before (and regardless of) the list reload. */
function addLocal(p: CastPerson) {
  justAdded.set(p.id, { p, at: Date.now() });
  people = [...(people ?? []).filter((x) => x.id !== p.id), p];
  emit();
}

function renameLocal(id: string, name: string) {
  people = (people ?? []).map((x) => (x.id === id ? { ...x, name } : x));
  const j = justAdded.get(id);
  if (j) j.p = { ...j.p, name };
  emit();
}
const CONSENT_KEY = "flex.castConsent";
const consentGiven = () => {
  try {
    return localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    return false;
  }
};

/** Ids of the people picked for the next image/video ([] = the server matches names written in the prompt). */
export function getCastSelection(): string[] {
  return people ? [...selected].filter((id) => people!.some((p) => p.id === id)) : [];
}

function useCast() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const f = () => setTick((x) => x + 1);
    listeners.add(f);
    if (!people) void loadCast();
    return () => void listeners.delete(f);
  }, []);
  return { people: people ?? [], ready: people !== null, selected, max };
}

/** Delete a saved person (photo too) — from the row's × or the sheet's trash button. */
async function removePerson(p: CastPerson, confirmText: string) {
  if (!window.confirm(confirmText.replace("{name}", p.name))) return;
  justAdded.delete(p.id);
  people = (people ?? []).filter((x) => x.id !== p.id);
  selected.delete(p.id);
  selected = new Set(selected);
  saveSel();
  emit();
  await api(`/cast/${p.id}`, { method: "DELETE" }).catch(() => {});
  void loadCast(true);
}

const toggle = (id: string) => {
  if (selected.has(id)) selected.delete(id);
  else {
    if (selected.size >= CAST_PICK_MAX) return false;
    selected.add(id);
  }
  selected = new Set(selected);
  saveSel();
  emit();
  return true;
};

/** Photo → JPEG ≤ 1280 px (small and fast to send; also turns iPhone photos into a format every model reads). */
export async function toJpeg(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error("image"));
      i.src = url;
    });
    const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.88).split(",")[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The row above the composer (image / video mode only). */
export function CastRow({ big = false }: { big?: boolean }) {
  const { t, toast, user } = useApp();
  const { people: list, selected: sel, max: limit } = useCast();
  // DIRECT ADD (owner 2026-12-24 'bu bölmə artıqdı — şəkli seçəndə birbaşa yazı bölməsinə düşsün, Claude-dakı kimi'):
  // '+' opens the phone's photo picker at once (several photos allowed); each photo is saved with a ready name and
  // picked for the next picture/video right away. Consent is asked once per device (system confirm). Tap a name to
  // rename. The old sheet is no longer opened from here.
  const fileRef = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(0);
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    if (!consentGiven()) {
      if (!window.confirm(t("castConsent"))) return;
      try {
        localStorage.setItem(CONSENT_KEY, "1");
      } catch {
        /* private mode — asked again next time */
      }
    }
    const room = Math.max(0, limit - list.length);
    const take = [...files].slice(0, room);
    if (files.length > room) toast(t("castFull"));
    if (!take.length) return;
    const first = String(user?.name ?? "").trim().split(/\s+/)[0];
    setAdding(take.length);
    let n = list.length;
    for (const f of take) {
      try {
        const data = await toJpeg(f);
        const name = n === 0 && first ? first.slice(0, 32) : t("castDefaultName", { n: n + 1 });
        const r = await api<{ item: CastPerson }>("/cast", { body: { name, image: data, mime: "image/jpeg", consent: true } });
        if (!r?.item) throw new Error(t("error"));
        addLocal(r.item);
        if (!selected.has(r.item.id) && selected.size < CAST_PICK_MAX) toggle(r.item.id);
        n++;
      } catch (e) {
        const msg = (e as Error).message || t("castBadPhoto");
        toast(msg);
        reportError(`cast-save: ${msg}`);
      }
      setAdding((x) => Math.max(0, x - 1));
    }
    setAdding(0);
    void loadCast(true);
  };
  const rename = async (p: CastPerson) => {
    const name = window.prompt(t("castRenameHint"), p.name)?.trim().slice(0, 32);
    if (!name || name === p.name) return;
    renameLocal(p.id, name);
    await api(`/cast/${p.id}`, { method: "PATCH", body: { name } }).catch(() => toast(t("error")));
  };
  const row = (
    <div className="cast-row" aria-label={t("castTitle")}>
      <div className="cast-scroll">
        {list.map((p) => (
          <div key={p.id} className="cast-item">
            <button
              type="button"
              className={`cast-chip${sel.has(p.id) ? " on" : ""}`}
              onClick={() => !toggle(p.id) && toast(t("castMax5"))}
              aria-pressed={sel.has(p.id)}
            >
              <span className="cast-face">
                <img src={p.url} alt="" />
                {sel.has(p.id) && (
                  <span className="cast-check">
                    <IconCheck size={11} />
                  </span>
                )}
              </span>
            </button>
            <button type="button" className="cast-name cast-name-btn" onClick={() => void rename(p)}>{p.name}</button>
            <button type="button" className="cast-x" aria-label={t("delete")} onClick={() => void removePerson(p, t("castDeleteConfirm"))}>
              <IconX size={10} />
            </button>
          </div>
        ))}
        {Array.from({ length: adding }, (_, i) => (
          <div key={`a${i}`} className="cast-item">
            <span className="cast-chip"><span className="cast-face cast-loading" /></span>
          </div>
        ))}
        <button type="button" className="cast-chip add" onClick={() => fileRef.current?.click()} aria-label={t("castAdd")}>
          <span className="cast-face">
            <IconPlus size={18} />
          </span>
          <span className="cast-name">{t("castAddPhoto")}</span>
        </button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const f = e.target.files; void add(f).finally(() => { if (fileRef.current) fileRef.current.value = ""; }); }} />
    </div>
  );
  if (!big) return row;
  // Explore: its own block with a title and how many people can be in one video (owner 2026-12-23).
  return (
    <div className="cast-block">
      <div className="cast-block-head">
        <strong>{t("castTitle")}</strong>
        <span className="faint">{t("castPickHint", { n: sel.size, max: CAST_PICK_MAX })}</span>
      </div>
      {row}
    </div>
  );
}

function CastSheet({ onClose }: { onClose: () => void }) {
  const { t, toast, user } = useApp();
  const { people: list, max: limit } = useCast();
  useDismiss(true, onClose);
  // ADD AT ONCE (owner 2026-12-23 'şəkli əlavə edəndə birbaşa əlavə olunsun'): once the consent box has been ticked
  // (remembered on this device) every picked photo is saved right away with a ready name — the first person gets the
  // user's own first name, the next ones 'Personaj N'; tap a name in the list to change it. No separate Save step.
  const [photos, setPhotos] = useState<Array<{ key: string; data: string; preview: string; name: string }>>([]);
  const [agree, setAgree] = useState(consentGiven);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const room = Math.max(0, limit - list.length - photos.length);

  const defaultName = (i: number) => {
    const n = list.length + i;
    const first = String(user?.name ?? "").trim().split(/\s+/)[0];
    if (n === 0 && first) return first.slice(0, 32);
    return t("castDefaultName", { n: n + 1 });
  };
  const upload = async (items: typeof photos) => {
    if (!items.length) return;
    setBusy(true);
    setErr("");
    let done = 0;
    const left: typeof photos = [];
    for (const p of items) {
      if (!p.name.trim()) {
        left.push(p);
        setErr(t("castNameMissing"));
        continue;
      }
      try {
        const r = await api<{ item: CastPerson }>("/cast", { body: { name: p.name.trim(), image: p.data, mime: "image/jpeg", consent: true } });
        if (r?.item) addLocal(r.item); // visible at once, even if the reload below is slow or answered from a cache
        else throw new Error(t("error"));
        done++;
      } catch (e) {
        // a failed photo stays in the list with the reason under it and a Save button to try again
        left.push(p);
        const msg = (e as Error).message || t("error");
        setErr(msg);
        reportError(`cast-save: ${msg}`);
      }
    }
    // keep the rows that are still waiting (merge: photos added while saving stay too)
    setPhotos((cur) => [...left, ...cur.filter((c) => !items.some((i) => i.key === c.key))]);
    setBusy(false);
    void loadCast(true);
    if (done) toast(done > 1 ? t("castSavedN", { n: done }) : t("castSaved"));
  };
  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    const take = [...files].slice(0, room);
    if (files.length > room) toast(t("castFull"));
    const out: typeof photos = [];
    for (const [i, f] of take.entries()) {
      try {
        const data = await toJpeg(f);
        out.push({ key: Math.random().toString(36).slice(2), data, preview: `data:image/jpeg;base64,${data}`, name: defaultName(photos.length + i) });
      } catch {
        toast(t("castBadPhoto"));
      }
    }
    if (!out.length) return;
    if (agree) void upload(out);
    else setPhotos((p) => [...p, ...out]);
  };
  const tick = (on: boolean) => {
    setAgree(on);
    try {
      if (on) localStorage.setItem(CONSENT_KEY, "1");
      else localStorage.removeItem(CONSENT_KEY);
    } catch {
      /* private mode */
    }
    if (on && photos.length) void upload(photos); // photos waiting for the box go in now
  };
  const rename = async (p: CastPerson, name: string) => {
    const n = name.trim().slice(0, 32);
    if (!n || n === p.name) return;
    renameLocal(p.id, n);
    await api(`/cast/${p.id}`, { method: "PATCH", body: { name: n } }).catch((e) => toast((e as Error).message));
  };
  const remove = (p: CastPerson) => removePerson(p, t("castDeleteConfirm"));

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet cast-sheet" role="dialog" aria-modal="true" aria-label={t("castTitle")} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="icon-btn sheet-x" onClick={onClose} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <h3>{t("castTitle")}</h3>
        </div>
        <p className="faint cast-help">{t("castHelp")}</p>

        {list.length > 0 && <p className="faint cast-rename-hint">{t("castRenameHint")}</p>}
        {list.length > 0 && (
          <div className="cast-grid">
            {list.map((p) => (
              <div key={p.id} className="cast-card">
                <img src={p.url} alt="" />
                <input
                  className="cast-name-edit"
                  defaultValue={p.name}
                  maxLength={32}
                  aria-label={t("castNamePh")}
                  onBlur={(e) => void rename(p, e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                />
                <button type="button" className="icon-btn" aria-label={t("delete")} onClick={() => void remove(p)}>
                  <IconTrash size={15} />
                </button>
              </div>
            ))}
          </div>
        )}

        {list.length < limit ? (
          <div className="cast-form" ref={(el) => el && list.length > 0 && el.scrollIntoView({ block: "nearest" })}>
            {list.length > 0 && <strong className="cast-form-title">{t("castAddAnother")}</strong>}
            {photos.map((p) => (
              <div key={p.key} className="cast-new">
                <img src={p.preview} alt="" />
                <input
                  className="cast-input"
                  value={p.name}
                  maxLength={32}
                  placeholder={t("castNamePh")}
                  onChange={(e) => setPhotos((all) => all.map((x) => (x.key === p.key ? { ...x, name: e.target.value } : x)))}
                />
                <button type="button" className="icon-btn" aria-label={t("delete")} onClick={() => setPhotos((all) => all.filter((x) => x.key !== p.key))}>
                  <IconX size={15} />
                </button>
              </div>
            ))}
            {room > 0 && (
              <label className="cast-photo">
                <IconPlus size={22} />
                <span>{photos.length ? t("castAddMore") : t("castPickPhotos")}</span>
                <input type="file" accept="image/*" multiple hidden onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
              </label>
            )}
            {!agree && (
              <label className="cast-agree">
                <input type="checkbox" checked={agree} onChange={(e) => tick(e.target.checked)} />
                <span>{t("castConsent")}</span>
              </label>
            )}
            {busy && <p className="faint cast-saving">{t("castSaving")}</p>}
            {!busy && err && <p className="cast-err">{err}</p>}
            {!busy && agree && photos.length > 0 && (
              <button type="button" className="btn-primary" onClick={() => void upload(photos)}>
                {photos.length > 1 ? t("castSaveN", { n: photos.length }) : t("castSave")}
              </button>
            )}
          </div>
        ) : (
          <p className="faint">{t("castFull")}</p>
        )}
        <p className="faint cast-tip">{t("castTip")}</p>
      </div>
    </div>
  );
}
