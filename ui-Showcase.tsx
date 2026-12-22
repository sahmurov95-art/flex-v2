import { tNow } from "./lib-i18n";
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconSparkle, IconStar } from "./ui-Icons";

export interface ShowcaseItem {
  id: string;
  message_id: string;
  kind: "image" | "video";
  media_url: string;
  prompt: string;
  meta: Record<string, unknown>;
  category?: string;
  popular?: boolean;
  likes?: number;
  comments?: number;
  author?: string | null;
  author_avatar?: string | null;
}

// One shared, cached copy of the gallery (+ which messages are featured, for the admin toggle).
let cache: ShowcaseItem[] | null = null;
let loading: Promise<ShowcaseItem[]> | null = null;
const listeners = new Set<(items: ShowcaseItem[]) => void>();

export function reloadShowcase() {
  return load(true);
}

function load(force = false): Promise<ShowcaseItem[]> {
  if (cache && !force) return Promise.resolve(cache);
  if (!loading || force)
    // force = right after the admin changed something: skip the 60 s HTTP cache so the button flips at once
    loading = api<{ items: ShowcaseItem[] }>(force ? `/showcase?fresh=${Date.now()}` : "/showcase")
      .then((r) => {
        cache = r.items;
        listeners.forEach((l) => l(r.items));
        return r.items;
      })
      .catch(() => (cache = []))
      .finally(() => (loading = null));
  return loading;
}

export function useShowcase(): ShowcaseItem[] | null {
  const [items, setItems] = useState<ShowcaseItem[] | null>(cache);
  useEffect(() => {
    listeners.add(setItems);
    load().then(setItems);
    return () => {
      listeners.delete(setItems);
    };
  }, []);
  return items;
}

/** Admin-only star on generated images/videos: add to / remove from the public gallery. */
export function FeatureToggle({ messageId }: { messageId: string }) {
  const { user, toast } = useApp();
  const items = useShowcase();
  const [busy, setBusy] = useState(false);
  if (!user?.isAdmin || messageId.startsWith("local-")) return null;
  const item = items?.find((i) => i.message_id === messageId);
  const on = Boolean(item);
  const toggle = async () => {
    setBusy(true);
    try {
      if (on) await api(`/showcase/by-message/${messageId}`, { method: "DELETE" });
      else await api("/showcase", { method: "POST", body: { messageId } });
      await load(true);
      const added = !on ? (cache ?? []).find((i) => i.message_id === messageId) : null;
      toast(on ? "Nümunələrdən çıxarıldı" : `Nümunələrə əlavə olundu — qrup: ${CAT_AZ[added?.category ?? "other"] ?? "Digər"}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setCat = async (category: string) => {
    try {
      await api(`/showcase/by-message/${messageId}`, { method: "PATCH", body: { category } });
      await load(true);
      toast(`Qrup: ${CAT_AZ[category]}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <>
      <button className={`feature-btn${on ? " on" : ""}`} onClick={toggle} disabled={busy} title="Qalereyada göstər (yalnız admin)">
        <IconStar size={14} /> {on ? "Nümunədir" : "Nümunə et"}
      </button>
      {item && (
        <select className="feature-cat" value={item.category ?? "other"} onChange={(e) => setCat(e.target.value)} aria-label="Kəşf et qrupu">
          {Object.entries(CAT_AZ).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

// Admin-only labels (admin UI stays Azerbaijani).
const CAT_AZ: Record<string, string> = {
  fashion: "Moda və insanlar",
  ads: "Məhsul və reklam",
  cars: "Maşın və sürət",
  nature: "Təbiət və səyahət",
  chars: "Personajlar",
  other: "Yalnız Populyar",
};

function Card({ item, onUse, compact }: { item: ShowcaseItem; onUse?: (item: ShowcaseItem) => void; compact?: boolean }) {
  const { lang } = useApp();
  return (
    <figure className={`sc-card ${item.kind}`}>
      <div className="sc-media">
        {item.kind === "video" ? (
          <video src={item.media_url} muted loop playsInline autoPlay preload="metadata" />
        ) : (
          <img src={item.media_url} alt={item.prompt} loading="lazy" />
        )}
        <span className="sc-tag">{tNow(item.kind === "video" ? "mediaVideo" : "mediaImage")}</span>
      </div>
      {!compact && <figcaption className="sc-prompt">{item.prompt}</figcaption>}
      {onUse && (
        <button className="btn btn-secondary sm sc-use" onClick={() => onUse(item)}>
          <IconSparkle size={14} /> Bu promptla yarat
        </button>
      )}
    </figure>
  );
}

/** Gallery for the empty image/video screen. */
export function ShowcaseGallery({ kind, onUse }: { kind: "image" | "video"; onUse: (item: ShowcaseItem) => void }) {
  const { user } = useApp();
  const items = useShowcase()?.filter((i) => i.kind === kind) ?? null;
  if (!items) return null;
  if (!items.length)
    return user?.isAdmin ? (
      <p className="faint sc-empty">
        Qalereya boşdur. {kind === "video" ? "Video" : "Şəkil"} yaradın və altındakı <strong>“Nümunə et”</strong> düyməsi ilə buraya əlavə edin.
      </p>
    ) : null;
  return (
    <div className="sc-wrap">
      <div className="sc-title faint">{tNow("madeWithFlex")}</div>
      <div className="sc-row">
        {items.map((it) => (
          <Card key={it.id} item={it} onUse={onUse} />
        ))}
      </div>
    </div>
  );
}

/** Compact strip for the plans page. */
export function ShowcaseStrip({ title }: { title?: string } = {}) {
  const items = useShowcase();
  if (!items?.length) return null;
  return (
    <div className="sc-wrap" style={{ marginTop: 26 }}>
      <div className="settings-label">{title || tNow("madeWithFlex")}</div>
      <div className="sc-row">
        {items.slice(0, 8).map((it) => (
          <Card key={it.id} item={it} />
        ))}
      </div>
    </div>
  );
}
