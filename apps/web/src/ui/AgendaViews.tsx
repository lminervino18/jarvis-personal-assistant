import { useId, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { useDialogFocus } from "../hooks.js";
import { dayNumber, formatDay, longDay, startOfDay, type Day } from "../agenda/dates.js";
import {
  dayCount,
  durationLabel,
  hourRange,
  isPast,
  meetingLink,
  placeDay,
  repeatLabel,
  spansOn,
  timeLabel,
  timeOn,
  whenLabel,
  type Placed,
  type Span,
  type TimeOn,
} from "../agenda/layout.js";

/** What every view of the agenda draws from. */
export interface CalendarProps {
  zone: string;
  spans: readonly Span[];
  today: Day;
  now: number;
  /** Whether a day's events are loaded; until then it shows neither events nor «Día libre». */
  known(day: Day): boolean;
  onOpen(span: Span): void;
}

const MAX_DOTS = 3;
const MAX_CHIPS = 3;
const MAX_BANNERS = 2;
const GRID_HOUR_PX = 48;
const BLOCK_LINE_PX = 15;
const BLOCK_CHROME_PX = 24;

const toneOf = (span: Span) => (span.banner ? "violet" : "cyan");
const keyOf = (span: Span) => `${span.entry.id}:${span.start}`;

function countLabel(count: number): string {
  if (count === 0) return "libre";
  return count === 1 ? "1 evento" : `${count} eventos`;
}

/** Up to as many shown items as fit, leaving room for «+N» when some do not. */
function fitting<T>(items: readonly T[], max: number): { shown: readonly T[]; hidden: number } {
  const shown = items.length > max ? items.slice(0, max - 1) : items;
  return { shown, hidden: items.length - shown.length };
}

function Dots({ spans }: { spans: readonly Span[] }) {
  const { shown, hidden } = fitting(spans, MAX_DOTS);
  return (
    <span className="agenda-dots" aria-hidden="true">
      {shown.map((span) => (
        <i key={keyOf(span)} data-tone={toneOf(span)} />
      ))}
      {hidden > 0 && <b>+{hidden}</b>}
    </span>
  );
}

function dayAriaLabel(day: Day, count: number, known: boolean): string {
  return known ? `${longDay(day)}, ${countLabel(count)}` : longDay(day);
}

function BannerChip({ span, day, now, onOpen }: { span: Span; day: Day; now: number; onOpen(span: Span): void }) {
  return (
    <button
      type="button"
      className="agenda-chip"
      data-tone={toneOf(span)}
      data-banner="true"
      data-before={span.first < day}
      data-after={span.last > day}
      data-past={isPast(span, now)}
      title={span.entry.title}
      onClick={() => onOpen(span)}
    >
      {span.entry.title}
    </button>
  );
}

function EventBlock({ item, day, first, zone, now, onOpen }: { item: Placed; day: Day; first: number; zone: string; now: number; onOpen(span: Span): void }) {
  const { span } = item;
  const time = timeLabel(timeOn(span, day, zone));
  const minutes = item.bottom - item.top;
  const style = {
    top: `calc(${(item.top - first * 60) / 60} * var(--hour))`,
    height: `calc(${minutes / 60} * var(--hour) - 2px)`,
    left: `calc(${item.column} * 100% / ${item.columns})`,
    width: `calc(100% / ${item.columns} - 2px)`,
    "--lines": Math.max(1, Math.floor(((minutes / 60) * GRID_HOUR_PX - BLOCK_CHROME_PX) / BLOCK_LINE_PX)),
  } as CSSProperties;
  return (
    <button
      type="button"
      className="agenda-block"
      data-tone={toneOf(span)}
      data-short={minutes < 45}
      data-before={item.before}
      data-after={item.after}
      data-past={isPast(span, now)}
      style={style}
      title={`${span.entry.title} · ${time}`}
      aria-label={`${span.entry.title}, ${time}`}
      onClick={() => onOpen(span)}
    >
      <strong>{span.entry.title}</strong>
      <span>{time}</span>
    </button>
  );
}

/** Hours down the side and one column per day; all-day and long events in a row on top. */
export function TimeGrid({ days, onDay, ...props }: CalendarProps & { days: readonly Day[]; onDay?(day: Day): void }) {
  const { zone, spans, today, now, known, onOpen } = props;
  const hours = hourRange(days.filter(known), zone, spans);
  const { first, last } = hours;
  const columns = days.map((day) => ({
    day,
    placed: known(day) ? placeDay(day, zone, spans, hours) : [],
    banners: known(day) ? spansOn(day, spans).filter((span) => span.banner) : [],
  }));
  const labels = Array.from({ length: last - first }, (_, index) => first + index);
  const nowMinutes = (now - startOfDay(today, zone)) / 60_000;
  const showNow = days.includes(today) && nowMinutes >= first * 60 && nowMinutes <= last * 60;
  const bannerLimit = days.length > 1 ? MAX_BANNERS : Infinity;
  const style = { "--days": days.length } as CSSProperties;
  return (
    <div className="agenda-grid" style={style}>
      {onDay && (
        <div className="agenda-grid-row agenda-grid-head">
          <span />
          {days.map((day) => (
            <button key={day} type="button" className="agenda-grid-day" aria-current={day === today ? "date" : undefined} aria-label={`Ver el ${longDay(day)}`} onClick={() => onDay(day)}>
              <small>{formatDay(day, { weekday: "short" })}</small>
              <strong>{dayNumber(day)}</strong>
            </button>
          ))}
        </div>
      )}
      {columns.some((column) => column.banners.length > 0) && (
        <div className="agenda-grid-row agenda-allday">
          <span className="agenda-allday-label">Todo el día</span>
          {columns.map(({ day, banners: list }) => {
            const { shown, hidden } = fitting(list, bannerLimit);
            return (
              <ul key={day}>
                {shown.map((span) => (
                  <li key={keyOf(span)}>
                    <BannerChip span={span} day={day} now={now} onOpen={onOpen} />
                  </li>
                ))}
                {hidden > 0 && (
                  <li>
                    <button type="button" className="agenda-more" aria-label={`Ver los ${list.length} del ${longDay(day)}`} onClick={() => onDay?.(day)}>
                      +{hidden}
                    </button>
                  </li>
                )}
              </ul>
            );
          })}
        </div>
      )}
      <div className="agenda-grid-row agenda-grid-body" style={{ "--hours": last - first } as CSSProperties}>
        <ol className="agenda-hours" aria-hidden="true">
          {labels.map((hour) => (
            <li key={hour}>{`${String(hour).padStart(2, "0")}:00`}</li>
          ))}
        </ol>
        {columns.map(({ day, placed, banners: list }) => (
          <div key={day} className="agenda-column" data-today={day === today} aria-label={dayAriaLabel(day, placed.length + list.length, known(day))} role="group">
            {placed.map((item) => (
              <EventBlock key={keyOf(item.span)} item={item} day={day} first={first} zone={zone} now={now} onOpen={onOpen} />
            ))}
            {showNow && day === today && <span className="agenda-now" style={{ top: `calc(${(nowMinutes - first * 60) / 60} * var(--hour))` }} aria-hidden="true" />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The phone's week: seven days with a dot per event; the chosen day's list goes below. */
export function WeekStrip({ days, selected, onSelect, spans, today, known }: CalendarProps & { days: readonly Day[]; selected: Day; onSelect(day: Day): void }) {
  return (
    <div className="agenda-strip" role="group" aria-label="Días de la semana">
      {days.map((day) => {
        const list = known(day) ? spansOn(day, spans) : [];
        return (
          <button
            key={day}
            type="button"
            className="agenda-strip-day"
            aria-pressed={day === selected}
            aria-current={day === today ? "date" : undefined}
            aria-label={dayAriaLabel(day, list.length, known(day))}
            onClick={() => onSelect(day)}
          >
            <small>{formatDay(day, { weekday: "short" })}</small>
            <strong>{dayNumber(day)}</strong>
            <Dots spans={list} />
          </button>
        );
      })}
    </div>
  );
}

function chipTime(time: TimeOn): string {
  if (time.kind === "until") return `hasta ${time.end}`;
  return time.kind === "all-day" ? "" : time.start;
}

function MonthCell({ day, month, selected, wide, onSelect, onDay, ...props }: CalendarProps & { day: Day; month: string; selected: Day; wide: boolean; onSelect(day: Day): void; onDay(day: Day): void }) {
  const { spans, today, now, known, onOpen, zone } = props;
  const list = known(day) ? spansOn(day, spans) : [];
  const flags = { "data-outside": !day.startsWith(month), "data-today": day === today, "data-selected": day === selected };
  if (!wide) {
    return (
      <button type="button" className="agenda-cell" {...flags} aria-pressed={day === selected} aria-current={day === today ? "date" : undefined} aria-label={dayAriaLabel(day, list.length, known(day))} onClick={() => onSelect(day)}>
        <strong>{dayNumber(day)}</strong>
        <Dots spans={list} />
      </button>
    );
  }
  const { shown, hidden } = fitting(list, MAX_CHIPS);
  return (
    <div className="agenda-cell" {...flags}>
      <button type="button" className="agenda-cell-day" aria-current={day === today ? "date" : undefined} aria-label={`Ver el ${dayAriaLabel(day, list.length, known(day))}`} onClick={() => onDay(day)}>
        {dayNumber(day)}
      </button>
      <ul>
        {shown.map((span) => (
          <li key={keyOf(span)}>
            {span.banner ? (
              <BannerChip span={span} day={day} now={now} onOpen={onOpen} />
            ) : (
              <button type="button" className="agenda-chip" data-tone={toneOf(span)} data-past={isPast(span, now)} title={span.entry.title} onClick={() => onOpen(span)}>
                <time>{chipTime(timeOn(span, day, zone))}</time> {span.entry.title}
              </button>
            )}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" className="agenda-more" aria-label={`Ver los ${list.length} del ${longDay(day)}`} onClick={() => onDay(day)}>
          +{hidden} más
        </button>
      )}
    </div>
  );
}

/** The month in whole weeks: chips with «+N» on wide screens, dots on the phone with the chosen day's list below. */
export function MonthGrid({ days, ...props }: CalendarProps & { days: readonly Day[]; selected: Day; wide: boolean; onSelect(day: Day): void; onDay(day: Day): void }) {
  const month = props.selected.slice(0, 7);
  return (
    <div className="agenda-month" data-wide={props.wide}>
      <div className="agenda-weekdays" aria-hidden="true">
        {days.slice(0, 7).map((day) => (
          <span key={day}>{formatDay(day, { weekday: props.wide ? "short" : "narrow" })}</span>
        ))}
      </div>
      <div className="agenda-month-grid" role="group" aria-label="Días del mes">
        {days.map((day) => (
          <MonthCell key={day} day={day} month={month} {...props} />
        ))}
      </div>
    </div>
  );
}

function timeColumn(time: TimeOn): [string, string | null] {
  if (time.kind === "all-day") return ["Todo el día", null];
  if (time.kind === "from") return [time.start, "sigue"];
  if (time.kind === "until") return ["hasta", time.end];
  return [time.start, time.end];
}

function AgendaRow({ span, day, zone, now, onOpen }: { span: Span; day: Day; zone: string; now: number; onOpen(span: Span): void }) {
  const time = timeOn(span, day, zone);
  const [top, bottom] = timeColumn(time);
  const link = meetingLink(span.entry);
  const meta = [dayCount(span, day) ?? durationLabel(span), link ? null : span.entry.location].filter(Boolean).join(" · ");
  return (
    <li className="agenda-row" data-tone={toneOf(span)} data-past={isPast(span, now)}>
      <button type="button" className="agenda-row-main" onClick={() => onOpen(span)}>
        <span className="agenda-row-time" data-all-day={time.kind === "all-day"}>
          <strong>{top}</strong>
          {bottom && <small>{bottom}</small>}
        </span>
        <span className="agenda-row-text">
          <strong>{span.entry.title}</strong>
          {meta && <small>{meta}</small>}
        </span>
      </button>
      {link && (
        <a className="agenda-join" href={link} target="_blank" rel="noreferrer noopener">
          Entrar
        </a>
      )}
    </li>
  );
}

/** Every event of one day, readable in full: the list under the phone's week and month. */
export function DayAgenda({ day, ...props }: CalendarProps & { day: Day }) {
  const { spans, today, known } = props;
  const titleId = useId();
  const list = spansOn(day, spans);
  return (
    <section className="agenda-day" aria-labelledby={titleId}>
      <h3 id={titleId}>
        {day === today && <span className="agenda-day-today">Hoy</span>}
        {longDay(day)}
      </h3>
      {!known(day) ? (
        <p className="agenda-free">Cargando…</p>
      ) : list.length === 0 ? (
        <p className="agenda-free">Día libre</p>
      ) : (
        <ul>
          {list.map((span) => (
            <AgendaRow key={keyOf(span)} span={span} day={day} zone={props.zone} now={props.now} onOpen={props.onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** One event in full: when, how long, where, how often and its notes. Changes are asked to JARVIS. */
export function EventDetail({ span, zone, onClose }: { span: Span; zone: string; onClose(): void }) {
  const dialog = useRef<HTMLElement>(null);
  const titleId = useId();
  useDialogFocus(dialog);
  const { entry } = span;
  const link = meetingLink(entry);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onClose();
  };
  const facts: [string, string | null][] = [
    ["Cuándo", whenLabel(span, zone)],
    ["Duración", durationLabel(span)],
    ["Se repite", repeatLabel(entry.rrule)],
  ];
  return (
    <div className="agenda-detail-backdrop" onClick={onClose}>
      <section ref={dialog} className="agenda-detail" data-tone={toneOf(span)} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onClick={(event) => event.stopPropagation()} onKeyDown={onKeyDown}>
        <header>
          <span className="agenda-tag">{entry.allDay ? "Todo el día" : span.banner ? "Varios días" : timeLabel(timeOn(span, span.first, zone))}</span>
          <button type="button" className="build-done" onClick={onClose}>
            Cerrar
          </button>
        </header>
        <h3 id={titleId}>{entry.title}</h3>
        <dl>
          {facts.map(([name, value]) =>
            value ? (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ) : null,
          )}
          {entry.location && (
            <div>
              <dt>Dónde</dt>
              <dd>
                {link ? (
                  <a className="agenda-join" href={link} target="_blank" rel="noreferrer noopener">
                    Entrar a la reunión
                  </a>
                ) : (
                  entry.location
                )}
              </dd>
            </div>
          )}
          {entry.notes && (
            <div>
              <dt>Notas</dt>
              <dd className="agenda-notes">{entry.notes}</dd>
            </div>
          )}
        </dl>
        <p className="agenda-hint">Para moverlo o cancelarlo, pedíselo a JARVIS.</p>
      </section>
    </div>
  );
}
