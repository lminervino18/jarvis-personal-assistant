import type { PushResult } from "../conversation/session.js";

export interface NativeDevice {
  token: string;
  environment: "sandbox" | "production";
  appVersion: string;
}

interface ListenerHandle {
  remove(): Promise<void>;
}

/** The iPhone app's own plugin (`apps/ios/ios/App/App/JarvisPlugin.swift`). */
export interface JarvisApp {
  info(): Promise<{ apnsEnvironment: string; version: string; build: string }>;
  pushStatus(): Promise<{ status: "granted" | "denied" | "prompt" }>;
  enablePush(): Promise<{ token: string }>;
  setBadge(options: { count: number }): Promise<void>;
  addListener(event: "pushOpened", listener: (data: { url: string }) => void): Promise<ListenerHandle>;
}

interface CapacitorGlobal {
  isNativePlatform?(): boolean;
  registerPlugin?(name: string): unknown;
}

const BLOCKED = "Las bloqueaste antes. Habilitalas en Ajustes del iPhone › Notificaciones › JARVIS.";
let plugin: JarvisApp | undefined;

/** True inside the iPhone app, which marks its user agent; the browser and the installed web app say false. */
export function isNativeApp(userAgent = navigator.userAgent): boolean {
  return userAgent.includes("JARVIS-iOS");
}

/** The app's plugin, or undefined anywhere else. */
export function nativeApp(): JarvisApp | undefined {
  if (!isNativeApp()) return undefined;
  const capacitor = (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return undefined;
  plugin ??= capacitor.registerPlugin?.("Jarvis") as JarvisApp | undefined;
  return plugin;
}

/** Turns notifications on, showing Apple's prompt the first time, and answers this iPhone's registration. */
export async function registerNativeDevice(app: JarvisApp): Promise<PushResult & { device?: NativeDevice }> {
  try {
    const [{ token }, info] = await Promise.all([app.enablePush(), app.info()]);
    const environment = info.apnsEnvironment === "sandbox" ? "sandbox" : "production";
    return { ok: true, device: { token, environment, appVersion: `${info.version} (${info.build})`.slice(0, 40) } };
  } catch (error) {
    const denied = (error as { code?: unknown } | null)?.code === "denied";
    return { ok: false, message: denied ? BLOCKED : "No se pudo activar en este iPhone." };
  }
}

/** This iPhone's registration when notifications are already allowed; never shows Apple's prompt. */
export async function currentNativeDevice(app: JarvisApp): Promise<NativeDevice | undefined> {
  const { status } = await app.pushStatus().catch(() => ({ status: "prompt" as const }));
  if (status !== "granted") return undefined;
  const result = await registerNativeDevice(app);
  return result.ok ? result.device : undefined;
}

/** What Configuración shows for the app: Apple's permission is the whole story there. */
export async function nativePushStatus(app: JarvisApp): Promise<"on" | "blocked" | "off"> {
  const { status } = await app.pushStatus().catch(() => ({ status: "prompt" as const }));
  return status === "granted" ? "on" : status === "denied" ? "blocked" : "off";
}
