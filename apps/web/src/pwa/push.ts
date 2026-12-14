import type { ClientMessage } from "@jarvis/contracts";
import type { PushResult } from "../conversation/session.js";
import { nativeApp, nativePushStatus } from "../native/app.js";
import { isIos, readPlatform } from "./platform.js";

type Subscription = Extract<ClientMessage, { type: "push.subscribe" }>["subscription"];

export function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const INSTALL_FIRST = "En iPhone, primero agregá J.A.R.V.IS a la pantalla de inicio: Compartir → Agregar a inicio.";

/** Must be called from a tap: the permission prompt needs a user gesture. */
export async function subscribeToPush(publicKey: string): Promise<PushResult & { subscription?: Subscription }> {
  const platform = readPlatform();
  if (isIos(platform) && !platform.standalone) return { ok: false, message: INSTALL_FIRST };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { ok: false, message: "Este navegador no permite notificaciones." };
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, message: "Las notificaciones están bloqueadas. Podés habilitarlas desde los ajustes del sitio." };
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) }));
    const json = subscription.toJSON();
    const { p256dh, auth } = json.keys ?? {};
    if (!json.endpoint || !p256dh || !auth) return { ok: false, message: "No se pudo activar en este dispositivo." };
    return { ok: true, subscription: { endpoint: json.endpoint, keys: { p256dh, auth } } };
  } catch {
    return { ok: false, message: "No se pudo activar en este dispositivo." };
  }
}

/** This device's current subscription when notifications are already on; never asks for permission. */
export async function currentPushSubscription(): Promise<Subscription | undefined> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) || Notification.permission !== "granted") return undefined;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const json = (await registration?.pushManager.getSubscription())?.toJSON();
    const { p256dh, auth } = json?.keys ?? {};
    return json?.endpoint && p256dh && auth ? { endpoint: json.endpoint, keys: { p256dh, auth } } : undefined;
  } catch {
    return undefined;
  }
}

/** The icon number counts approvals waiting since the last notification; opening the app shows them, so it clears. */
export function clearBadgeWhenOpen(): void {
  const app = nativeApp();
  if (!app && !("clearAppBadge" in navigator)) return;
  const reset = () => (app ? app.setBadge({ count: 0 }) : navigator.clearAppBadge());
  const clear = () => document.visibilityState === "visible" && void reset().catch(() => undefined);
  clear();
  document.addEventListener("visibilitychange", clear);
}

export type PushStatus = "install" | "unsupported" | "blocked" | "off" | "on";

/** Whether this device can and does receive notifications; never asks for permission. */
export async function readPushStatus(): Promise<PushStatus> {
  const app = nativeApp();
  if (app) return nativePushStatus(app);
  const platform = readPlatform();
  if (isIos(platform) && !platform.standalone) return "install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted") return "off";
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager.getSubscription()) ? "on" : "off";
  } catch {
    return "off";
  }
}
