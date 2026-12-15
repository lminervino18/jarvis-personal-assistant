import type { KeptAction, PhoneActions, PhoneOutcome } from "../phone/phone-actions.js";
import { toUtcIso, toZonedIso } from "../util/time.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "iphone" };
const SET_WAIT_MS = 8_000;
const PLACE_WAIT_MS = 20_000;
const LOCATION_WAIT_MS = 20_000;
const MIN_LEAD_MS = 30_000;
const PLACE_REMINDER_DAYS = 7;
const NO_PHONE = "La app de JARVIS en el iPhone no está disponible en este servidor.";
const PENDING_NOTE =
  "El iPhone no tiene JARVIS abierto ahora: queda en espera y se hace solo cuando el dueño abra la app. Decíselo; no afirmes que ya está hecho.";

function phone(ctx: ToolContext): PhoneActions | undefined {
  return ctx.services.phone;
}

function presentAlarm(ctx: ToolContext, action: Pick<KeptAction, "id" | "kind" | "payload" | "expiresAt">, state: string) {
  return {
    alarmId: action.id,
    kind: action.kind,
    at: toZonedIso(action.expiresAt, ctx.services.timezone),
    label: action.payload.label ?? null,
    state,
  };
}

function failed(outcome: Extract<PhoneOutcome, { state: "failed" }>) {
  return fail("upstream_error", `El iPhone no pudo: ${outcome.error}`);
}

export const phoneAlarmSet = defineTool({
  name: "phone_alarm_set",
  description:
    "Pone una alarma real en el iPhone del dueño, que suena como la del Reloj aunque esté en silencio o en Concentración y se apaga desde la pantalla bloqueada. Con 'at' es una alarma a esa hora (despertador); con 'minutes' es un temporizador que cuenta en la isla y la pantalla bloqueada. Usala para «despertame a las 7» o «avisame en 20 minutos»; para recordar algo con texto en una fecha usá reminders_create.",
  async execute(ctx, input) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    if ((input.at === undefined) === (input.minutes === undefined)) return fail("invalid_input", "Pasá 'at' para una alarma o 'minutes' para un temporizador, uno solo.");
    const fires = input.at ? new Date(toUtcIso(input.at)) : new Date(ctx.now().getTime() + (input.minutes ?? 0) * 60_000);
    if (fires.getTime() - ctx.now().getTime() < MIN_LEAD_MS) return fail("invalid_input", "Esa hora ya pasó o es demasiado cerca; pedí una hora futura.");
    const kind = input.at ? "alarm" : "timer";
    const payload = { at: fires.toISOString(), ...(input.label ? { label: input.label } : {}) };
    const outcome = await service.run(kind, payload, { waitMs: SET_WAIT_MS, expiresAt: fires });
    if (outcome.state === "failed") return failed(outcome);
    const alarm = presentAlarm(ctx, { id: outcome.id, kind, payload, expiresAt: fires.toISOString() }, outcome.state === "done" ? "set" : "waiting_for_iphone");
    return ok(SOURCE, [alarm], { note: outcome.state === "done" ? "Quedó puesta en el iPhone." : PENDING_NOTE });
  },
});

export const phoneAlarmList = defineTool({
  name: "phone_alarm_list",
  description: "Lista las alarmas y temporizadores que JARVIS puso en el iPhone y todavía no sonaron. No ve las que el dueño puso a mano en el Reloj.",
  async execute(ctx) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    const alarms = service.upcoming(["alarm", "timer"]).map((action) => presentAlarm(ctx, action, action.state === "done" ? "set" : "waiting_for_iphone"));
    return ok(SOURCE, alarms, { note: "Si el dueño borró una a mano en el iPhone, acá puede seguir figurando." });
  },
});

export const phoneAlarmCancel = defineTool({
  name: "phone_alarm_cancel",
  description: "Cancela una alarma o temporizador que JARVIS puso en el iPhone, con el alarmId de phone_alarm_set o phone_alarm_list.",
  async execute(ctx, input) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    const alarm = service.find(input.alarmId);
    if (!alarm || (alarm.kind !== "alarm" && alarm.kind !== "timer")) return fail("not_found", "No hay una alarma de JARVIS con ese id; buscala con phone_alarm_list.");
    if (!service.cancel(alarm.id)) return fail("invalid_input", "Esa alarma ya sonó, venció o estaba cancelada.");
    const outcome = await service.run("alarm_cancel", { alarmId: alarm.id }, { waitMs: SET_WAIT_MS, expiresAt: new Date(alarm.expiresAt) });
    if (outcome.state === "failed") return failed(outcome);
    return ok(SOURCE, [presentAlarm(ctx, alarm, "cancelled")], { note: outcome.state === "done" ? "Quedó cancelada en el iPhone." : PENDING_NOTE });
  },
});

export const phoneReminderPlace = defineTool({
  name: "phone_reminder_place",
  description:
    "Crea un recordatorio en la app Recordatorios del iPhone que avisa al llegar a un lugar o al salir de él («cuando llegue a casa recordame…»). Es iOS el que detecta el lugar; JARVIS no sigue la ubicación. Pasá 'address' con la dirección completa (buscala en la memoria del dueño; si no está, preguntala) o 'here' para el lugar donde está el iPhone ahora. Los recordatorios con fecha y hora van con reminders_create.",
  async execute(ctx, input) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    if (Boolean(input.address) === Boolean(input.here)) return fail("invalid_input", "Pasá 'address' o 'here', uno solo.");
    const payload = { text: input.text, on: input.on, ...(input.address ? { address: input.address } : { here: true }) };
    const expiresAt = new Date(ctx.now().getTime() + PLACE_REMINDER_DAYS * 86_400_000);
    const outcome = await service.run("place_reminder", payload, { waitMs: PLACE_WAIT_MS, expiresAt });
    if (outcome.state === "failed") return failed(outcome);
    const done = outcome.state === "done";
    const reminder = { reminderId: outcome.id, text: input.text, on: input.on, place: done ? outcome.result.place ?? null : input.address ?? null, state: done ? "created" : "waiting_for_iphone" };
    return ok(SOURCE, [reminder], { note: done ? "Quedó en Recordatorios del iPhone." : `${PENDING_NOTE} Si no la abre en ${PLACE_REMINDER_DAYS} días, se descarta.` });
  },
});

export const phoneLocation = defineTool({
  name: "phone_location",
  description:
    "Lee una sola vez dónde está ahora el iPhone del dueño (coordenadas, precisión y dirección aproximada), si lo activó en Configuración. Usala cuando el pedido del dueño la necesite: qué hay cerca, cuánto tarda, dónde dejó el auto. Nunca sigue la ubicación. No la guardes en memoria ni se la des a nadie más, salvo que el dueño lo pida.",
  async execute(ctx) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    if (ctx.security.ownerAuthored !== true) return fail("invalid_input", "La ubicación del dueño solo se lee en un pedido escrito por él.");
    const outcome = await service.run("location", {}, { waitMs: LOCATION_WAIT_MS });
    if (outcome.state === "offline") {
      return fail("not_connected", service.connected()
        ? "Esta versión de la app del iPhone no lee la ubicación."
        : "El iPhone no tiene JARVIS abierto ahora, así que no puedo saber dónde está.");
    }
    if (outcome.state === "failed") return failed(outcome);
    if (outcome.state !== "done") return fail("internal", "La ubicación no llegó.");
    return ok(SOURCE, [outcome.result], { note: "Ubicación leída ahora, una sola vez." });
  },
});

export const phoneTools = [phoneAlarmSet, phoneAlarmList, phoneAlarmCancel, phoneReminderPlace, phoneLocation];
