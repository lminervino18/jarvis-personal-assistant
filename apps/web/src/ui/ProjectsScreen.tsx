import type { Project, ProjectAction, ProjectResult, ProjectStep, ProjectsView } from "@jarvis/contracts";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { projectActionPresentations, projectKinds, projectStates, projectStepWords, type GlyphName } from "../activity/registry.js";
import { safeHref } from "../format.js";
import { useDialogFocus } from "../hooks.js";
import { SaveLink } from "../transfers/SaveLink.js";
import { fetchProjects, sendProjectAction, sendProjectAnswer, type ActionOutcome } from "../projects/api.js";
import { anyMoving, groupProjects, isActive, metaLine, retryLine, stateChanges } from "../projects/view.js";

const MOVING_REFRESH_MS = 8_000;

const GROUPS = [
  { id: "active", title: "En curso" },
  { id: "unfinished", title: "No se completaron" },
  { id: "finished", title: "Terminados" },
] as const;

function Glyph({ name, size = 16 }: { name: GlyphName; size?: number }) {
  return <GlyphIcon path={glyphPath(name)} size={size} />;
}

const STEP_GLYPHS: Partial<Record<ProjectStep["state"], GlyphName>> = { done: "check", failed: "cross", stopped: "pause" };

function Steps({ steps }: { steps: ProjectStep[] }) {
  return (
    <ol className="project-steps" aria-label="Pasos">
      {steps.map((step) => {
        const glyph = STEP_GLYPHS[step.state];
        return (
          <li key={step.label} data-state={step.state}>
            <span className="project-mark" aria-hidden="true">
              {glyph && <Glyph name={glyph} size={12} />}
            </span>
            <span className="project-step-label">{step.label}</span>
            <span className="sr-only">: {projectStepWords[step.state]}</span>
          </li>
        );
      })}
    </ol>
  );
}

function ResultLink({ result, title }: { result: ProjectResult; title: string }) {
  const href = safeHref(result.url);
  if (!href) return null;
  if (result.download) {
    return (
      <SaveLink className="tone-pill" tone="cyan" url={href} name={title} label={`${result.label}: ${title}`}>
        <Glyph name="download" size={15} />
        {result.label}
      </SaveLink>
    );
  }
  return (
    <a className="tone-pill" data-tone="cyan" href={href} aria-label={`${result.label}: ${title}`} target="_blank" rel="noopener noreferrer">
      <Glyph name="open" size={15} />
      {result.label}
    </a>
  );
}

function Question({ project, busy, onAnswer }: { project: Project; busy: boolean; onAnswer(text: string): Promise<boolean> }) {
  const [text, setText] = useState("");
  const fieldId = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() && (await onAnswer(text.trim()))) setText("");
  };
  return (
    <form className="project-question" onSubmit={(event) => void submit(event)}>
      <label htmlFor={fieldId}>{project.question}</label>
      <textarea id={fieldId} rows={2} maxLength={4000} placeholder="Tu respuesta" value={text} onChange={(event) => setText(event.target.value)} disabled={busy} />
      <button type="submit" className="tone-pill" data-tone="orange" disabled={busy || !text.trim()}>
        Responder
      </button>
    </form>
  );
}

interface CardProps {
  project: Project;
  now: Date;
  busy: boolean;
  notice?: ActionOutcome;
  onAction(project: Project, action: ProjectAction): void;
  onAnswer(project: Project, text: string): Promise<boolean>;
}

function ProjectCard({ project, now, busy, notice, onAction, onAnswer }: CardProps) {
  const look = projectStates[project.state];
  const titleId = useId();
  const retry = retryLine(project, now);
  const showSteps = project.state !== "completed" && project.steps.length > 0;
  const waiting = project.state === "waiting" && project.question;
  return (
    <article className="project surface" data-state={project.state} aria-labelledby={titleId}>
      <header className="project-head">
        <span className="project-tile" data-tone={look.tone} aria-hidden="true">
          <Glyph name={projectKinds[project.kind].glyph} size={20} />
        </span>
        <span className="project-name">
          <strong id={titleId}>{project.title}</strong>
          <span className="project-sub">
            <span className="project-badge" data-tone={look.tone}>
              <Glyph name={look.glyph} size={13} />
              {look.label}
            </span>
            <small>{metaLine(project, now)}</small>
          </span>
        </span>
      </header>
      <p className="project-activity">
        {project.activity}
        {retry && ` ${retry}`}
      </p>
      {showSteps && <Steps steps={project.steps} />}
      {waiting && <Question project={project} busy={busy} onAnswer={(text) => onAnswer(project, text)} />}
      {(project.results.length > 0 || project.actions.length > 0) && (
        <div className="project-actions">
          {project.results.map((result) => (
            <ResultLink key={result.url} result={result} title={project.title} />
          ))}
          {project.actions.map((action) => {
            const button = projectActionPresentations[action];
            return (
              <button key={action} type="button" className="tone-pill" data-tone={button.tone} disabled={busy} aria-label={`${button.label} ${project.title}`} onClick={() => onAction(project, action)}>
                <Glyph name={button.glyph} size={15} />
                {button.label}
              </button>
            );
          })}
        </div>
      )}
      {notice && (
        <p className="project-notice" data-ok={notice.ok} role="status">
          {notice.message}
        </p>
      )}
    </article>
  );
}

const COLLAPSED_KEY = "jarvis.projects.collapsed";

