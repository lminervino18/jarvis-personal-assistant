import type { BuildChatMessage, BuildChatState, BuildSessionSummary, BuildToolEvent, ClientMessage, OutgoingServerMessage } from "@jarvis/contracts";

type BuildRequest = Extract<ClientMessage, { type: "build.request" }>;
type BuildSessionRequest = Extract<ClientMessage, { type: "build.session" }>;

interface DemoSession {
  summary: BuildSessionSummary;
  messages: BuildChatMessage[];
  state: BuildChatState;
}

const PROJECTS = [{ id: "jarvis", name: "JARVIS" }];

/**
 * Construir in the demo: fictitious sessions kept in memory that answer, ask (one or several options)
 * and can be created, renamed, interrupted and deleted, so the screen can be tried without a server.
 */
export class DemoBuild {
  private readonly sessions: DemoSession[];
  private current: string;
  private nextId = 1;
  private created = 0;

  constructor(
    private readonly now: () => Date,
    private readonly emit: (message: OutgoingServerMessage) => void,
    private readonly later: (step: number, action: () => void) => void,
  ) {
    this.sessions = this.seed();
    this.current = this.sessions[0]!.summary.id;
  }

  list(sessionId?: string): void {
    const session = this.find(sessionId) ?? this.find(this.current) ?? this.sessions[0];
    if (!session) {
      this.emit({ type: "build.chat", sessions: [], projects: PROJECTS, messages: [], state: { status: "idle", steps: [] } });
      return;
    }
    this.current = session.summary.id;
    this.emit({ type: "build.chat", sessionId: session.summary.id, sessions: this.summaries(), projects: PROJECTS, messages: session.messages, state: session.state });
  }

  request(message: BuildRequest): void {
    const session = this.find(message.sessionId) ?? this.find(this.current) ?? this.create();
    if (message.answerTo !== undefined && session.messages.some((item) => item.role === "owner" && item.id > message.answerTo!)) return;
    const owner = this.post(session, "owner", message.text);
    this.set(session, { status: "thinking", steps: [] });
    this.update(session, [owner]);
    this.later(2, () => {
      if (session.state.status !== "thinking") return;
      const reply = this.post(session, "assistant", `Modo demo: recibí «${message.text.split("\n")[0]}». En el servidor, acá trabaja una sesión de Claude Code sobre JARVIS.`);
      this.set(session, { status: "idle", steps: [] });
      this.update(session, [reply]);
    });
  }

  stop(sessionId?: string): void {
    const session = this.find(sessionId) ?? this.find(this.current);
    if (!session || (session.state.status !== "thinking" && session.state.status !== "working")) return;
    const stopped = this.post(session, "assistant", "Listo, frené.");
    this.set(session, { status: "idle", steps: [] });
    this.update(session, [stopped]);
  }

  session(message: BuildSessionRequest): void {
    const session = this.find(message.sessionId);
    if (message.action === "create") {
      this.list(this.create().summary.id);
      return;
    }
    if (!session) return;
    if (message.action === "rename" && message.name) session.summary = { ...session.summary, name: message.name.trim().slice(0, 60) };
    if (message.action === "retry") this.set(session, { status: "idle", steps: [] });
    if (message.action === "end") this.sessions.splice(this.sessions.indexOf(session), 1);
    const shown = this.find(this.current);
    if (shown) this.update(shown, []);
  }

  private create(): DemoSession {
    this.created += 1;
    const at = this.now().toISOString();
    const session: DemoSession = { summary: { id: `nueva-${this.created}`, name: `Sesión ${this.sessions.length + 1}`, project: "jarvis", status: "idle", work: false, createdAt: at, updatedAt: at }, messages: [], state: { status: "idle", steps: [] } };
    this.sessions.unshift(session);
    return session;
  }

  private find(id: string | undefined): DemoSession | undefined {
    return id ? this.sessions.find((session) => session.summary.id === id) : undefined;
  }

  private summaries(): BuildSessionSummary[] {
    return this.sessions.map((session) => session.summary);
  }

  private post(session: DemoSession, role: BuildChatMessage["role"], text: string, extra: Partial<BuildChatMessage> = {}): BuildChatMessage {
    const message: BuildChatMessage = { id: this.nextId++, role, text, at: this.now().toISOString(), ...extra };
    session.messages.push(message);
    return message;
  }

  private set(session: DemoSession, state: BuildChatState): void {
    session.state = state;
    session.summary = { ...session.summary, status: state.status, updatedAt: this.now().toISOString() };
  }

  private update(session: DemoSession, messages: BuildChatMessage[]): void {
    this.emit({ type: "build.update", sessionId: session.summary.id, sessions: this.summaries(), messages: session.summary.id === this.current ? messages : [], state: session.state });
  }

