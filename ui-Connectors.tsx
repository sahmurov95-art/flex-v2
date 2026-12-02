import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconBranch, IconCheck, IconGoogle, IconLock } from "./ui-Icons";

interface ConnectorState {
  id: "github" | "google" | "notion";
  available: boolean;
  locked?: boolean;
  connected: boolean;
  account: string | null;
  connectedAt: string | null;
}

const NotionMark = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <rect x="4" y="3" width="16" height="18" rx="2.5" />
    <path d="M9 16V8l6 8V8" strokeLinecap="round" />
  </svg>
);
const GoogleMark = () => <IconGoogle size={20} />;

/** Settings → Qoşulmalar: link third-party accounts that Flex can use in chat. */
export function ConnectorsSection() {
  const { t, toast } = useApp();
  const [list, setList] = useState<ConnectorState[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    api<{ connectors: ConnectorState[] }>("/connectors")
      .then((r) => setList(r.connectors))
      .catch((e) => toast((e as Error).message));

  useEffect(() => {
    load();
    // Back from an OAuth page: #/settings/connectors?github|google|notion=connected|error
    const m = location.hash.match(/[?&](github|google|notion)=(\w+)/);
    if (m) {
      toast(m[2] === "connected" ? t("cnConnectedToast") : t("cnErrorToast"));
      history.replaceState(null, "", "#/settings/connectors");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async (id: string) => {
    setBusy(id);
    try {
      const r = await api<{ url: string }>(`/connectors/${id}/start`, { method: "POST" });
      location.href = r.url;
    } catch (e) {
      toast((e as Error).message);
      setBusy(null);
    }
  };

  const disconnect = async (id: string) => {
    if (!confirm(t("cnDisconnectConfirm"))) return;
    setBusy(id);
    try {
      await api(`/connectors/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const META = {
    github: { name: "GitHub", icon: <IconBranch size={22} />, hint: t("cnGithubHint"), connectedHint: t("cnGithubConnectedHint"), at: "@" },
    google: { name: "Google · Drive, Gmail, Calendar", icon: <GoogleMark />, hint: t("cnGoogleHint"), connectedHint: t("cnGoogleConnectedHint"), at: "" },
    notion: { name: "Notion", icon: <NotionMark />, hint: t("cnNotionHint"), connectedHint: t("cnNotionConnectedHint"), at: "" },
  } as const;

  const anyConnected = list?.some((c) => c.connected);

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{t("cnIntro")}</p>
      {(list ?? [{ id: "github" } as ConnectorState]).map((c) => {
        const m = META[c.id];
        return (
          <div key={c.id} className="settings-card connector" style={{ marginBottom: 12 }}>
            <div className="connector-icon">{m.icon}</div>
            <div className="connector-text">
              <div className="settings-row-label">
                {m.name}
                {c.connected && (
                  <span className="pill ok">
                    <IconCheck size={12} /> {t("cnConnected")}
                  </span>
                )}
              </div>
              <div className="settings-row-hint">
                {c.connected ? `${m.at}${c.account ?? ""} · ${m.connectedHint}` : m.hint}
                {c.locked && !c.connected && c.available && (
                  <span className="cn-locked">
                    <IconLock size={12} /> {t("cnLocked")}
                  </span>
                )}
              </div>
            </div>
            <div className="connector-action">
              {!list ? (
                <span className="spinner" />
              ) : !c.available ? (
                <span className="faint" style={{ fontSize: 13 }}>{t("stSoon")}</span>
              ) : c.locked && !c.connected ? (
                <button className="btn btn-primary" onClick={() => (location.hash = "#/settings/credits")}>
                  {t("cnUpgrade")}
                </button>
              ) : c.connected ? (
                <button className="btn btn-secondary" disabled={busy === c.id} onClick={() => disconnect(c.id)}>
                  {t("cnDisconnect")}
                </button>
              ) : (
                <button className="btn btn-primary" disabled={busy === c.id} onClick={() => connect(c.id)}>
                  {t("cnConnect")}
                </button>
              )}
            </div>
          </div>
        );
      })}

      {anyConnected && (
        <div className="settings-card" style={{ marginTop: 2 }}>
          <div className="settings-label" style={{ margin: "0 0 8px" }}>{t("cnTry")}</div>
          <ul className="connector-tips">
            {list?.find((c) => c.id === "github")?.connected && (
              <>
                <li>{t("cnTip1")}</li>
                <li>{t("cnTip2")}</li>
              </>
            )}
            {list?.find((c) => c.id === "google")?.connected && (
              <>
                <li>{t("cnTipG1")}</li>
                <li>{t("cnTipG2")}</li>
              </>
            )}
            {list?.find((c) => c.id === "notion")?.connected && <li>{t("cnTipN1")}</li>}
          </ul>
        </div>
      )}
      <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>{t("cnPrivacy")}</p>
    </>
  );
}