function readCollapsed(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** The sections the owner folded, kept on this device so a folded one stays folded. */
function useCollapsed(): [string[], (id: string) => void] {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        return next;
      }
      return next;
    });
  }, []);
  return [collapsed, toggle];
}

interface GroupProps {
  id: string;
  title: string;
  projects: Project[];
  open: boolean;
  onToggle(id: string): void;
  card(project: Project): ReactNode;
}

function Group({ id, title, projects, open, onToggle, card }: GroupProps) {
  const headId = useId();
  const listId = useId();
  if (projects.length === 0) return null;
  return (
    <section className="project-group" aria-labelledby={headId}>
      <h3 id={headId}>
        <button type="button" className="project-group-toggle" aria-expanded={open} aria-controls={listId} onClick={() => onToggle(id)}>
          <span className="project-group-chevron" aria-hidden="true" />
          {title} <span>{projects.length}</span>
        </button>
      </h3>
      <ul className="project-list" id={listId} hidden={!open}>
        {projects.map((project) => (
          <li key={project.id}>{card(project)}</li>
        ))}
      </ul>
    </section>
  );
}

/** Looks at the server now, every `intervalMs` while something moves and the page is visible, and again as soon as it comes back or reconnects. */
function useVisibleRefresh(refresh: () => Promise<void>, intervalMs: number | null): void {
  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    look();
    const timer = intervalMs ? setInterval(look, intervalMs) : undefined;
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", look);
    };
  }, [refresh, intervalMs]);
}

interface Props {
  onClose(): void;
  embedded?: boolean;
  /** A list already in hand, so the screen shows it before the first look at the server. */
  initial?: ProjectsView;
  now?: Date;
}

/**
 * Proyectos: what the owner asked JARVIS to make (videos, edits, pages, apps and multi-step jobs),
 * each with its steps, its state and its result. The screen only shows what the server says.
 */
export function ProjectsScreen({ onClose, embedded, initial, now }: Props) {
  const [view, setView] = useState<ProjectsView | "loading" | "failed">(initial ?? "loading");
  const [stale, setStale] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [notices, setNotices] = useState<Record<string, ActionOutcome>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [collapsed, toggleGroup] = useCollapsed();
  const seen = useRef<Project[]>(initial?.projects ?? []);
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, !embedded);

  const refresh = useCallback(async () => {
    const next = await fetchProjects();
    if (!next) {
      setStale(true);
      setView((current) => (typeof current === "object" ? current : "failed"));
      return;
    }
    setAnnouncement(stateChanges(seen.current, next.projects));
    seen.current = next.projects;
    setStale(false);
    setView(next);
  }, []);

  const moving = typeof view === "object" && (anyMoving(view.projects) || busy !== null);
  useVisibleRefresh(refresh, moving ? MOVING_REFRESH_MS : null);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  const settle = async (project: Project, outcome: ActionOutcome) => {
    setNotices((current) => ({ ...current, [project.id]: outcome }));
    setBusy(null);
    await refresh();
    return outcome.ok;
  };

  const act = async (project: Project, action: ProjectAction) => {
    if (action === "cancel" && !confirm(`¿Cancelar «${project.title}»? Deja de hacerlo y no sigue más.`)) return;
    setBusy(project.id);
    await settle(project, await sendProjectAction(project, action));
  };

  const answer = async (project: Project, text: string) => {
    setBusy(project.id);
    return settle(project, await sendProjectAnswer(project, text));
  };

  const at = now ?? new Date();
  const projects = typeof view === "object" ? view.projects : [];
  const groups = groupProjects(projects);
  const runnerDown = typeof view === "object" && !view.runnerOnline && projects.some((project) => (project.kind === "task" || project.kind === "app") && isActive(project));
  const card = (project: Project) => <ProjectCard project={project} now={at} busy={busy === project.id} notice={notices[project.id]} onAction={(target, action) => void act(target, action)} onAnswer={answer} />;
  return (
    <section
      ref={dialog}
      className={`build projects${embedded ? " build-embedded" : ""}`}
      {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })}
      aria-labelledby="projects-title"
    >
      <header className="build-header">
        <div>
          <h2 id="projects-title">Proyectos</h2>
          <p>Lo que le encargaste a JARVIS: videos, páginas, apps y trabajos de varios pasos.</p>
        </div>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>
      <div className="build-list">
        {view === "loading" && <p className="transfer-message">Cargando…</p>}
        {view === "failed" && <p className="transfer-message">No pude traer los proyectos. Probá de nuevo en un rato.</p>}
        {stale && typeof view === "object" && (
          <p className="transfer-message" role="status">
            Sin conexión con el servidor: te muestro lo último que supe y lo actualizo cuando vuelva.
          </p>
        )}
        {runnerDown && (
          <p className="project-banner surface" data-tone="orange" role="status">
            El ejecutor de agentes no responde: lo pendiente sigue cuando vuelva.
          </p>
        )}
        {typeof view === "object" && projects.length === 0 && <p className="transfer-message">Todavía no le encargaste nada. Cuando le pidas a JARVIS un video, una página, una app o un trabajo, lo seguís acá.</p>}
        {GROUPS.map(({ id, title }) => (
          <Group key={id} id={id} title={title} projects={groups[id]} open={!collapsed.includes(id)} onToggle={toggleGroup} card={card} />
        ))}
      </div>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </section>
  );
}
