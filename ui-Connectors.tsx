import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconBranch, IconCheck, IconLock } from "./ui-Icons";

interface ConnectorState {
  id: "github";
  available: boolean;
  locked?: boolean;
  connected: boolean;
  account: string | null;
  connectedAt: string | null;
}

/** Settings → Qoşulmalar: link third-party accounts that Flex can use in chat. */
export function ConnectorsSection() {
  const { t, toast } = useApp();
  const [list, setList] = useState<ConnectorState[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<{ connectors: ConnectorState[] }>("/connectors")
      .then((r) => setList(r.connectors))
      .catch((e) => toast((e as Error).message));

  useEffect(() => {
    load();
    // Back from GitHub's OAuth page: #/settings/connectors?github=connected|error
    const m = location.hash.match(/[?&]github=(\w+)/);
    if (m) {
      toast(m[1] === "connected" ? t("cnConnectedToast") : t("cnErrorToast"));
      history.replaceState(null, "", "#/settings/connectors");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const gh = list?.find((c) => c.id === "github");

  const connect = async () => {
    setBusy(true);
    try {
      const r = await api<{ url: string }>("/connectors/github/start", { method: "POST" });
      location.href = r.url;
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!confirm(t("cnDisconnectConfirm"))) return;
    setBusy(true);
    try {
      await api("/connectors/github", { method: "DELETE" });
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{t("cnIntro")}</p>
      <div className="settings-card connector">
        <div className="connector-icon">
          <IconBranch size={22} />
        </div>
        <div className="connector-text">
          <div className="settings-row-label">
            GitHub
            {gh?.connected && (
              <span className="pill ok">
                <IconCheck size={12} /> {t("cnConnected")}
              </span>
            )}
          </div>
          <div className="settings-row-hint">
            {gh?.connected ? `@${gh.account} · ${t("cnGithubConnectedHint")}` : t("cnGithubHint")}
            {gh?.locked && !gh.connected && (
              <span className="cn-locked">
                <IconLock size={12} /> {t("cnLocked")}
              </span>
            )}
          </div>
        </div>
        <div className="connector-action">
          {!list ? (
            <span className="spinner" />
          ) : !gh?.available ? (
            <span className="faint" style={{ fontSize: 13 }}>{t("stSoon")}</span>
          ) : gh.locked && !gh.connected ? (
            <button className="btn btn-primary" onClick={() => (location.hash = "#/settings/credits")}>
              {t("cnUpgrade")}
            </button>
          ) : gh.connected ? (
            <button className="btn btn-secondary" disabled={busy} onClick={disconnect}>
              {t("cnDisconnect")}
            </button>
          ) : (
            <button className="btn btn-primary" disabled={busy} onClick={connect}>
              {t("cnConnect")}
            </button>
          )}
        </div>
      </div>

      {gh?.connected && (
        <div className="settings-card" style={{ marginTop: 14 }}>
          <div className="settings-label" style={{ margin: "0 0 8px" }}>{t("cnTry")}</div>
          <ul className="connector-tips">
            <li>{t("cnTip1")}</li>
            <li>{t("cnTip2")}</li>
            <li>{t("cnTip3")}</li>
          </ul>
        </div>
      )}

      <div className="settings-card connector soon">
        <div className="connector-text">
          <div className="settings-row-label">Google Drive · Gmail · Notion</div>
          <div className="settings-row-hint">{t("stSoon")}</div>
        </div>
      </div>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>{t("cnPrivacy")}</p>
    </>
  );
}
