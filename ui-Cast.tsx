/**
 * "Personajlarım" (owner 2026-12-22 'insanlar öz şəklini əlavə edib film, reels, video, şəkil düzəldə bilsinlər;
 * şəkillərin altına isimlərini qeyd etsinlər'): a row of the user's own people above the composer in image/video mode.
 * Tap a face to put that person in the next picture/video (or just write their name in the prompt); "+" adds a person
 * (photo + name + consent). The server (`server-cast.ts`) sends the faces to the image model as reference photos.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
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
export function loadCast(force = false) {
  if (loading && !force) return loading;
  loading = api<{ items: CastPerson[]; max: number }>("/cast")
    .then((r) => {
      people = r.items;
      max = r.max;
      // forget picks of people that no longer exist
      selected = new Set([...selected].filter((id) => r.items.some((p) => p.id === id)));
      saveSel();
      emit();
    })
    .catch(() => {
      people = people ?? [];
      emit();
    });
  return loading;
}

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
async function toJpeg(file: File): Promise<string> {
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
  const { t, toast } = useApp();
  const { people: list, selected: sel } = useCast();
  const [open, setOpen] = useState(false);
  const row = (
    <div className="cast-row" aria-label={t("castTitle")}>
      <span className="cast-label">{t("castTitle")}</span>
      <div className="cast-scroll">
        {list.map((p) => (
          <button
            key={p.id}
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
            <span className="cast-name">{p.name}</span>
          </button>
        ))}
        <button type="button" className="cast-chip add" onClick={() => setOpen(true)} aria-label={t("castAdd")}>
          <span className="cast-face">
            <IconPlus size={18} />
          </span>
          <span className="cast-name">{t("castAddPhoto")}</span>
        </button>
      </div>
      {open && createPortal(<CastSheet onClose={() => setOpen(false)} />, document.body)}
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
  const { t, toast } = useApp();
  const { people: list, max: limit } = useCast();
  useDismiss(true, onClose);
  const [photo, setPhoto] = useState<{ data: string; preview: string } | null>(null);
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      const data = await toJpeg(f);
      setPhoto({ data, preview: `data:image/jpeg;base64,${data}` });
    } catch {
      toast(t("castBadPhoto"));
    }
  };
  const save = async () => {
    if (!photo || !name.trim() || !agree || busy) return;
    setBusy(true);
    try {
      await api("/cast", { body: { name: name.trim(), image: photo.data, mime: "image/jpeg", consent: true } });
      setPhoto(null);
      setName("");
      await loadCast(true);
      toast(t("castSaved"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p: CastPerson) => {
    if (!window.confirm(t("castDeleteConfirm").replace("{name}", p.name))) return;
    await api(`/cast/${p.id}`, { method: "DELETE" }).catch(() => {});
    await loadCast(true);
  };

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

        {list.length > 0 && (
          <div className="cast-grid">
            {list.map((p) => (
              <div key={p.id} className="cast-card">
                <img src={p.url} alt="" />
                <span>{p.name}</span>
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
            <label className="cast-photo">
              {photo ? <img src={photo.preview} alt="" /> : <IconPlus size={22} />}
              <span>{photo ? t("castChange") : t("castPickPhoto")}</span>
              <input type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
            </label>
            <input className="cast-input" value={name} maxLength={32} placeholder={t("castNamePh")} onChange={(e) => setName(e.target.value)} />
            <label className="cast-agree">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>{t("castConsent")}</span>
            </label>
            <button type="button" className="btn-primary" disabled={!photo || !name.trim() || !agree || busy} onClick={() => void save()}>
              {busy ? t("castSaving") : t("castSave")}
            </button>
          </div>
        ) : (
          <p className="faint">{t("castFull")}</p>
        )}
        <p className="faint cast-tip">{t("castTip")}</p>
      </div>
    </div>
  );
}
