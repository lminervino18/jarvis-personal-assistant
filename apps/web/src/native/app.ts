import type { PushResult } from "../conversation/session.js";

export interface ActivityRegistration {
  activityId: string;
  kind: "build";
  token: string;
  environment: "sandbox" | "production";
}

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
  startBuildActivity(options: { request: string }): Promise<{ activityId: string }>;
  shareReady(): Promise<{ ready: boolean }>;
  keepShareToken(options: { token: string }): Promise<void>;
  addListener(event: "pushOpened", listener: (data: { url: string }) => void): Promise<ListenerHandle>;
  addListener(event: "appAction", listener: (data: { action: string }) => void): Promise<ListenerHandle>;
  addListener(event: "activityToken", listener: (data: { activityId: string; token: string; environment: string }) => void): Promise<ListenerHandle>;
}

interface CapacitorBridge {
  isNativePlatform?(): boolean;
  nativePromise?(plugin: string, method: string, options?: object): Promise<unknown>;
  nativeCallback?(plugin: string, method: string, options: object, callback: (data: unknown) => void): string;
}

const PLUGIN = "Jarvis";

const BLOCKED = "Las bloqueaste antes. Habilitalas en Ajustes del iPhone › Notificaciones › JARVIS.";
let plugin: JarvisApp | undefined;
const tapListeners = new Set<(url: string) => void>();
let pendingTap: string | undefined;

/** True inside the iPhone app, which marks its user agent; the browser and the installed web app say false. */
export function isNativeApp(userAgent = navigator.userAgent): boolean {
  return userAgent.includes("JARVIS-iOS");
}

/** The app's plugin, or undefined anywhere else. */
export function nativeApp(): JarvisApp | undefined {
  if (!isNativeApp()) return undefined;
  const bridge = (window as Window & { Capacitor?: CapacitorBridge }).Capacitor;
  if (!bridge?.isNativePlatform?.() || !bridge.nativePromise || !bridge.nativeCallback) return undefined;
  plugin ??= bridgedPlugin(bridge.nativePromise.bind(bridge), bridge.nativeCallback.bind(bridge));
  return plugin;
}

function bridgedPlugin(call: Required<CapacitorBridge>["nativePromise"], subscribe: Required<CapacitorBridge>["nativeCallback"]): JarvisApp {
  const invoke = <T>(method: string, options: object = {}) => call(PLUGIN, method, options) as Promise<T>;
  return {
    info: () => invoke("info"),
    pushStatus: () => invoke("pushStatus"),
    enablePush: () => invoke("enablePush"),
    setBadge: (options) => invoke("setBadge", options),
    startBuildActivity: (options) => invoke("startBuildActivity", options),
    shareReady: () => invoke("shareReady"),
    keepShareToken: (options) => invoke("keepShareToken", options),
    addListener: async (eventName: string, listener: (data: never) => void) => {
      const callbackId = subscribe(PLUGIN, "addListener", { eventName }, (data) => listener(data as never));
      return { remove: () => invoke("removeListener", { callbackId, eventName }) };
    },
  };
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

/** Listens for notification taps once, before the app renders, so the tap that opened the app is kept for it. */
export function listenForNotificationTaps(app: JarvisApp): void {
  void app.addListener("pushOpened", ({ url }) => {
    if (tapListeners.size === 0) pendingTap = url;
    for (const listener of tapListeners) listener(url);
  });
}

/** Calls back on every notification tap; one that opened the app reaches everyone who subscribes in that first render. */
export function onNotificationTap(listener: (url: string) => void): () => void {
  tapListeners.add(listener);
  if (pendingTap !== undefined) setTimeout(deliverPendingTap, 0);
  return () => tapListeners.delete(listener);
}

function deliverPendingTap(): void {
  const url = pendingTap;
  pendingTap = undefined;
  if (url !== undefined) for (const listener of tapListeners) listener(url);
}

/** Starts a call when the owner asks for one from outside the app: Siri, the Control Center or Back Tap. */
export function listenForAppActions(app: JarvisApp, session: { requestCall(): void }): void {
  void app.addListener("appAction", ({ action }) => {
    if (action === "call") session.requestCall();
  });
}

/** Shows Construir on the Lock Screen and the Dynamic Island; the iPhone keeps a single one while requests follow. */
export function startBuildActivity(app: JarvisApp, request: string): void {
  void app.startBuildActivity({ request: request.slice(0, 80) }).catch(() => undefined);
}

/** Hands the server every token Apple gives Construir's Live Activity, so it can move it while the app sleeps. */
export function followBuildActivities(app: JarvisApp, session: { registerActivity(activity: ActivityRegistration): void }): void {
  void app.addListener("activityToken", ({ activityId, token, environment }) => {
    session.registerActivity({ activityId, kind: "build", token, environment: environment === "sandbox" ? "sandbox" : "production" });
  });
}

/** Gives the iPhone's share sheet its own token once, while the web has the owner's session; a revoked one is replaced. */
export async function prepareSharing(app: JarvisApp, request: typeof fetch = fetch): Promise<boolean> {
  try {
    if ((await app.shareReady()).ready) return true;
    const response = await request("/api/phone/token", { method: "POST", credentials: "same-origin" });
    if (!response.ok) return false;
    const { token } = (await response.json()) as { token: string };
    await app.keepShareToken({ token });
    return true;
  } catch {
    return false;
  }
}