  private seed(): DemoSession[] {
    const at = this.now().toISOString();
    const summary = (id: string, name: string, status: BuildSessionSummary["status"], work = false): BuildSessionSummary => ({ id, name, project: "jarvis", status, work, createdAt: at, updatedAt: at });
    const tool = (text: string, event: BuildToolEvent): Partial<BuildChatMessage> => ({ tool: event, text });

    const weather: DemoSession = { summary: summary("clima", "Tarjeta del clima", "working", true), messages: [], state: { status: "idle", steps: [] } };
    const earlier = ["Agregá un botón para repetir la última respuesta", "Que el botón tenga un ícono, no texto", "Hacelo un poco más chico en el celular"];
    for (const [index, text] of earlier.entries()) {
      this.post(weather, "owner", text);
      this.post(weather, "tool", `Lee apps/web/src/ui/Message${index}.tsx`, tool(`Lee apps/web/src/ui/Message${index}.tsx`, { name: "Read", status: "ok" }));
      this.post(weather, "tool", `Edita apps/web/src/ui/Message${index}.tsx`, tool(`Edita apps/web/src/ui/Message${index}.tsx`, { name: "Edit", status: "ok", files: [`apps/web/src/ui/Message${index}.tsx`] }));
      this.post(weather, "assistant", `Listo: ${text.toLowerCase()}. Corrí los chequeos, el revisor lo aprobó y ya está publicado. En el celular se ve igual que en la computadora, solo que más compacto para que no tape el texto de la respuesta.`);
    }
    this.post(weather, "owner", "Que las tarjetas del clima muestren la sensación térmica");
    this.post(weather, "assistant", "Entendí: sumo la sensación térmica a la tarjeta del clima. Leo cómo se arma, la agrego, corro los chequeos y lo hago revisar.");
    this.post(weather, "tool", "Lee apps/web/src/cards/WeatherCard.tsx", { tool: { name: "Read", status: "ok" } });
    this.post(weather, "tool", "Edita apps/web/src/cards/WeatherCard.tsx", { tool: { name: "Edit", status: "ok", files: ["apps/web/src/cards/WeatherCard.tsx"] } });
    this.post(weather, "tool", "Corre los chequeos: Lint, tipos y tests", { tool: { name: "Bash", status: "running", input: "pnpm check" } });
    this.set(weather, {
      status: "working",
      work: true,
      activity: "Corriendo los chequeos…",
      steps: [
        { text: "Leer cómo se arma la tarjeta del clima", status: "completed" },
        { text: "Agregar la sensación térmica", status: "completed" },
        { text: "Corriendo los chequeos", status: "in_progress" },
        { text: "Revisar con el revisor", status: "pending" },
        { text: "Publicar", status: "pending" },
      ],
    });

    const doubts: DemoSession = { summary: summary("dudas", "Preguntas", "asking"), messages: [], state: { status: "idle", steps: [] } };
    this.post(doubts, "owner", "Agregá el pronóstico extendido");
    this.post(doubts, "assistant", "¿Dónde lo querés?", { options: ["En la tarjeta del clima", "En una tarjeta aparte"] });
    this.set(doubts, { status: "asking", steps: [] });

    const calls: DemoSession = { summary: summary("voz", "Llamadas", "asking", true), messages: [], state: { status: "idle", steps: [] } };
    this.post(calls, "owner", "Rediseñá los avisos de las llamadas");
    this.post(calls, "assistant", "¿En qué pantallas los querés?", { options: ["Chat", "Agenda", "Construir", "Configuración"], multiple: true });
    this.post(calls, "assistant", "¿Qué estilo?\n\n- **Sobrio**: pocos colores y sin animaciones\n- **Llamativo**: con color y un pulso suave", { options: ["Sobrio", "Llamativo"] });
    this.set(calls, { status: "asking", steps: [] });

    const cover: DemoSession = { summary: summary("portada", "Rediseño completo de la portada con modo oscuro", "waiting"), messages: [], state: { status: "idle", steps: [] } };
    this.post(cover, "owner", "Pasá la portada a modo oscuro");
    this.post(cover, "assistant", "Se terminó el uso del plan de Claude. Sigo solo a las 18:00.");
    this.set(cover, { status: "waiting", activity: "Se terminó el uso del plan", resumeAt: new Date(this.now().getTime() + 3 * 3_600_000).toISOString(), steps: [] });

    const files: DemoSession = { summary: summary("archivos", "Archivos grandes", "idle"), messages: [], state: { status: "idle", steps: [] } };
    return [weather, doubts, calls, cover, files];
  }
}
