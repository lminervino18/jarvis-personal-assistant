import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "../cards/DocumentCard.js";
import { useDialogFocus } from "../hooks.js";
import {
  addDays,
  byColumn,
  cardMeta,
  COLUMNS,
  fetchBoard,
  fetchCalendar,
  formatTime,
  formatUsd,
  formatWhen,
  MOVE_LABELS,
  moveCard,
  movesFor,
  upcomingMeetings,
  weekDays,
  weekLabel,
  weekStart,
  type Board,
  type BoardCard,
  type CalendarEntry,
  type MoveTarget,
} from "../work/api.js";

const BOARD_REFRESH_MS = 20_000;
const CALENDAR_REFRESH_MS = 60_000;
const COPIED_MS = 2_000;

type View = "board" | "calendar";

function Moves({ card, onMoved }: { card: BoardCard; onMoved(): void }) {
  const [asking, setAsking] = useState<"meeting" | "paid" | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (to: MoveTarget, extras: { amountUsd?: number; meetingAt?: string } = {}) => {
    setBusy(true);
    const ok = await moveCard(card.id, to, extras);
    setBusy(false);
    if (ok) {
      setAsking(null);
      onMoved();
    }
  };

  const choose = (to: MoveTarget) => {
    if (to === "meeting" || to === "paid") {
      setValue("");
      setAsking(to);
    } else void send(to);
  };

  const confirm = () => {
    if (asking === "paid") {
      const amount = Number(value.replace(",", "."));
      if (amount > 0) void send("paid", { amountUsd: amount });
    } else if (asking === "meeting") {
      void send("meeting", value ? { meetingAt: new Date(value).toISOString() } : {});
    }
  };

  return (
    <div className="work-moves">
      {asking ? (
        <div className="work-ask">
          <label>
            {asking === "paid" ? "¿Cuánto cobraste? (USD)" : "¿Cuándo es la reunión?"}
            <input
              type={asking === "paid" ? "number" : "datetime-local"}
              inputMode={asking === "paid" ? "decimal" : undefined}
              min={asking === "paid" ? 1 : undefined}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="work-ask-actions">
            <button type="button" className="work-chip" onClick={() => setAsking(null)} disabled={busy}>
              Cancelar
            </button>
            <button type="button" className="work-chip work-chip-primary" onClick={confirm} disabled={busy || (asking === "paid" && !(Number(value.replace(",", ".")) > 0))}>
              {asking === "paid" ? "Guardar" : value ? "Agendar" : "Sin fecha"}
            </button>
          </div>
        </div>
      ) : (
        <div className="work-chips" role="group" aria-label="Mover a">
          {movesFor(card).map((to) => (
            <button key={to} type="button" className={`work-chip${to === "lost" ? " work-chip-lost" : ""}`} onClick={() => choose(to)} disabled={busy}>
              {MOVE_LABELS[to]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Card({ card, onMoved }: { card: BoardCard; onMoved(): void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const sendable = card.column === "possible" && card.proposal && card.url;
  const copyAndOpen = () => {
    void copyText(card.proposal as string);
    window.open(card.url as string, "_blank", "noopener");
    void moveCard(card.id, "sent").then((moved) => moved && onMoved());
  };

  return (
    <li className="work-card" data-open={open}>
      <button type="button" className="work-card-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong>{card.title}</strong>
        <span>{cardMeta(card)}</span>
        {card.meeting && <span className="work-card-meeting">Reunión: {formatWhen(card.meeting.startUtc)}</span>}
      </button>
      {sendable && (
        <div className="work-card-send">
          <button type="button" className="work-chip work-chip-primary" onClick={copyAndOpen}>
            Copiar y abrir
          </button>
        </div>
      )}
      {open && (
        <div className="work-card-body">
          <p>{card.summary}</p>
          {card.column === "possible" && <p className="work-card-reason">{card.reason}</p>}
          <div className="work-card-links">
            {card.url && (
              <a href={card.url} target="_blank" rel="noreferrer noopener">
                Abrir el pedido
              </a>
            )}
            {card.meeting?.location && (
              <a href={card.meeting.location} target="_blank" rel="noreferrer noopener">
                Entrar a la reunión
              </a>
            )}
          </div>
          {card.proposal && (
            <div className="work-proposal">
              <div className="work-proposal-head">
                <span>Propuesta</span>
                <button type="button" className="work-chip" onClick={() => void copyText(card.proposal as string).then(setCopied)}>
                  {copied ? "Copiada" : "Copiar"}
                </button>
              </div>
              <p>{card.proposal}</p>
            </div>
          )}
          <Moves card={card} onMoved={onMoved} />
        </div>
      )}
    </li>
  );
}

function BoardView() {
  const [board, setBoard] = useState<Board | "loading" | "failed">("loading");
  const refresh = useCallback(() => void fetchBoard().then((next) => setBoard(next ?? "failed")), []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, BOARD_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (board === "loading") return <p className="transfer-message">Cargando…</p>;
  if (board === "failed") return <p className="transfer-message">No pude traer el tablero. Probá de nuevo en un rato.</p>;
  const columns = byColumn(board.cards);
  const next = upcomingMeetings(board.cards, new Date())[0];
  return (
    <>
      <div className="work-summary">
        <div>
          <span>Cobrado en {board.month}</span>
          <strong>{formatUsd(board.paidThisMonthUsd)}</strong>
        </div>
        <div>
          <span>Próxima reunión</span>
          <strong>{next?.meeting ? `${formatWhen(next.meeting.startUtc)} · ${next.title}` : "Ninguna"}</strong>
        </div>
      </div>
      <div className="work-columns">
        {COLUMNS.map((column) => (
          <section key={column.id} className="work-column" aria-label={column.label}>
            <h3>
              {column.label}
              <span>{columns[column.id].length}</span>
            </h3>
            {columns[column.id].length === 0 ? (
              <p className="work-empty">{column.id === "possible" ? "Los pedidos que encuentre JARVIS aparecen acá." : "Vacío"}</p>
            ) : (
              <ul>
                {columns[column.id].map((card) => (
                  <Card key={card.id} card={card} onMoved={refresh} />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function CalendarView() {
  const [start, setStart] = useState(() => weekStart(new Date()));
  const [events, setEvents] = useState<CalendarEntry[] | "loading" | "failed">("loading");
  const refresh = useCallback(() => void fetchCalendar(start, addDays(start, 7)).then((next) => setEvents(next ?? "failed")), [start]);
  useEffect(() => {
    setEvents("loading");
    refresh();
    const timer = setInterval(refresh, CALENDAR_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const today = new Date().toDateString();
  return (
    <>
      <div className="work-week">
        <button type="button" className="work-chip" aria-label="Semana anterior" onClick={() => setStart(addDays(start, -7))}>
          ‹
        </button>
        <strong>{weekLabel(start)}</strong>
        <button type="button" className="work-chip" aria-label="Semana siguiente" onClick={() => setStart(addDays(start, 7))}>
          ›
        </button>
        <button type="button" className="work-chip" onClick={() => setStart(weekStart(new Date()))}>
          Hoy
        </button>
      </div>
      {events === "loading" && <p className="transfer-message">Cargando…</p>}
      {events === "failed" && <p className="transfer-message">No pude traer la agenda. Probá de nuevo en un rato.</p>}
      {Array.isArray(events) && (
        <ol className="work-days">
          {weekDays(start, events).map(({ date, events: day }) => (
            <li key={date.toISOString()} className="work-day" data-today={date.toDateString() === today}>
              <h3>{date.toLocaleDateString("es-AR", { weekday: "long", day: "numeric" })}</h3>
              {day.length === 0 ? (
                <p className="work-empty">Libre</p>
              ) : (
                <ul>
                  {day.map((event) => (
                    <li key={`${event.id}:${event.startUtc}`} className="work-event" data-work={event.work}>
                      <span className="work-event-time">{event.allDay ? "Todo el día" : formatTime(event.startUtc)}</span>
                      <span className="work-event-title">{event.title}</span>
                      {event.location?.startsWith("https://") && (
                        <a href={event.location} target="_blank" rel="noreferrer noopener">
                          Entrar
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

interface Props {
  onClose(): void;
  embedded?: boolean;
}

/**
 * Trabajo: the freelance clients board, from the requests JARVIS finds to the ones paid, and the
 * agenda with the client meetings. The owner moves the clients; it refreshes on its own.
 */
export function WorkScreen({ onClose, embedded }: Props) {
  const [view, setView] = useState<View>("board");
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, !embedded);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  return (
    <section
      ref={dialog}
      className={`build work${embedded ? " build-embedded" : ""}`}
      {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })}
      aria-labelledby="work-title"
    >
      <header className="build-header">
        <div>
          <h2 id="work-title">Trabajo</h2>
          <p>Tus clientes freelance, desde los pedidos que encuentra JARVIS hasta los cobrados, y tu agenda.</p>
        </div>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>
      <div className="publication-tabs" role="tablist" aria-label="Vista">
        <button type="button" role="tab" aria-selected={view === "board"} className="publication-tab" onClick={() => setView("board")}>
          Tablero
        </button>
        <button type="button" role="tab" aria-selected={view === "calendar"} className="publication-tab" onClick={() => setView("calendar")}>
          Calendario
        </button>
      </div>
      <div className="build-list work-list">{view === "board" ? <BoardView /> : <CalendarView />}</div>
    </section>
  );
}
