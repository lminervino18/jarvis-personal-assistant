import { renderToStaticMarkup } from "react-dom/server";
import type { BuildChatMessage, BuildChatState, BuildSessionSummary } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import type { BuildChat } from "../conversation/session.js";
import { activitySummary, groupThread } from "./BuildActivity.js";
import { answerText, answersOnTap, openQuestions, togglePick } from "./BuildQuestion.js";
import { BuildScreen, buildProgress, buildStatusLine } from "./BuildScreen.js";
import { BuildTabs, sessionBusy } from "./BuildTabs.js";
import { appendDictation } from "./dictation.js";

const idle: BuildChatState = { status: "idle", steps: [] };

const render = (over: { online?: boolean; dictation?: "idle" | "recording" | "transcribing"; chat?: BuildChat } = {}) =>
  renderToStaticMarkup(
    <BuildScreen
      chat={over.chat ?? { sessions: [], projects: [], messages: [], state: idle }}
      online={over.online ?? true}
      notice={null}
      dictation={over.dictation ?? "idle"}
      dictated={null}
      levels={() => ({ input: 0 })}
      onDictate={() => {}}
      onDictationStop={() => {}}
      onDictationCancel={() => {}}
      onRefresh={() => {}}
      onRequest={() => true}
      onStop={() => {}}
      onClose={() => {}}
    />,
  );

const micTag = (html: string) => /<button[^>]*aria-label="Dictar[^"]*"[^>]*>/.exec(html)?.[0];

describe("BuildScreen dictation", () => {
  it("shows the dictate button in the composer", () => {
    expect(micTag(render())).toBeDefined();
    expect(micTag(render())).not.toContain("disabled");
  });

  it("disables the button when offline", () => {
    expect(micTag(render({ online: false }))).toContain("disabled");
  });

  it("swaps the field for the dictation bar while recording", () => {
    const html = render({ dictation: "recording" });
    expect(micTag(html)).toBeUndefined();
    expect(html).toContain("Cancelar dictado");
  });
});

