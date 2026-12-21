import { useEffect, useState } from "react";
import { copyText } from "./lib-ux";
import { api } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconCheck, IconPlus, IconTrash, IconUsers } from "./ui-Icons";

interface Member {
  id: string;
  name: string;
  email: string;
  role: "owner" | "member";
}
interface Mine {
  team: { id: string; name: string; plan: string; seats: number; until: string; card?: boolean } | null;
  isOwner?: boolean;
  members?: Member[];
  invites?: { id: string; email: string }[];
  seatsUsed?: number;
}

const AZ_MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"];
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${AZ_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const planName = (p: string) => (p === "pro" ? "Pro" : "Plus");

/** Settings → Komanda */
export function TeamSection() {
  const { t, toast, user } = useApp();
  const [data, setData] = useState<Mine | null>(null);
  const [email, setEmail] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<Mine>("/teams/mine").then(setData).catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Back from the card payment: the team appears once Creem's webhook arrives → check a few times.
  const paid = /[?&]paid=1/.test(location.hash);
  useEffect(() => {
    if (!paid || data?.team) return;
    let n = 0;
    const id = setInterval(() => {
      if (++n > 12) return clearInterval(id);
      api<Mine>("/teams/mine").then((m) => {
        if (m.team) {
          setData(m);
          clearInterval(id);
        }
      }).catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, [paid, data?.team]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="spinner" />;

  if (!data.team)
    return (
      <>
      {paid && <div className="team-wait">{t("teamWaiting")}</div>}
      <BuyTeam />
      <div className="team-pitch">
        <span className="team-ico"><IconUsers size={26} /></span>
        <h3>{t("teamPitchTitle")}</h3>
        <p className="muted">{t("teamPitchBody")}</p>
        <ul className="team-perks">
          <li><IconCheck size={16} /> {t("teamPerk1")}</li>
          <li><IconCheck size={16} /> {t("teamPerk2")}</li>
          <li><IconCheck size={16} /> {t("teamPerk3")}</li>
        </ul>
        <a className="btn btn-primary" href={`mailto:info@flexmind.app?subject=${encodeURIComponent(t("teamMailSubject"))}&body=${encodeURIComponent(t("teamMailBody", { email: user?.email ?? "" }))}`}>
          {t("teamContact")}
        </a>
      </div>
      </>
    );

  const tm = data.team;
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ link: string; emailed: boolean }>("/teams/invite", { body: { email } });
      setLink(r.link);
      setEmail("");
      toast(r.emailed ? t("teamInvited") : t("teamLinkReady"));
      load();
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = () => copyText(link).then((ok) => ok && toast(t("copied")));
  const share = () => (navigator.share ? navigator.share({ title: tm.name, url: link }).catch(() => {}) : copy());

  return (
    <div>
      <div className="team-card">
        <div>
          <div className="team-name">{tm.name}</div>
          <div className="muted" style={{ fontSize: 13.5 }}>
            Flex {planName(tm.plan)} · {t("teamUntil")} {fmtDate(tm.until)}
          </div>
        </div>
        <div className="team-seats">
          <b>
            {data.seatsUsed}/{tm.seats}
          </b>
          <span>{t("teamSeats")}</span>
        </div>
      </div>

      {data.isOwner && tm.card && (
        <>
          <SeatsEditor seats={tm.seats} used={data.seatsUsed} onDone={(n) => setData((d) => (d && d.team ? { ...d, team: { ...d.team, seats: n } } : d))} />
          <button className="btn btn-secondary sm" style={{ marginTop: 12 }} onClick={openPortal}>
            {t("teamManage")}
          </button>
        </>
      )}
      {data.isOwner && (
        <>
          <div className="settings-label" style={{ marginTop: 20 }}>{t("teamInvite")}</div>
          <form className="team-invite" onSubmit={invite}>
            <input className="input" type="email" required placeholder={t("teamEmailPh")} value={email} onChange={(e) => setEmail(e.target.value)} />
            <button className="btn btn-primary" disabled={busy || !email}>
              <IconPlus size={16} /> {t("teamInviteBtn")}
            </button>
          </form>
          {link && (
            <div className="team-link">
              <code>{link}</code>
              <button className="btn btn-secondary sm" onClick={share}>{t("share")}</button>
            </div>
          )}
          {!!data.invites?.length && (
            <div className="settings-card" style={{ marginTop: 12 }}>
              {data.invites.map((i) => (
                <div className="settings-row" key={i.id}>
                  <div className="settings-row-text">
                    <div className="settings-row-label">{i.email}</div>
                    <div className="settings-row-hint">{t("teamPending")}</div>
                  </div>
                  <button className="icon-btn" aria-label={t("delete")} onClick={() => api(`/teams/invite/${i.id}`, { method: "DELETE" }).then(load)}>
                    <IconTrash size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <div className="settings-label" style={{ marginTop: 20 }}>{t("teamMembers")}</div>
      <div className="settings-card">
        {data.members?.map((m) => (
          <div className="settings-row" key={m.id}>
            <div className="settings-row-text">
              <div className="settings-row-label">
                {m.name} {m.role === "owner" && <span className="plan-pill">{t("teamOwner")}</span>}
              </div>
              <div className="settings-row-hint">{m.email}</div>
            </div>
            {data.isOwner && m.role !== "owner" && (
              <button
                className="icon-btn"
                aria-label={t("delete")}
                onClick={() => confirm(`${m.name} — ${t("teamRemoveQ")}`) && api(`/teams/members/${m.id}`, { method: "DELETE" }).then(load)}
              >
                <IconTrash size={16} />
              </button>
            )}
          </div>
        ))}
      </div>
      {!data.isOwner && (
        <button
          className="btn btn-secondary"
          style={{ marginTop: 16 }}
          onClick={() => confirm(t("teamLeaveQ")) && api("/teams/leave", { method: "POST" }).then(() => location.reload())}
        >
          {t("teamLeave")}
        </button>
      )}
    </div>
  );
}

/** Creem customer portal (cancel, change card, invoices) — a fresh link per click. */
async function openPortal() {
  try {
    const r = await api<{ url: string }>("/billing/creem/portal");
    location.href = r.url;
  } catch {
    location.href = "https://www.creem.io/portal/login";
  }
}

interface Offer {
  enabled: boolean;
  plans: { plan: "plus" | "pro"; name: string; seatUsd: number }[];
  minSeats: number;
  maxSeats: number;
}

/** Self-serve team purchase by card (Creem, seat-based monthly). Hidden until the admin sets it up. */
function BuyTeam() {
  const { t, toast } = useApp();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [name, setName] = useState("");
  const [plan, setPlan] = useState<"plus" | "pro">("pro");
  const [seats, setSeats] = useState(5);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Offer>("/teams/offer")
      .then((o) => {
        setOffer(o);
        if (o.plans.length && !o.plans.some((p) => p.plan === "pro")) setPlan(o.plans[0].plan);
      })
      .catch(() => {});
  }, []);
  if (!offer?.enabled) return null;
  const cur = offer.plans.find((p) => p.plan === plan) ?? offer.plans[0];
  const usd = (v: number) => `$${v.toFixed(2).replace(/\.00$/, "")}`;
  const total = Math.round(cur.seatUsd * seats * 100) / 100;
  const pay = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ url: string }>("/teams/checkout", { body: { name, plan: cur.plan, seats } });
      location.href = r.url;
    } catch (err) {
      toast((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <form className="team-buy" onSubmit={pay}>
      <div className="team-buy-head">
        <span className="team-ico"><IconUsers size={22} /></span>
        <h3>{t("teamBuyTitle")}</h3>
      </div>
      <label className="settings-label">{t("teamNameLabel")}</label>
      <input className="input" required maxLength={80} placeholder={t("teamNamePh")} value={name} onChange={(e) => setName(e.target.value)} />
      {offer.plans.length > 1 && (
        <div className="segmented team-plan-seg" role="radiogroup">
          {offer.plans.map((p) => (
            <button type="button" key={p.plan} role="radio" aria-checked={plan === p.plan} className={plan === p.plan ? "on" : ""} onClick={() => setPlan(p.plan)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      <label className="settings-label">{t("teamSeatsLabel")}</label>
      <div className="team-stepper">
        <button type="button" className="btn btn-secondary sm" disabled={seats <= offer.minSeats} onClick={() => setSeats((n) => Math.max(offer.minSeats, n - 1))} aria-label="−">−</button>
        <input
          className="input"
          type="number"
          inputMode="numeric"
          min={offer.minSeats}
          max={offer.maxSeats}
          value={seats}
          onChange={(e) => setSeats(Math.max(offer.minSeats, Math.min(offer.maxSeats, Math.round(Number(e.target.value) || offer.minSeats))))}
        />
        <button type="button" className="btn btn-secondary sm" disabled={seats >= offer.maxSeats} onClick={() => setSeats((n) => Math.min(offer.maxSeats, n + 1))} aria-label="+">+</button>
      </div>
      <div className="team-price">
        <span className="muted">{t("teamPerSeat", { price: usd(cur.seatUsd) })}</span>
        <b>{t("teamTotal", { total: usd(total) })}</b>
      </div>
      <button className="btn btn-primary" disabled={busy || !name.trim()}>
        {t("teamPay")}
      </button>
      <p className="faint" style={{ fontSize: 12.5, margin: "10px 0 0" }}>{t("teamOrInvoice")}</p>
    </form>
  );
}

/** Opened from an invite link (#/join/<token>) after signing in. */
export function JoinTeam({ token, onDone }: { token: string; onDone: () => void }) {
  const { t, setCredits, toast, user, setUser } = useApp();
  const [info, setInfo] = useState<{ team: string; plan: string; email: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ team: string; plan: string; email: string }>(`/teams/join/${token}`).then(setInfo).catch((e) => setError((e as Error).message));
  }, [token]);
  const join = async () => {
    setBusy(true);
    try {
      const r = await api<{ team: string; credits: number }>(`/teams/join/${token}`, { method: "POST" });
      if (typeof r.credits === "number") setCredits(r.credits);
      const me = await api<{ user: NonNullable<typeof user> }>("/auth/me");
      setUser(me.user);
      toast(`${t("teamJoined")} ${r.team}`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <div className="auth-card">
        <FlexMark size={56} glow />
        {info ? (
          <>
            <h1>{info.team}</h1>
            <p className="sub">{t("teamJoinSub").replace("{plan}", planName(info.plan))}</p>
            {user && info.email !== user.email.toLowerCase() && <div className="form-error">{t("teamWrongEmail").replace("{email}", info.email)}</div>}
          </>
        ) : (
          <h1>{error ? "—" : "…"}</h1>
        )}
        {error && <div className="form-error">{error}</div>}
        {info && (
          <button className="btn btn-primary block" onClick={join} disabled={busy}>
            {busy ? <span className="spinner" /> : t("teamJoinBtn")}
          </button>
        )}
        <p className="muted" style={{ fontSize: 14, marginTop: 20 }}>
          <button className="link-btn" onClick={onDone}>{t("cancel")}</button>
        </p>
      </div>
    </div>
  );
}

interface AdminTeam {
  id: string;
  name: string;
  plan: string;
  seats: number;
  until: string;
  owner_email: string;
  members: number;
}

/** Admin → Komandalar */
export function AdminTeams() {
  const { toast } = useApp();
  const [teams, setTeams] = useState<AdminTeam[] | null>(null);
  const [f, setF] = useState({ name: "", ownerEmail: "", plan: "pro", seats: 5, months: 1 });
  const load = () => api<{ teams: AdminTeam[] }>("/teams/admin").then((r) => setTeams(r.teams)).catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api("/teams/admin", { body: f });
      toast("Komanda yaradıldı. Sahib indi Ayarlar → Komanda bölməsindən dəvət göndərə bilər.");
      setF({ ...f, name: "", ownerEmail: "" });
      load();
    } catch (err) {
      toast((err as Error).message);
    }
  };
  const patch = (id: string, body: Record<string, unknown>) => api(`/teams/admin/${id}`, { method: "PATCH", body }).then(load).catch((e) => toast((e as Error).message));
  return (
    <div>
      <p className="faint" style={{ marginTop: 0, fontSize: 13.5 }}>
        Şirkət ödəniş edəndən sonra (hesab-faktura / köçürmə) burada komanda yarat. Bütün üzvlər seçilmiş planı alır.
      </p>
      <form className="settings-card team-admin-form" onSubmit={create}>
        <input className="input" placeholder="Şirkət adı" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input className="input" type="email" placeholder="Sahibin e-poçtu (Flex hesabı)" value={f.ownerEmail} onChange={(e) => setF({ ...f, ownerEmail: e.target.value })} required />
        <div className="team-admin-row">
          <select className="input" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>
            <option value="pro">Pro</option>
            <option value="plus">Plus</option>
          </select>
          <label>
            Nəfər
            <input className="input" type="number" min={2} max={500} value={f.seats} onChange={(e) => setF({ ...f, seats: Number(e.target.value) })} />
          </label>
          <label>
            Ay
            <input className="input" type="number" min={1} max={36} value={f.months} onChange={(e) => setF({ ...f, months: Number(e.target.value) })} />
          </label>
        </div>
        <button className="btn btn-primary">Komanda yarat</button>
      </form>
      {teams?.length === 0 && <div className="tool-empty">Hələ komanda yoxdur.</div>}
      {teams?.map((tm) => (
        <div className="inbox-item" key={tm.id}>
          <div className="inbox-meta">
            <b style={{ color: "var(--text)", fontSize: 15 }}>{tm.name}</b>
            <span className="badge">{planName(tm.plan)}</span>
            <span>
              {tm.members}/{tm.seats} nəfər · {fmtDate(tm.until)}-dək
            </span>
          </div>
          <div className="inbox-meta">Sahib: {tm.owner_email}</div>
          <div className="team-admin-actions">
            <button className="btn btn-secondary sm" onClick={() => patch(tm.id, { addMonths: 1 })}>+1 ay</button>
            <button className="btn btn-secondary sm" onClick={() => patch(tm.id, { addMonths: 12 })}>+12 ay</button>
            <button className="btn btn-secondary sm" onClick={() => patch(tm.id, { seats: tm.seats + 5 })}>+5 yer</button>
            <span style={{ flex: 1 }} />
            <button
              className="icon-btn"
              aria-label="Sil"
              onClick={() => confirm(`${tm.name} silinsin? Üzvlər pulsuz plana keçəcək.`) && api(`/teams/admin/${tm.id}`, { method: "DELETE" }).then(load)}
            >
              <IconTrash size={16} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Card-paid team: the owner changes the number of seats; the difference is added to the next bill. */
function SeatsEditor({ seats, used, onDone }: { seats: number; used: number; onDone: (n: number) => void }) {
  const { t, toast } = useApp();
  const [n, setN] = useState(seats);
  const [busy, setBusy] = useState(false);
  const min = Math.max(2, used);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ seats: number }>("/teams/seats", { body: { seats: n } });
      onDone(r.seats);
      toast(t("teamSeatsSaved"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="team-seat-edit">
      <span className="muted">{t("teamSeatsLabel")}</span>
      <div className="team-stepper">
        <button type="button" className="btn btn-secondary sm" disabled={busy || n <= min} onClick={() => setN((x) => Math.max(min, x - 1))} aria-label="−">−</button>
        <b className="team-seat-n">{n}</b>
        <button type="button" className="btn btn-secondary sm" disabled={busy || n >= 100} onClick={() => setN((x) => Math.min(100, x + 1))} aria-label="+">+</button>
      </div>
      {n !== seats && (
        <button className="btn btn-primary sm" disabled={busy} onClick={save}>
          {t("save")}
        </button>
      )}
      {n !== seats && <p className="faint" style={{ flexBasis: "100%", margin: 0, fontSize: 12.5 }}>{t("teamSeatsNote")}</p>}
    </div>
  );
}
