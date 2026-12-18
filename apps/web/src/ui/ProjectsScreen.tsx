import type { Project, ProjectAction, ProjectFile, ProjectLink, ProjectStep, ProjectsView } from "@jarvis/contracts";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { GlyphIcon, glyphPath } from "../activity/glyphs.js";
import { approvalStates, blockerLabels, findingStates, projectActionPresentations, projectStates, projectSteps, type GlyphName, type Tone } from "../activity/registry.js";
import { safeHref } from "../format.js";
import { useDialogFocus } from "../hooks.js";
import { fetchProjects, sendProjectAction, type ActionOutcome } from "../projects/api.js";
import { anyMoving, attemptLine, blockerHint, isActive, progressOf, recoveryOf, stateChanges, statusLine, stepError, stepTime, stepTitle, toolOf, when } from "../projects/view.js";

const MOVING_REFRESH_MS = 5_000;
const IDLE_REFRESH_MS = 30_000;

function Glyph({ name, size = 16 }: { name: GlyphName; size?: number }) {
  return <GlyphIcon path={glyphPath(name)} size={size} />;
}

function Chevron({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function Badge({ label, glyph, tone }: { label: string; glyph: GlyphName; tone: Tone }) {
  return (
    <span className="project-badge" data-tone={tone}>
      <Glyph name={glyph} size={14} />
      {label}
    </span>
  );
}

function Detail({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="project-detail">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function Links({ links, files }: { links: ProjectLink[]; files: ProjectFile[] }) {
  return (
    <ul className="project-files">
      {links.map((link) => (
        <li key={`link:${link.url}`}>
          <a href={safeHref(link.url) ?? undefined} target="_blank" rel="noopener noreferrer">
            {link.label}
          </a>
        </li>
      ))}
      {files.map((file) => (
        <li key={`file:${file.name}`}>
          {file.url ? (
            <a href={safeHref(file.url) ?? undefined} target="_blank" rel="noopener noreferrer">
              {file.name}
            </a>
          ) : (
            <code>{file.name}</code>
          )}
          {file.note && <small>{file.note}</small>}
        </li>
      ))}
    </ul>
  );
}

function hasRecord(step: ProjectStep): boolean {
  return Boolean(step.summary || step.outcome) || step.attempts.length > 0 || step.findings.length + step.changes.length + step.files.length + step.links.length + step.checks.length > 0;
}

/** What one step did, with what, what came out of it, the tests it ran, and its errors and what followed. */
function StepDetails({ step, project, now }: { step: ProjectStep; project: Project; now: Date }) {
  const kind = projectSteps[step.kind];
  const error = stepError(step);
  const recovery = recoveryOf(step, project, now);
  return (
    <>
      {(step.summary || step.outcome) && (
        <Detail title="Qué se hizo">
          {step.kind === "plan" && step.round > 1 && step.summary && <p className="project-note">Este plan reemplaza al de la vuelta {step.round - 1}.</p>}
          {step.summary && <p>{step.summary}</p>}
          {step.outcome && <p className="project-note">{step.outcome}</p>}
        </Detail>
      )}
      <Detail title="Herramienta">
        <p className="project-tool">
          <Glyph name={kind.glyph} />
          {toolOf(step)}
        </p>
      </Detail>
      {step.findings.length > 0 && (
        <Detail title={kind.findings ?? "Resultados"}>
          <ul className="project-findings">
            {step.findings.map((finding, index) => (
              <li key={index}>
                {finding.status && <Badge {...findingStates[finding.status]} />}
                <span>{finding.text}</span>
                {finding.evidence && <small>{finding.evidence}</small>}
              </li>
            ))}
          </ul>
        </Detail>
      )}
      {step.changes.length > 0 && (
        <Detail title={kind.changes ?? "Cambios"}>
          <ul className="project-changes">
            {step.changes.map((change, index) => (
              <li key={index}>{change}</li>
            ))}
          </ul>
        </Detail>
      )}
      {step.files.length + step.links.length > 0 && (
        <Detail title="Archivos y links">
          <Links links={step.links} files={step.files} />
        </Detail>
      )}
      {step.checks.length > 0 && (
        <Detail title="Pruebas">
          <ul className="project-checks">
            {step.checks.map((check, index) => (
              <li key={index}>
                <Badge label={check.exitCode === 0 ? "OK" : `Código ${check.exitCode}`} glyph={check.exitCode === 0 ? "check" : "cross"} tone={check.exitCode === 0 ? "green" : "red"} />
                <code>{check.command}</code>
                <small>{check.summary}</small>
              </li>
            ))}
          </ul>
        </Detail>
      )}
      {(error || recovery) && (
        <Detail title="Error y recuperación">
          {error && <p className="project-error">{error}</p>}
          {recovery && <p>{recovery}</p>}
        </Detail>
      )}
      {step.attempts.length > 1 && (
        <Detail title="Intentos">
          <ol className="project-attempts">
            {step.attempts.map((attempt, index) => (
              <li key={index}>{attemptLine(attempt, now)}</li>
            ))}
          </ol>
        </Detail>
      )}
    </>
  );
}

function StepRow({ step, project, now }: { step: ProjectStep; project: Project; now: Date }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const look = projectStates[step.state];
  const time = stepTime(step, now);
  const expandable = hasRecord(step) || recoveryOf(step, project, now) !== undefined;
  const head = (
    <>
      <span className="project-step-mark" aria-hidden="true">
        <Glyph name={look.glyph} size={14} />
      </span>
      <span className="project-step-text">
        <strong>{stepTitle(step)}</strong>
        {time && <small>{time}</small>}
      </span>
      {step.current && <span className="project-now">Paso actual</span>}
      <span className="project-step-state">{look.label}</span>
    </>
  );
  return (
    <li className="project-step" data-tone={look.tone} data-current={step.current} aria-current={step.current ? "step" : undefined}>
      {expandable ? (
        <button type="button" className="project-step-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          {head}
          <Chevron className="project-chevron" />
        </button>
      ) : (
        <div className="project-step-head">{head}</div>
      )}
      {expandable && (
        <div id={bodyId} className="project-step-body" hidden={!open}>
          <StepDetails step={step} project={project} now={now} />
        </div>
      )}
    </li>
  );
}

function History({ project, now }: { project: Project; now: Date }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (project.history.length === 0) return null;
  return (
    <div className="project-history">
      <button type="button" className="project-history-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        Historial ({project.history.length})
        <Chevron className="project-chevron" />
      </button>
      <ol id={listId} hidden={!open}>
        {[...project.history].reverse().map((event) => (
          <li key={event.id}>
            <time dateTime={event.at}>{when(event.at, now)}</time>
            <span>{event.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

interface CardProps {
  project: Project;
  now: Date;
  busy: boolean;
  notice?: ActionOutcome;
  onAction(project: Project, action: ProjectAction): void;
  onOpenChat(): void;
}

function ProjectCard({ project, now, busy, notice, onAction, onOpenChat }: CardProps) {
  const [open, setOpen] = useState(() => isActive(project));
  const headId = useId();
  const bodyId = useId();
  const look = projectStates[project.state];
  const { done, total } = progressOf(project);
  const resultHref = safeHref(project.result?.url);
  const asks = project.blocker?.kind === "question";
  return (
    <section className="set-section project" data-open={open} data-tone={look.tone}>
      <h3 className="set-head">
        <button type="button" id={headId} className="set-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <span className="set-glyph" aria-hidden="true">
            <Glyph name={project.kind === "app" ? "grid" : "bolt"} size={20} />
          </span>
          <span className="set-title">
            <span>{project.title}</span>
            <small>{statusLine(project, now)}</small>
          </span>
          <Badge {...look} />
          <Chevron className="set-chevron" />
        </button>
      </h3>
      <div id={bodyId} className="set-body" role="region" aria-labelledby={headId} inert={!open}>
        <div className="set-body-inner">
          <div className="project-body">
            <div className="project-meta">
              <p>
                <strong>
                  {done} de {total} {total === 1 ? "paso" : "pasos"}
                </strong>
                {project.ref ? ` · Tarea #${project.ref}` : " · App"} · Última actividad: {when(project.updatedAt, now)}
              </p>
              <ol className="project-track" aria-hidden="true">
                {project.steps.map((step) => (
                  <li key={step.id} data-tone={projectStates[step.state].tone} data-current={step.current} />
                ))}
              </ol>
            </div>
            {project.blocker && (
              <div className="project-alert surface" data-tone="orange">
                <Badge label={blockerLabels[project.blocker.kind]} glyph="pause" tone="orange" />
                {project.blocker.message && <p>{project.blocker.message}</p>}
                {blockerHint(project) && <p className="project-note">{blockerHint(project)}</p>}
              </div>
            )}
            {project.error && (
              <div className="project-alert surface" data-tone="red">
                <Badge label="Error" glyph="warning" tone="red" />
                <p>{project.error}</p>
              </div>
            )}
            <ol className="project-steps" aria-label={`Pasos de ${project.title}`}>
              {project.steps.map((step) => (
                <StepRow key={step.id} step={step} project={project} now={now} />
              ))}
            </ol>
            {project.result && (
              <div className="project-result surface" data-tone="green">
                <h4>Resultado</h4>
                {project.result.summary && <p>{project.result.summary}</p>}
                <Links links={project.result.links} files={project.result.files} />
              </div>
            )}
            {project.approvals.length > 0 && (
              <Detail title="Aprobaciones">
                <ul className="project-findings">
                  {project.approvals.map((approval) => (
                    <li key={approval.requestedAt + approval.description}>
                      <Badge {...approvalStates[approval.status]} />
                      <span>{approval.description}</span>
                    </li>
                  ))}
                </ul>
              </Detail>
            )}
            <History project={project} now={now} />
            {(project.actions.length > 0 || resultHref || asks) && (
              <div className="project-actions">
                {asks && (
                  <button type="button" className="tone-pill" data-tone="cyan" aria-label={`Abrir el chat para contestar la pregunta de ${project.title}`} onClick={onOpenChat}>
                    Abrir el chat
                  </button>
                )}
                {project.actions.map((action) => {
                  const button = projectActionPresentations[action];
                  return (
                    <button key={action} type="button" className="tone-pill" data-tone={button.tone} disabled={busy} aria-label={`${button.label} ${project.title}`} onClick={() => onAction(project, action)}>
                      <Glyph name={button.glyph} size={14} />
                      {button.label}
                    </button>
                  );
                })}
                {resultHref && (
                  <a className="tone-pill" data-tone="green" href={resultHref} target="_blank" rel="noopener noreferrer" aria-label={`Abrir el resultado de ${project.title}`}>
                    <Glyph name="upload" size={14} />
                    Abrir resultado
                  </a>
                )}
              </div>
            )}
            {notice && (
              <p className="project-notice" data-ok={notice.ok} role="status">
                {notice.message}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Looks at the server now, every `intervalMs` while the page is visible, and again as soon as it comes back or reconnects. */
function useVisibleRefresh(refresh: () => Promise<void>, intervalMs: number): void {
  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    look();
    const timer = setInterval(look, intervalMs);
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
 * Proyectos: the multi-step work JARVIS runs for the owner in the background, each step as the
 * runner recorded it. Nothing moves on its own: the screen only shows what the server says.
 */
export function ProjectsScreen({ onClose, embedded, initial, now }: Props) {
  const [view, setView] = useState<ProjectsView | "loading" | "failed">(initial ?? "loading");
  const [stale, setStale] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [notices, setNotices] = useState<Record<string, ActionOutcome>>({});
  const [busy, setBusy] = useState<string | null>(null);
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
  useVisibleRefresh(refresh, moving ? MOVING_REFRESH_MS : IDLE_REFRESH_MS);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  const act = async (project: Project, action: ProjectAction) => {
    if (action === "cancel" && !confirm(`¿Cancelar «${project.title}»? Se frena lo que esté haciendo y no sigue más.`)) return;
    setBusy(project.id);
    const outcome = await sendProjectAction(project, action);
    setNotices((current) => ({ ...current, [project.id]: outcome }));
    setBusy(null);
    await refresh();
  };

  const at = now ?? new Date();
  const projects = typeof view === "object" ? view.projects : [];
  const runnerDown = typeof view === "object" && !view.runnerOnline && projects.some((project) => project.kind === "task" && isActive(project));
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
          <p>El trabajo de varios pasos que JARVIS hace por vos en segundo plano, paso por paso, tal como lo registró.</p>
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
        {typeof view === "object" && projects.length === 0 && <p className="transfer-message">Todavía no hay proyectos. Cuando le pidas a JARVIS un trabajo de varios pasos, lo vas a seguir acá.</p>}
        {projects.length > 0 && (
          <ul className="project-list" aria-label="Proyectos">
            {projects.map((project) => (
              <li key={project.id}>
                <ProjectCard project={project} now={at} busy={busy === project.id} notice={notices[project.id]} onAction={(target, action) => void act(target, action)} onOpenChat={onClose} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </section>
  );
}
