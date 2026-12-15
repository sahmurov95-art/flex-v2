import { localizeServer } from "./lib-i18n";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, TEXT_EXT } from "./lib-api";
import type { Conversation } from "./lib-api";
import { useApp } from "./state";
import { IconArrowLeft, IconChat, IconFolder, IconPaperclip, IconPlus, IconTrash } from "./ui-Icons";

interface ProjectSummary {
  id: string;
  name: string;
  instructions: string;
  updated_at: string;
  chats: number;
  files: number;
}
interface ProjectFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  chars: number;
}
interface ProjectDetail {
  project: { id: string; name: string; instructions: string };
  files: ProjectFile[];
  conversations: Conversation[];
}

const ACCEPT = "application/pdf,.pdf,.docx,.xlsx,.pptx,image/png,image/jpeg,image/webp," + TEXT_EXT.map((e) => "." + e).join(",");
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** #/projects — list + create. */
export function ProjectsPage({ onNavigate }: { onNavigate: (h: string) => void }) {
  const { t, toast } = useApp();
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    api<{ projects: ProjectSummary[] }>("/projects")
      .then((r) => setList(r.projects))
      .catch((e) => toast((e as Error).message));
  }, []);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const r = await api<{ project: { id: string } }>("/projects", { body: { name } });
      onNavigate(`/p/${r.project.id}`);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setCreating(false);
    }
  };
  return (
    <div className="settings scroll">
      <div className="settings-inner">
        <h1 className="settings-title">{t("projects")}</h1>
        <p className="faint" style={{ marginTop: -12 }}>{t("projectsHint")}</p>
        <form className="row proj-new" onSubmit={create}>
          <input className="input" value={name} maxLength={80} placeholder={t("projectNamePh")} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" disabled={!name.trim() || creating}>
            <IconPlus size={16} /> {t("projectCreate")}
          </button>
        </form>
        {!list ? (
          <div className="spinner" />
        ) : list.length === 0 ? (
          <div className="proj-empty">
            <IconFolder size={30} />
            <p>{t("projectsEmpty")}</p>
          </div>
        ) : (
          <div className="proj-grid">
            {list.map((p) => (
              <button key={p.id} className="proj-card" onClick={() => onNavigate(`/p/${p.id}`)}>
                <span className="proj-ico">
                  <IconFolder size={20} />
                </span>
                <b>{p.name}</b>
                {p.instructions && <span className="proj-desc">{p.instructions.slice(0, 120)}</span>}
                <span className="proj-meta">
                  {p.chats} {t("projectChats")} · {p.files} {t("projectFiles")}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** #/p/<id> — instructions, knowledge files, chats. */
export function ProjectPage({ id, onNavigate, setTitle }: { id: string; onNavigate: (h: string) => void; setTitle: (t: string) => void }) {
  const { t, toast } = useApp();
  const [d, setD] = useState<ProjectDetail | null>(null);
  const [instr, setInstr] = useState("");
  const [name, setName] = useState("");
  const [uploading, setUploading] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () =>
    api<ProjectDetail>(`/projects/${id}`)
      .then((r) => {
        setD(r);
        setInstr(r.project.instructions);
        setName(r.project.name);
        setTitle(r.project.name);
      })
      .catch((e) => {
        toast((e as Error).message);
        onNavigate("/projects");
      });
  useEffect(() => {
    load();
  }, [id]);

  const save = async (patch: { name?: string; instructions?: string }) => {
    try {
      await api(`/projects/${id}`, { method: "PATCH", body: patch });
      setD((x) => (x ? { ...x, project: { ...x.project, ...patch } } : x));
      if (patch.name) setTitle(patch.name);
      toast(t("saved"));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const upload = async (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      if (file.size > 8 * 1024 * 1024) {
        toast(t("fileTooBigN", { name: file.name, n: 8 }));
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const data = await new Promise<string>((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result).split(",")[1] ?? "");
          r.onerror = () => rej(new Error(localizeServer("Fayl oxunmadı.")));
          r.readAsDataURL(file);
        });
        const r = await api<{ file: ProjectFile }>(`/projects/${id}/files`, { body: { name: file.name, mimeType: file.type || "application/octet-stream", data } });
        setD((x) => (x ? { ...x, files: [...x.files, r.file] } : x));
      } catch (e) {
        toast(`${file.name}: ${(e as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const removeFile = async (f: ProjectFile) => {
    setD((x) => (x ? { ...x, files: x.files.filter((y) => y.id !== f.id) } : x));
    await api(`/projects/${id}/files/${f.id}`, { method: "DELETE" }).catch((e) => toast((e as Error).message));
  };

  const removeProject = async () => {
    if (!confirm(t("projectDeleteConfirm"))) return;
    try {
      await api(`/projects/${id}`, { method: "DELETE" });
      onNavigate("/projects");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (!d) return <div className="spinner" style={{ margin: 40 }} />;
  const used = d.files.reduce((n, f) => n + f.chars, 0);
  return (
    <div className="settings scroll">
      <div className="settings-inner wide">
        <button className="settings-back" onClick={() => onNavigate("/projects")}>
          <IconArrowLeft size={18} /> {t("projects")}
        </button>
        <div className="proj-head">
          <span className="proj-ico big">
            <IconFolder size={24} />
          </span>
          <input
            className="proj-name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== d.project.name && save({ name: name.trim() })}
            aria-label={t("projectName")}
          />
          <button className="btn btn-primary" onClick={() => onNavigate(`/?project=${id}`)}>
            <IconPlus size={16} /> {t("projectNewChat")}
          </button>
        </div>

        <div className="proj-layout">
          <section>
            <h3 className="proj-h">{t("projectChatsTitle")}</h3>
            {d.conversations.length === 0 ? (
              <p className="faint">{t("projectNoChats")}</p>
            ) : (
              <div className="proj-chats">
                {d.conversations.map((c) => (
                  <button key={c.id} className="proj-chat" onClick={() => onNavigate(`/c/${c.id}`)}>
                    <IconChat size={15} />
                    <span>{c.title || t("newChat")}</span>
                    <time>{new Date(c.updated_at).toLocaleDateString()}</time>
                  </button>
                ))}
              </div>
            )}
          </section>

          <aside className="proj-side">
            <div className="settings-card">
              <h3 className="proj-h" style={{ marginTop: 0 }}>{t("projectInstructions")}</h3>
              <p className="faint proj-small">{t("projectInstructionsHint")}</p>
              <textarea className="input" rows={6} maxLength={8000} value={instr} onChange={(e) => setInstr(e.target.value)} />
              <button className="btn btn-secondary" style={{ marginTop: 8 }} disabled={instr === d.project.instructions} onClick={() => save({ instructions: instr })}>
                {t("save")}
              </button>
            </div>

            <div className="settings-card" style={{ marginTop: 14 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h3 className="proj-h" style={{ margin: 0 }}>{t("projectKnowledge")}</h3>
                <button className="btn btn-secondary sm" onClick={() => fileRef.current?.click()} disabled={uploading > 0}>
                  {uploading ? <span className="spinner xs" /> : <IconPaperclip size={15} />} {t("projectAddFile")}
                </button>
              </div>
              <p className="faint proj-small">{t("projectKnowledgeHint")}</p>
              <input ref={fileRef} type="file" multiple accept={ACCEPT} hidden onChange={(e) => (upload(e.target.files), (e.target.value = ""))} />
              <div className="proj-files">
                {d.files.map((f) => (
                  <div key={f.id} className="proj-file">
                    <span className="proj-file-name">{f.name}</span>
                    <span className="faint">{kb(f.size)}</span>
                    <button className="icon-btn sm" aria-label={t("delete")} onClick={() => removeFile(f)}>
                      <IconTrash size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="proj-meter" title={`${used.toLocaleString()} / 160 000`}>
                <span style={{ width: `${Math.min(100, (used / 160_000) * 100)}%` }} />
              </div>
              <div className="faint proj-small">{Math.min(100, Math.round((used / 160_000) * 100))}% {t("projectCapacity")}</div>
            </div>

            <button className="btn btn-ghost btn-danger" style={{ marginTop: 14 }} onClick={removeProject}>
              {t("projectDelete")}
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
}

/** Small chip above an empty chat that will be created inside a project. */
export function ProjectChip({ projectId }: { projectId: string }) {
  const [name, setName] = useState("");
  useEffect(() => {
    api<ProjectDetail>(`/projects/${projectId}`)
      .then((r) => setName(r.project.name))
      .catch(() => {});
  }, [projectId]);
  if (!name) return null;
  return (
    <a className="proj-chip" href={`#/p/${projectId}`}>
      <IconFolder size={14} /> {name}
    </a>
  );
}
