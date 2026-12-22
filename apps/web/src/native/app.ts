import { AssistantState } from "@jarvis/contracts";
import type { PhoneActionKind } from "@jarvis/contracts";
import type { NativeCall, NativeCallState, PhoneAnswer, PhoneDictation, PhoneHandler, PushResult } from "../conversation/session.js";
import { fetchPublications, type Publication } from "../publications/api.js";
import { fetchTransfers, formatSize, type TransferFile } from "../transfers/api.js";
import { NOTIFICATION_BUTTONS, type NotificationButtonSet } from "./notification-buttons.js";

/** The taps the iPhone can play: impacts of each weight, the three outcomes and a selection tick. */
export type HapticStyle = "light" | "medium" | "heavy" | "soft" | "rigid" | "success" | "warning" | "error" | "selection";

export interface ActivityRegistration {
  activityId: string;
  /** `build` is Construir's; `work` follows the long process named by `ref`. */
  kind: "build" | "work";
  ref?: string;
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

/** How the app's call goes (`JarvisPlugin.payload`): `state` is one of the web's assistant states. */
export interface AppCallStatus {
  active: boolean;
  state?: string;
  muted?: boolean;
  capturing?: boolean;
  hint?: string;
  ended?: string;
}

/** The iPhone app's own plugin (`apps/ios/ios/App/App/JarvisPlugin.swift`). */
export interface JarvisApp {
  info(): Promise<{ apnsEnvironment: string; version: string; build: string; features?: string[]; phoneActions?: PhoneActionKind[] }>;
  pushStatus(): Promise<{ status: "granted" | "denied" | "prompt" }>;
  /** The path a notification tap asked to open that no page took yet; taking it clears it. */
  takeOpened(): Promise<{ url?: string }>;
  enablePush(): Promise<{ token: string }>;
  setBadge(options: { count: number }): Promise<void>;
  startBuildActivity(options: { request: string }): Promise<{ activityId: string }>;
  shareReady(): Promise<{ ready: boolean }>;
  keepShareToken(options: { token: string }): Promise<void>;
  startCall(options: { conversationId: string; opener?: string }): Promise<void>;
  endCall(): Promise<void>;
  setCallMuted(options: { muted: boolean }): Promise<void>;
  finishUtterance(): Promise<void>;
  stopReply(): Promise<void>;
  callStatus(): Promise<AppCallStatus>;
  /** The scanned pages as one searchable PDF in base64; no `pdf` when the owner closed the camera. */
  scanDocument(): Promise<{ pdf?: string; pages?: number }>;
  indexSpotlight(options: { items: SpotlightItem[] }): Promise<void>;
  clearSpotlight(): Promise<void>;
  /** The contacts the owner taps in the system's picker; an empty list when they close it. */
  pickContacts(): Promise<{ contacts: PickedContact[] }>;
  appLock(): Promise<AppLockStatus>;
  /** Asks for Face ID before changing it; rejects when the owner could not be confirmed. */
  setAppLock(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  /** Runs what JARVIS asks the iPhone to do; the answer always comes, with `error` when it could not. */
  runPhoneAction(options: Parameters<PhoneHandler["run"]>[0]): Promise<PhoneAnswer>;
  /** Plays a tap, even while the microphone records; from build 53 on (`haptic` in `features`). */
  haptic?(options: { style: HapticStyle }): Promise<void>;
  /** Opens the iPhone's share sheet with this content; `completed` is false when the owner closed it. From build 53 on (`share` in `features`). */
  share?(options: { title?: string; text?: string; url?: string }): Promise<{ completed: boolean }>;
  /** Replaces the buttons under notifications; from build 53 on (`notificationButtons` in `features`). */
  setNotificationButtons?(options: { sets: NotificationButtonSet[] }): Promise<void>;
  /** Checks, connects or clears the non-cached Mercado Libre session stored in this iPhone's Keychain. */
  marketSession?(options: { action: "status" | "connect" | "disconnect" }): Promise<{ connected: boolean }>;
  /** Whether JARVIS may read where the iPhone is, which the owner turns on in Configuración. */
  locationSharing(): Promise<LocationSharing>;
  /** Asks iOS for the location permission when turning it on. */
  setLocationSharing(options: { enabled: boolean }): Promise<LocationSharing>;
  /** Whether the call's words are transcribed on the iPhone, and whether this iPhone can. */
  phoneTranscription(): Promise<PhoneTranscription>;
  setPhoneTranscription(options: { enabled: boolean }): Promise<PhoneTranscription>;
  /** Transcribes a recorded dictation (16 kHz mono s16le, base64) on the iPhone; `text` is absent when it could not. From the versions that say `dictation` in `features`. */
  transcribeDictation(options: { pcm: string }): Promise<{ text?: string }>;
  addListener(event: "pushOpened", listener: (data: { url: string }) => void): Promise<ListenerHandle>;
  addListener(event: "appAction", listener: (data: { action: string; opener?: string }) => void): Promise<ListenerHandle>;
  addListener(event: "activityToken", listener: (data: ActivityToken) => void): Promise<ListenerHandle>;
  addListener(event: "callState", listener: (data: AppCallStatus) => void): Promise<ListenerHandle>;
  addListener(event: "callLevels", listener: (data: { input: number; output: number }) => void): Promise<ListenerHandle>;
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

let features: ReadonlySet<string> = new Set();

/** Reads once what this build of the app can do, so code that must decide within a tap can ask at once. */
export async function loadNativeFeatures(app: JarvisApp): Promise<void> {
  const info = await app.info().catch(() => undefined);
  features = new Set(info?.features ?? []);
}

/** Whether this build of the app can do `feature`; false outside the app and until `loadNativeFeatures` answered. */
export function hasNativeFeature(feature: string): boolean {
  return features.has(feature);
}

/** Hands the app the buttons for notifications, when its build takes them. */
export async function registerNotificationButtons(app: JarvisApp): Promise<void> {
  if (hasNativeFeature("notificationButtons")) await app.setNotificationButtons?.({ sets: NOTIFICATION_BUTTONS }).catch(() => undefined);
}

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
    takeOpened: () => invoke("takeOpened"),
    enablePush: () => invoke("enablePush"),
    setBadge: (options) => invoke("setBadge", options),
    startBuildActivity: (options) => invoke("startBuildActivity", options),
    shareReady: () => invoke("shareReady"),
    keepShareToken: (options) => invoke("keepShareToken", options),
    startCall: (options) => invoke("startCall", options),
    endCall: () => invoke("endCall"),
    setCallMuted: (options) => invoke("setCallMuted", options),
    finishUtterance: () => invoke("finishUtterance"),
    stopReply: () => invoke("stopReply"),
    callStatus: () => invoke("callStatus"),
    scanDocument: () => invoke("scanDocument"),
    indexSpotlight: (options) => invoke("indexSpotlight", options),
    clearSpotlight: () => invoke("clearSpotlight"),
    pickContacts: () => invoke("pickContacts"),
    appLock: () => invoke("appLock"),
    setAppLock: (options) => invoke("setAppLock", options),
    runPhoneAction: (options) => invoke("runPhoneAction", options),
    haptic: (options) => invoke("haptic", options),
    setNotificationButtons: (options) => invoke("setNotificationButtons", options),
    share: (options) => invoke("share", options),
    marketSession: (options) => invoke("marketSession", options),
    locationSharing: () => invoke("locationSharing"),
    setLocationSharing: (options) => invoke("setLocationSharing", options),
    phoneTranscription: () => invoke("phoneTranscription"),
    setPhoneTranscription: (options) => invoke("setPhoneTranscription", options),
    transcribeDictation: (options) => invoke("transcribeDictation", options),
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

/**
 * Listens for notification taps once, before the app renders, so the tap that opened the app is kept for it.
 * The app holds each tap until a page takes it: a page that iOS reloaded while the app was in the
 * background takes it as it starts. Older app versions only send the event.
 */
export function listenForNotificationTaps(app: JarvisApp): void {
  void app.addListener("pushOpened", ({ url }) => void takeTap(app, url));
  void takeTap(app);
}

async function takeTap(app: JarvisApp, sent?: string): Promise<void> {
  const taken = await app.takeOpened().catch(() => undefined);
  const url = taken ? taken.url : sent;
  if (!url) return;
  if (tapListeners.size === 0) pendingTap = url;
  for (const listener of tapListeners) listener(url);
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

/** What JARVIS is asked when the owner's automations run «Buen día» and «Cierre del día»: the call opens with it, so JARVIS speaks first. */
export const DAY_OPENERS: Record<string, string> = {
  morning: "Buen día. Contame cómo viene mi día: qué hicieron los agentes a la noche, la agenda, los recordatorios, lo que quedó pendiente y las noticias más importantes de hoy.",
  evening: "Cierro el día. Decime qué tengo mañana y qué quedó pendiente de hoy.",
};

/**
 * Starts a call when the owner asks for one from outside the app: Siri, the Control Center, Back Tap or
 * an automation. «Pedile a JARVIS» brings the owner's own words, and the call opens with them.
 */
export function listenForAppActions(app: JarvisApp, session: { requestCall(opener?: string): void }): void {
  void app.addListener("appAction", ({ action, opener }) => {
    if (opener?.trim()) session.requestCall(opener.trim());
    else if (action === "call") session.requestCall();
    else if (DAY_OPENERS[action]) session.requestCall(DAY_OPENERS[action]);
  });
}

/** Shows Construir on the Lock Screen and the Dynamic Island; the iPhone keeps a single one while requests follow. */
export function startBuildActivity(app: JarvisApp, request: string): void {
  void app.startBuildActivity({ request: request.slice(0, 80) }).catch(() => undefined);
}

/** A token Apple gave one of the app's Live Activities; a long process's names it with `kind` and `ref`. */
export interface ActivityToken {
  activityId: string;
  token: string;
  environment: string;
  kind?: string;
  ref?: string;
}

/** Hands the server every token Apple gives the app's Live Activities, so it can move them while the app sleeps. */
export function followLiveActivities(app: JarvisApp, session: { registerActivity(activity: ActivityRegistration): void }): void {
  void app.addListener("activityToken", ({ activityId, token, environment, kind, ref }) => {
    const target = environment === "sandbox" ? "sandbox" : "production";
    if (kind === "work" && ref) session.registerActivity({ activityId, kind: "work", ref, token, environment: target });
    else session.registerActivity({ activityId, kind: "build", token, environment: target });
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

/** The call run by the app itself; versions of the app without it answer unsupported and the call runs in the web. */
export function nativeCall(app: JarvisApp): NativeCall {
  let supported: Promise<boolean> | undefined;
  const ignore = () => undefined;
  return {
    supported: () => (supported ??= app.info().then((info) => info.features?.includes("call") === true, () => false)),
    start: (conversationId, opener) => app.startCall({ conversationId, ...(opener ? { opener } : {}) }),
    end: () => void app.endCall().catch(ignore),
    setMuted: (muted) => void app.setCallMuted({ muted }).catch(ignore),
    finishUtterance: () => void app.finishUtterance().catch(ignore),
    stopReply: () => void app.stopReply().catch(ignore),
  };
}

/** Shows the app's call on screen: every change, the levels for the core, and a call that was already running when the page loaded. */
export function followNativeCall(
  app: JarvisApp,
  session: { appCallChanged(state: NativeCallState): void; appCallLevels(input: number, output: number): void },
  call = nativeCall(app),
): void {
  void app.addListener("callState", (status) => session.appCallChanged(appCallState(status)));
  void app.addListener("callLevels", ({ input, output }) => session.appCallLevels(input, output));
  void call
    .supported()
    .then((supported) => (supported ? app.callStatus() : undefined))
    .then((status) => status?.active && session.appCallChanged(appCallState(status)))
    .catch(() => undefined);
}

export function appCallState(status: AppCallStatus): NativeCallState {
  const state = AssistantState.safeParse(status.state);
  const ended = status.ended === "signedOut" || status.ended === "unavailable" || status.ended === "voiceUnavailable" ? status.ended : undefined;
  return {
    active: status.active,
    state: state.success ? state.data : "listening",
    muted: status.muted === true,
    capturing: status.capturing === true,
    hint: status.hint ?? null,
    ...(ended ? { ended } : {}),
  };
}

/** The app's paper scanner when this version has one: each scan comes back as a PDF file named after the moment it was taken. */
export async function appScanner(app: JarvisApp): Promise<(() => Promise<File | null>) | undefined> {
  const info = await app.info().catch(() => undefined);
  if (!info?.features?.includes("scan")) return undefined;
  return async () => {
    const { pdf } = await app.scanDocument();
    if (!pdf) return null;
    const bytes = Uint8Array.from(atob(pdf), (char) => char.charCodeAt(0));
    return new File([bytes], scanName(new Date()), { type: "application/pdf" });
  };
}

function scanName(at: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `Escaneo ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.pdf`;
}

/** One JARVIS result in the iPhone's search: a title and a short line, never the content. `expiresAt` is in seconds since 1970. */
export interface SpotlightItem {
  id: string;
  title: string;
  detail: string;
  path: string;
  expiresAt?: number;
}

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export function spotlightItems(files: TransferFile[], publications: Publication[]): SpotlightItem[] {
  return [
    ...files.map((file) => ({ id: `archivo:${file.id}`, title: file.name, detail: `Archivos · ${formatSize(file.size)}`, path: "/archivos", expiresAt: seconds(file.expiresAt) })),
    ...publications.map((item) => ({
      id: `publicacion:${item.id}`,
      title: item.title,
      detail: "Publicaciones",
      path: "/publicaciones",
      ...(item.expiresAt ? { expiresAt: seconds(item.expiresAt) } : {}),
    })),
  ];
}

/** Puts the owner's files and publications in the iPhone's search, when this version of the app can. */
export async function refreshSpotlight(app: JarvisApp): Promise<void> {
  const info = await app.info().catch(() => undefined);
  if (!info?.features?.includes("spotlight")) return;
  const [transfers, publications] = await Promise.all([fetchTransfers(), fetchPublications()]);
  if (!transfers || !publications) return;
  await app.indexSpotlight({ items: spotlightItems(transfers.items, publications) }).catch(() => undefined);
}

/** Whether the app asks for Face ID when it opens; `available` is false on an iPhone without a passcode. */
export interface AppLockStatus {
  biometry: "faceID" | "touchID" | "opticID" | "none";
  available: boolean;
  enabled: boolean;
}

/** The app's lock when this version has one. */
export async function appLockStatus(app: JarvisApp): Promise<AppLockStatus | undefined> {
  const info = await app.info().catch(() => undefined);
  if (!info?.features?.includes("lock")) return undefined;
  return app.appLock().catch(() => undefined);
}

/** A person as the owner has them saved in the iPhone. */
export interface PickedContact {
  name: string;
  nickname?: string;
  phones: string[];
  emails: string[];
}

/** The app's contact picker when this version has one. */
export async function appContactPicker(app: JarvisApp): Promise<(() => Promise<PickedContact[]>) | undefined> {
  const info = await app.info().catch(() => undefined);
  if (!info?.features?.includes("contacts")) return undefined;
  return async () => (await app.pickContacts()).contacts;
}

/** The location setting as the app keeps it; `blocked` when iOS refused the permission. */
export interface LocationSharing {
  enabled: boolean;
  blocked: boolean;
  /** The owner chose «Permitir una vez», so iOS asks again the next time; from the versions that say so. */
  askAgain?: boolean;
  /** False when «Ubicación exacta» is off and iOS only gives the area. */
  precise?: boolean;
}

/** The call's transcription on the iPhone; `available` is false where iOS cannot transcribe Spanish. */
export interface PhoneTranscription {
  enabled: boolean;
  available: boolean;
}

/** The iPhone app's side of the phone actions; this version's kinds come with its `info`. */
export function appPhoneActions(app: JarvisApp): PhoneHandler {
  return {
    kinds: async () => (await app.info().catch(() => undefined))?.phoneActions ?? [],
    run: (action) => app.runPhoneAction(action),
  };
}

/** The transcription setting when this version and this iPhone can transcribe the call. */
export async function appPhoneTranscription(app: JarvisApp): Promise<PhoneTranscription | undefined> {
  const info = await app.info().catch(() => undefined);
  if (!info?.features?.includes("transcription")) return undefined;
  const status = await app.phoneTranscription().catch(() => undefined);
  return status?.available ? status : undefined;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/** The dictation transcribed on the iPhone while the setting is on and this version and iPhone can; the server otherwise. */
export function phoneDictation(app: JarvisApp): PhoneDictation {
  return {
    available: async () => {
      const info = await app.info().catch(() => undefined);
      if (!info?.features?.includes("dictation")) return false;
      const status = await app.phoneTranscription().catch(() => undefined);
      return status?.enabled === true && status.available;
    },
    transcribe: async (pcm) => {
      const answer = await app.transcribeDictation({ pcm: toBase64(pcm) });
      return typeof answer.text === "string" ? answer.text : null;
    },
  };
}

/** The app's location setting when this version reads the location. */
export async function appLocationSharing(app: JarvisApp): Promise<LocationSharing | undefined> {
  const info = await app.info().catch(() => undefined);
  if (!info?.phoneActions?.includes("location")) return undefined;
  return app.locationSharing().catch(() => undefined);
}
