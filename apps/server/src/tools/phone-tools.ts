import { mapsSearchUrl, type PhoneDevice } from "@jarvis/contracts";
import type { KeptAction, PhoneActions, PhoneOutcome } from "../phone/phone-actions.js";
import { toUtcIso, toZonedIso } from "../util/time.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "iphone" };
const SET_WAIT_MS = 8_000;
const PLACE_WAIT_MS = 20_000;
const LOCATION_WAIT_MS = 20_000;
/** A reading older than this is the last known place, never where the owner is now. */
const STALE_FIX_MS = 2 * 60_000;
/** Above this uncertainty a reading is only the area the owner is in. */
const ROUGH_METERS = 100;
/** Readings this rough are no origin to measure distances from. */
const ORIGIN_MAX_METERS = 1_000;
const OTHER_WAYS = "Ofrecele que te escriba la dirección o te pase un link de Google Maps del lugar; no adivines dónde está.";
const DEVICE_NAMES: Record<PhoneDevice, string> = { iphone: "El iPhone", browser: "El navegador" };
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

interface Fix {
  lat: number;
  lng: number;
  accuracyMeters?: number;
  capturedAt?: Date;
  address?: string;
  precise: boolean;
}

function readFix(values: Record<string, string | number | boolean>): Fix | undefined {
  const { latitude, longitude, accuracyMeters, at, address, precise } = values;
  if (typeof latitude !== "number" || typeof longitude !== "number" || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  const capturedAt = typeof at === "string" && !Number.isNaN(Date.parse(at)) ? new Date(at) : undefined;
  return {
    lat: latitude,
    lng: longitude,
    ...(typeof accuracyMeters === "number" && accuracyMeters >= 0 ? { accuracyMeters: Math.round(accuracyMeters) } : {}),
    ...(capturedAt ? { capturedAt } : {}),
    ...(typeof address === "string" && address.trim() ? { address: address.trim().slice(0, 300) } : {}),
    precise: precise !== false,
  };
}

function fixNote(fix: Fix, device: PhoneDevice, ageMs: number | undefined): string {
  const notes = [`Ubicación leída una sola vez ${device === "iphone" ? "en el iPhone" : "en el navegador que está usando"}; la tarjeta con el mapa ya está en el chat, no repitas las coordenadas.`];
  if (!fix.precise) notes.push("El iPhone tiene apagada la ubicación exacta: solo sabe la zona. Decí «por la zona de…» y, si hace falta precisión, que la active en Ajustes › JARVIS › Ubicación › Ubicación exacta.");
  else if (fix.accuracyMeters === undefined || fix.accuracyMeters > ROUGH_METERS) {
    notes.push(`Es aproximada${fix.accuracyMeters === undefined ? "" : ` (±${fix.accuracyMeters} m)`}: decí «cerca de…» o «por la zona de…», nunca la des como exacta.`);
  }
  if (ageMs !== undefined && ageMs > STALE_FIX_MS) notes.push(`Es de hace ${Math.round(ageMs / 60_000)} min: presentala como la última ubicación conocida, no como dónde está ahora.`);
  if (!fix.address) notes.push("La dirección no llegó a tiempo: no inventes calle ni número; usá el mapa o preguntale.");
  notes.push("No la guardes en memoria ni se la des a nadie más, salvo que él lo pida.");
  return notes.join(" ");
}

function locationUnavailable(service: PhoneActions) {
  if (service.supports("location")) {
    return fail("not_connected", `La app de JARVIS no contestó: el iPhone la tiene en segundo plano o sin conexión. Decile que la abra y te lo pida de nuevo. ${OTHER_WAYS}`, true);
  }
  if (service.connected()) return fail("not_connected", `Esta versión de la app del iPhone no lee la ubicación. ${OTHER_WAYS}`);
  return fail("not_connected", `El iPhone no tiene JARVIS abierto ahora, así que no puedo saber dónde está. ${OTHER_WAYS}`, true);
}

export const phoneLocation = defineTool({
  name: "phone_location",
  description:
    "Lee una sola vez dónde está ahora el dueño: en el iPhone si tiene JARVIS abierto y «Saber dónde estoy» prendido, o en el navegador desde el que te está escribiendo. Devuelve coordenadas, precisión, cuándo se leyó y la dirección aproximada, y deja en el chat una tarjeta con el mapa. Usala cuando el pedido del dueño la necesite: qué hay cerca, cuánto tarda, dónde dejó el auto. Nunca sigue la ubicación. No la guardes en memoria ni se la des a nadie más, salvo que el dueño lo pida.",
  async execute(ctx) {
    const service = phone(ctx);
    if (!service) return fail("disabled", NO_PHONE);
    if (ctx.security.ownerAuthored !== true) {
      return fail("invalid_input", "La ubicación del dueño solo se lee cuando él lo pide en su propio mensaje. Si la necesitás, pedile que lo escriba o lo diga.");
    }
    const outcome = await service.run("location", {}, { waitMs: LOCATION_WAIT_MS });
    if (outcome.state !== "done" && outcome.state !== "failed") return locationUnavailable(service);
    if (outcome.state === "failed") {
      const retry = outcome.timedOut ? " Podés probar una vez más." : "";
      return fail("upstream_error", `${DEVICE_NAMES[outcome.device]} no pudo leer la ubicación: ${outcome.error}${retry} ${OTHER_WAYS}`, outcome.timedOut === true);
    }
    const fix = readFix(outcome.result);
    if (!fix) return fail("upstream_error", `La ubicación llegó incompleta. ${OTHER_WAYS}`, true);
    const ageMs = fix.capturedAt ? Math.max(0, ctx.now().getTime() - fix.capturedAt.getTime()) : undefined;
    const stale = ageMs !== undefined && ageMs > STALE_FIX_MS;
    const approximate = !fix.precise || fix.accuracyMeters === undefined || fix.accuracyMeters > ROUGH_METERS;
    if (!stale && fix.precise && (fix.accuracyMeters ?? Infinity) <= ORIGIN_MAX_METERS) service.rememberPlace(fix);
    ctx.emitCard({
      kind: "place",
      lat: fix.lat,
      lng: fix.lng,
      ...(fix.address ? { address: fix.address } : {}),
      ...(fix.accuracyMeters !== undefined ? { accuracyMeters: fix.accuracyMeters } : {}),
      ...(fix.capturedAt ? { capturedAt: fix.capturedAt.toISOString() } : {}),
      source: outcome.device,
    });
    const place = {
      latitude: Number(fix.lat.toFixed(6)),
      longitude: Number(fix.lng.toFixed(6)),
      accuracyMeters: fix.accuracyMeters ?? null,
      approximate,
      capturedAt: fix.capturedAt ? toZonedIso(fix.capturedAt.toISOString(), ctx.services.timezone) : null,
      ageSeconds: ageMs === undefined ? null : Math.round(ageMs / 1000),
      stale,
      address: fix.address ?? null,
      from: outcome.device,
      mapsUrl: mapsSearchUrl(fix),
    };
    return ok(SOURCE, [place], { note: fixNote(fix, outcome.device, ageMs) });
  },
});

export const phoneTools = [phoneAlarmSet, phoneAlarmList, phoneAlarmCancel, phoneReminderPlace, phoneLocation];
