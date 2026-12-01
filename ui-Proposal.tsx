import { useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconBranch, IconCheck, IconRefresh, IconX } from "./ui-Icons";

export interface Proposal {
  repo: string;
  number: number;
  url: string;
  title: string;
  base: string;
  branch: string;
  files: Array<{ path: string; status: string; additions: number; deletions: number }>;
  status?: "open" | "merged" | "closed" | "reverted";
}

/**
 * Card under a Flex answer that changed code: shows the pull request and lets the USER publish,
 * discard or undo it. The model can only prepare changes — publishing is always this button.
 */
export function ProposalCard({ p, messageId }: { p: Proposal; messageId: string | null }) {
  const { t, toast } = useApp();
  const [status, setStatus] = useState(p.status ?? "open");
  const [busy, setBusy] = useState<string | null>(null);
  const adds = p.files.reduce((n, f) => n + f.additions, 0);
  const dels = p.files.reduce((n, f) => n + f.deletions, 0);

  const act = async (action: "merge" | "close" | "revert") => {
    const ask = action === "merge" ? t("prConfirmMerge") : action === "revert" ? t("prConfirmRevert") : t("prConfirmClose");
    if (!messageId || !confirm(ask.replace("{repo}", p.repo))) return;
    setBusy(action);
    try {
      const r = await api<{ proposal: Proposal }>("/connectors/github/proposal", {
        method: "POST",
        body: { messageId, repo: p.repo, number: p.number, action },
      });
      setStatus(r.proposal.status ?? "open");
      toast(action === "merge" ? t("prMergedToast") : action === "revert" ? t("prRevertedToast") : t("prClosedToast"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`proposal ${status}`}>
      <div className="proposal-head">
        <span className="proposal-icon">
          <IconBranch size={16} />
        </span>
        <div className="proposal-title">
          <strong>{p.title}</strong>
          <span className="faint">
            {p.repo} · #{p.number} · {p.files.length} {t("prFiles")} · <span className="add">+{adds}</span> <span className="del">−{dels}</span>
          </span>
        </div>
        <span className={`pill ${status === "merged" ? "ok" : status === "open" ? "" : "muted"}`}>{t(`prStatus_${status}` as "prStatus_open")}</span>
      </div>

      <ul className="proposal-files">
        {p.files.slice(0, 12).map((f) => (
          <li key={f.path}>
            <span className={`fstat ${f.status}`}>{f.status === "added" ? "A" : f.status === "removed" ? "D" : "M"}</span>
            <span className="fpath">{f.path}</span>
            <span className="add">+{f.additions}</span>
            <span className="del">−{f.deletions}</span>
          </li>
        ))}
        {p.files.length > 12 && <li className="faint">+{p.files.length - 12}…</li>}
        <li>
          <a className="proposal-link" href={`${p.url}/files`} target="_blank" rel="noreferrer">
            {t("prViewDiff")} →
          </a>
        </li>
      </ul>

      <div className="proposal-actions">
        {status === "open" && (
          <>
            <button className="btn btn-ghost" disabled={!!busy || !messageId} onClick={() => act("close")}>
              <IconX size={15} /> {t("prDiscard")}
            </button>
            <button className="btn btn-primary" disabled={!!busy || !messageId} onClick={() => act("merge")}>
              {busy === "merge" ? <span className="spinner xs" /> : <IconCheck size={15} />} {t("prPublish")}
            </button>
          </>
        )}
        {status === "merged" && (
          <button className="btn btn-secondary" disabled={!!busy} onClick={() => act("revert")}>
            {busy === "revert" ? <span className="spinner xs" /> : <IconRefresh size={15} />} {t("prRevert")}
          </button>
        )}
      </div>
      {status === "merged" && <div className="proposal-note faint">{t("prDeployNote")}</div>}
    </div>
  );
}