describe("BuildScreen as a conversation", () => {
  it("offers a question's answers as buttons until the owner answers", () => {
    const question = { id: 2, role: "assistant" as const, text: "¿De qué color?", at: "2026-12-07T10:00:00Z", options: ["Azul", "Rojo"] };
    const owner = { id: 1, role: "owner" as const, text: "Cambiá el botón", at: "2026-12-07T09:59:00Z" };
    const asked = render({ chat: { sessions: [], projects: [], messages: [owner, question], state: idle } });
    expect(asked).toContain('class="tone-pill build-option"');
    expect(asked).toMatch(/aria-pressed="false"[^>]*>Azul<\/button>/);
    expect(asked).not.toContain("Responder");
    expect(asked).toContain("O contestá con tus palabras");

    const answered = render({ chat: { sessions: [], projects: [], messages: [owner, question, { id: 3, role: "owner", text: "Azul", at: "2026-12-07T10:01:00Z" }], state: idle } });
    expect(answered).not.toContain('class="tone-pill build-option"');
  });

  it("shows the owner's messages and the agent's answers, including copyable code blocks and secret fields", () => {
    const html = render({
      chat: {
        sessions: [],
        projects: [],
        messages: [
          { id: 1, role: "owner", text: "Agregá un botón", at: "2026-11-28T10:00:00Z" },
          { id: 2, role: "assistant", text: "Listo, ya está **publicado**.\n\n```env\nPORT=8080\n```", at: "2026-11-28T10:05:00Z", secret: "azure-token" },
        ],
        state: idle,
      },
    });
    expect(html).toContain("Agregá un botón");
    expect(html).toContain('class="build-markdown markdown"');
    expect(html).toContain('<figure class="code-block">');
    expect(html).toContain("PORT=8080");
    expect(html).toContain("Copiar");
    expect(html).toContain("<strong>publicado</strong>");
    expect(html).toContain('type="password"');
    expect(html).not.toContain("ver cambios");
  });

  it("lets the owner pick several answers and send them once, and restores an open question from the messages alone", () => {
    const owner = { id: 1, role: "owner" as const, text: "Rediseñá la app", at: "2026-12-07T09:59:00Z" };
    const screens = { id: 2, role: "assistant" as const, text: "¿Qué pantallas?", at: "2026-12-07T10:00:00Z", options: ["Chat", "Agenda", "Construir"], multiple: true };
    const style = { id: 3, role: "assistant" as const, text: "¿Qué estilo?\n\n- **Sobrio**: Pocos colores", at: "2026-12-07T10:00:00Z", options: ["Sobrio", "Llamativo"] };
    const html = render({ chat: { sessions: [], projects: [], messages: [owner, screens], state: idle } });
    expect(html).toContain("Podés elegir varias.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Responder<\/button>/);

    expect(openQuestions([owner, screens, style]).map((question) => question.id)).toEqual([2, 3]);
    expect(openQuestions([owner, screens, { id: 4, role: "owner", text: "Chat", at: owner.at }])).toEqual([]);
    expect(answersOnTap([screens])).toBe(false);
    expect(answersOnTap([style])).toBe(true);
    expect(answersOnTap([screens, style])).toBe(false);

    let picks = togglePick({}, screens, "Construir");
    picks = togglePick(picks, screens, "Chat");
    picks = togglePick(picks, screens, "Construir");
    picks = togglePick(picks, screens, "Agenda");
    expect(answerText([screens], picks)).toBe("Chat, Agenda");
    picks = togglePick(togglePick(picks, style, "Sobrio"), style, "Llamativo");
    expect(answerText([screens, style], picks)).toBe("¿Qué pantallas? → Chat, Agenda\n¿Qué estilo? → Llamativo");
  });

  it("shows the steps as a progress bar, what it is doing and a way to stop it", () => {
    const state: BuildChatState = {
      status: "working",
      activity: "Corriendo los chequeos…",
      steps: [
        { text: "Leer", status: "completed" },
        { text: "Corriendo los chequeos", status: "in_progress" },
        { text: "Publicar", status: "pending" },
      ],
    };
    expect(buildProgress(state)).toBeCloseTo(1 / 3);
    const html = render({ chat: { sessions: [], projects: [], messages: [], state } });
    expect(html).toContain('aria-valuenow="33"');
    expect(html).toContain("Corriendo los chequeos…");
    expect(html).toContain("1 de 3");
    expect(html).toContain("Interrumpir");
  });

  it("shows no progress box once everything is done and nothing is happening", () => {
    const done: BuildChatState = { status: "idle", steps: [{ text: "Hacer el cambio", status: "completed" }] };
    expect(render({ chat: { sessions: [], projects: [], messages: [], state: done } })).not.toContain("build-status");
  });

  it("says when it publishes, what a wait is for only when the server says so, and when it is not running", () => {
    expect(buildStatusLine({ status: "idle", steps: [], publication: { status: "running", step: "deploy", title: "feat: x" } })).toBe("Publicando: desplegando…");
    const now = new Date(2026, 10, 28, 10, 0);
    const resumeAt = new Date(2026, 10, 28, 14, 0).toISOString();
    expect(buildStatusLine({ status: "waiting", steps: [], resumeAt, activity: "Se terminó el uso del plan" }, now)).toBe("Se terminó el uso del plan: sigo solo a las 14:00.");
    expect(buildStatusLine({ status: "waiting", steps: [], resumeAt, activity: "Se cortó la sesión" }, now)).toBe("Se cortó la sesión: sigo solo a las 14:00.");
    expect(buildStatusLine({ status: "waiting", steps: [], resumeAt }, now)).toBe("En pausa: sigo solo a las 14:00.");
    expect(buildStatusLine({ status: "offline", steps: [] })).toContain("no está corriendo");
    expect(buildStatusLine(idle)).toBeNull();
    expect(render()).not.toContain("build-status");
  });
});

describe("BuildScreen with sessions", () => {
  const at = "2026-12-18T10:00:00Z";
  const session = (id: string, name: string, status: BuildSessionSummary["status"]): BuildSessionSummary => ({ id, name, project: "jarvis", status, work: status === "working", createdAt: at, updatedAt: at });
  const withSessions = (messages: BuildChatMessage[], state: BuildChatState): BuildChat => ({
    sessionId: "a",
    sessions: [session("a", "Botones", "working"), session("b", "Preguntas", "error")],
    projects: [{ id: "jarvis", name: "JARVIS" }],
    messages,
    state,
  });
  const renderWith = (chat: BuildChat) =>
    renderToStaticMarkup(
      <BuildScreen chat={chat} online notice={null} dictation="idle" dictated={null} levels={() => ({ input: 0 })} onDictate={() => {}} onDictationStop={() => {}} onDictationCancel={() => {}} onRefresh={() => {}} onRequest={() => true} onStop={() => {}} onSession={() => {}} onClose={() => {}} />,
    );

  it("shows each session as a tab with a status dot, only the title above them, and «⋯» on the selected one", () => {
    const html = renderWith(withSessions([], { status: "working", steps: [], work: true }));
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*aria-controls="build-panel"/);
    expect(html).toContain('aria-label="Trabajando"');
    expect(html).toContain('aria-label="Con error"');
    expect(html).toContain('role="tabpanel"');
    expect(html.match(/build-tab-more/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Opciones de «Botones»" aria-haspopup="menu" aria-expanded="false"');
    expect(html).not.toContain("Sesiones de Claude Code en el servidor");
    expect(html).not.toContain("Terminar sesión");
    expect(html).not.toContain("build-session-bar");
    expect(html).toMatch(/<header class="build-header"><h2 id="build-title">Construir<\/h2>/);
  });

  it("opens every new session on JARVIS with «Nueva», without asking for a project, and keeps closed tabs under «Cerradas»", () => {
    const tabs = (hidden: string[]) =>
      renderToStaticMarkup(
        <BuildTabs sessions={[session("a", "Botones", "working"), session("b", "Preguntas", "idle"), session("c", "Llamadas", "working")]} current="a" hidden={hidden} online panelId="p" onSelect={() => {}} onReopen={() => {}} onCreate={() => {}} onRename={() => {}} onHide={() => {}} onDelete={() => {}} />,
      );
    const all = tabs([]);
    expect(all).toMatch(/<button type="button" class="tone-pill build-new"><span aria-hidden="true">\+<\/span> Nueva<\/button>/);
    expect(all).not.toContain("build-picker");
    expect(all).not.toContain("Cerradas");
    const closed = tabs(["b", "c", "a"]);
    expect(closed).toContain("Cerradas (2)");
    expect(closed).toContain(">Botones<");
    expect(closed).not.toContain(">Llamadas<");
    expect(closed).not.toContain('id="build-closed-list"');
    expect(sessionBusy(session("c", "Llamadas", "working"))).toBe(true);
    expect(sessionBusy({ ...session("b", "Preguntas", "idle"), publishing: true })).toBe(true);
    expect(sessionBusy(session("b", "Preguntas", "asking"))).toBe(false);
  });

  it("folds the agent's actions into a block that opens to each command, its files and output", () => {
    const tool = (id: number, text: string, event: BuildChatMessage["tool"]): BuildChatMessage => ({ id, role: "tool", text, at, ...(event ? { tool: event } : {}) });
    const messages: BuildChatMessage[] = [
      { id: 1, role: "owner", text: "Agregá un botón", at },
      tool(2, "Edita apps/web/a.ts", { name: "Edit", status: "ok", files: ["apps/web/a.ts"] }),
      tool(3, "Corre los chequeos", { name: "Bash", status: "error", input: "pnpm check", output: "1 failed" }),
      { id: 4, role: "assistant", text: "Arreglo el test.", at },
    ];
    expect(activitySummary(messages.slice(1, 3))).toBe("2 acciones · 1 archivo editado · 1 con error");
    expect(activitySummary([tool(5, "2 archivos cambiados en esta sesión", { name: "cambios", status: "ok", files: ["a.ts", "b.ts"] })])).toBe("2 archivos cambiados en esta sesión");
    expect(groupThread(messages).map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    const html = renderWith(withSessions(messages, { status: "idle", steps: [] }));
    expect(html).toContain("2 acciones · 1 archivo editado · 1 con error");
    expect(html).not.toMatch(/<details[^>]*class="build-activity[^"]*"[^>]*open/);
    expect(html).toContain("<code>pnpm check</code>");
    expect(html).toContain("1 failed");

    const live = renderWith(withSessions(messages.slice(0, 3), { status: "working", steps: [], work: true }));
    expect(live).toMatch(/<details[^>]*class="build-activity[^"]*"[^>]*open/);
  });

  it("says when a session waits in line or stopped with an error, and offers a retry", () => {
    expect(buildStatusLine({ status: "queued", steps: [] })).toContain("En cola");
    expect(buildStatusLine({ status: "thinking", steps: [] })).toBe("Pensando…");
    expect(buildStatusLine({ status: "asking", steps: [] })).toBeNull();
    const html = renderWith(withSessions([], { status: "error", steps: [], error: "El turno dejó de responder y lo corté." }));
    expect(html).toContain("El turno dejó de responder y lo corté. Tu pedido quedó guardado.");
    expect(html).toContain("Reintentar");
  });
});

describe("BuildScreen on a session from before every session was on JARVIS", () => {
  it("still names the repository on its tab", () => {
    const at = "2026-12-18T10:00:00Z";
    const chat: BuildChat = {
      sessionId: "r",
      sessions: [
        { id: "j", name: "Botones", project: "jarvis", projectName: "JARVIS", status: "idle", work: false, createdAt: at, updatedAt: at },
        { id: "r", name: "Portada", project: "gh-owner-portfolio", projectName: "owner/portfolio", status: "thinking", work: false, createdAt: at, updatedAt: at },
      ],
      projects: [{ id: "jarvis", name: "JARVIS" }],
      messages: [],
      state: { status: "thinking", steps: [] },
    };
    const html = renderToStaticMarkup(
      <BuildScreen chat={chat} online notice={null} dictation="idle" dictated={null} levels={() => ({ input: 0 })} onDictate={() => {}} onDictationStop={() => {}} onDictationCancel={() => {}} onRefresh={() => {}} onRequest={() => true} onStop={() => {}} onSession={() => {}} onClose={() => {}} />,
    );
    expect(html).toContain('<span class="build-tab-project">portfolio</span>');
    expect(html.match(/build-tab-project/g)).toHaveLength(1);
  });
});

describe("appendDictation", () => {
  it("keeps what was already written", () => {
    expect(appendDictation("Agregá un modo", "oscuro")).toBe("Agregá un modo oscuro");
    expect(appendDictation("Hola ", "mundo")).toBe("Hola mundo");
  });
  it("uses the dictation alone when the field is empty", () => {
    expect(appendDictation("  ", "hola")).toBe("hola");
  });
});
