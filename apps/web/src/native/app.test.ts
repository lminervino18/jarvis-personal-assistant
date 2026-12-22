import { describe, expect, it, vi } from "vitest";
import {
  appContactPicker,
  appLockStatus,
  appScanner,
  spotlightItems,
  appCallState,
  currentNativeDevice,
  followLiveActivities,
  appPhoneTranscription,
  phoneDictation,
  followNativeCall,
  isNativeApp,
  listenForAppActions,
  DAY_OPENERS,
  hasNativeFeature,
  loadNativeFeatures,
  registerNotificationButtons,
  listenForNotificationTaps,
  nativeApp,
  nativeCall,
  nativePushStatus,
  onNotificationTap,
  registerNativeDevice,
  prepareSharing,
  startBuildActivity,
  type ActivityToken,
  type JarvisApp,
} from "./app.js";
import { NOTIFICATION_BUTTONS } from "./notification-buttons.js";

const TOKEN = "ab".repeat(32);

function fakeApp(overrides: Partial<JarvisApp> = {}): JarvisApp {
  return {
    info: async () => ({ apnsEnvironment: "sandbox", version: "1.0", build: "42" }),
    pushStatus: async () => ({ status: "granted" }),
    takeOpened: async () => Promise.reject(new Error("an app without takeOpened")),
    enablePush: async () => ({ token: TOKEN }),
    setBadge: async () => {},
    startBuildActivity: async () => ({ activityId: "A1" }),
    shareReady: async () => ({ ready: true }),
    keepShareToken: async () => {},
    startCall: async () => {},
    endCall: async () => {},
    setCallMuted: async () => {},
    finishUtterance: async () => {},
    stopReply: async () => {},
    callStatus: async () => ({ active: false }),
    scanDocument: async () => ({}),
    indexSpotlight: async () => undefined,
    clearSpotlight: async () => undefined,
    pickContacts: async () => ({ contacts: [{ name: "Lucía", phones: ["+54 9 351 555 1234"], emails: [] }] }),
    appLock: async () => ({ biometry: "faceID", available: true, enabled: false }),
    setAppLock: async ({ enabled }) => ({ enabled }),
    runPhoneAction: async () => ({ ok: true, result: {} }),
    locationSharing: async () => ({ enabled: false, blocked: false }),
    setLocationSharing: async ({ enabled }) => ({ enabled, blocked: false }),
    phoneTranscription: async () => ({ enabled: true, available: true }),
    setPhoneTranscription: async ({ enabled }) => ({ enabled, available: true }),
    transcribeDictation: async () => ({}),
    addListener: async () => ({ remove: async () => {} }),
    ...overrides,
  };
}

describe("the iPhone app bridge", () => {
  it("only exists inside the app", () => {
    expect(isNativeApp("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 JARVIS-iOS")).toBe(true);
    expect(isNativeApp("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")).toBe(false);
    expect(nativeApp()).toBeUndefined();
  });

  it("registers the iPhone with its token, APNs environment and build", async () => {
    await expect(registerNativeDevice(fakeApp())).resolves.toEqual({ ok: true, device: { token: TOKEN, environment: "sandbox", appVersion: "1.0 (42)" } });
    const release = fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "43" }) });
    await expect(registerNativeDevice(release)).resolves.toMatchObject({ device: { environment: "production" } });
  });

  it("tells the owner where to allow notifications after a refusal", async () => {
    const refused = fakeApp({ enablePush: () => Promise.reject(Object.assign(new Error("Notifications are not allowed"), { code: "denied" })) });
    await expect(registerNativeDevice(refused)).resolves.toEqual({ ok: false, message: expect.stringContaining("Ajustes del iPhone") });
    const timedOut = fakeApp({ enablePush: () => Promise.reject(Object.assign(new Error("APNs did not answer"), { code: "timeout" })) });
    await expect(registerNativeDevice(timedOut)).resolves.toEqual({ ok: false, message: "No se pudo activar en este iPhone." });
  });

  it("never shows Apple's prompt on its own", async () => {
    const enablePush = vi.fn(async () => ({ token: TOKEN }));
    await expect(currentNativeDevice(fakeApp({ pushStatus: async () => ({ status: "prompt" }), enablePush }))).resolves.toBeUndefined();
    expect(enablePush).not.toHaveBeenCalled();
    await expect(currentNativeDevice(fakeApp({ enablePush }))).resolves.toMatchObject({ token: TOKEN });
  });

  it("shows Apple's permission as the notification status", async () => {
    await expect(nativePushStatus(fakeApp())).resolves.toBe("on");
    await expect(nativePushStatus(fakeApp({ pushStatus: async () => ({ status: "denied" }) }))).resolves.toBe("blocked");
    await expect(nativePushStatus(fakeApp({ pushStatus: async () => ({ status: "prompt" }) }))).resolves.toBe("off");
  });
});

describe("notification taps in the app", () => {
  it("keeps the tap that opened the app for everyone who subscribes in the first render, then delivers live", async () => {
    vi.useFakeTimers();
    let emit: (data: { url: string }) => void = () => {};
    listenForNotificationTaps(fakeApp({ addListener: async (_event, listener) => ((emit = listener as typeof emit), { remove: async () => {} }) }));
    await vi.runAllTimersAsync();
    emit({ url: "/agenda" });
    await vi.runAllTimersAsync();
    const first: string[] = [];
    const second: string[] = [];
    const stopFirst = onNotificationTap((url) => first.push(url));
    const stopSecond = onNotificationTap((url) => second.push(url));
    vi.runAllTimers();
    expect([first, second]).toEqual([["/agenda"], ["/agenda"]]);
    stopSecond();
    emit({ url: "/creaciones" });
    await vi.runAllTimersAsync();
    expect([first, second]).toEqual([["/agenda", "/creaciones"], ["/agenda"]]);
    stopFirst();
    vi.useRealTimers();
  });

  it("opens the tap a reloaded page takes from the app as it starts, and only once", async () => {
    let held: string | undefined = "/agenda";
    let emit: (data: { url: string }) => void = () => {};
    const app = fakeApp({
      takeOpened: async () => {
        const url = held;
        held = undefined;
        return url ? { url } : {};
      },
      addListener: async (_event, listener) => ((emit = listener as typeof emit), { remove: async () => {} }),
    });
    const opened: string[] = [];
    const stop = onNotificationTap((url) => opened.push(url));
    listenForNotificationTaps(app);
    await vi.waitFor(() => expect(opened).toEqual(["/agenda"]));
    emit({ url: "/agenda" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(opened).toEqual(["/agenda"]);
    stop();
  });
});

describe("the bridge Capacitor injects into the app", () => {
  it("calls the Jarvis plugin and its pushOpened listener through the native bridge", async () => {
    const calls: unknown[][] = [];
    let deliver: (data: unknown) => void = () => {};
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 JARVIS-iOS" });
    vi.stubGlobal("window", {
      Capacitor: {
        isNativePlatform: () => true,
        nativePromise: async (...args: unknown[]) =>
          (calls.push(args), args[1] === "pushStatus" ? { status: "granted" } : args[1] === "marketSession" ? { connected: true } : undefined),
        nativeCallback: (...args: unknown[]) => (calls.push(args.slice(0, 3)), (deliver = args[3] as typeof deliver), "cb-1"),
      },
    });
    vi.resetModules();
    const { nativeApp: freshApp } = await import("./app.js");
    const app = freshApp();
    await expect(app?.pushStatus()).resolves.toEqual({ status: "granted" });
    await expect(app?.marketSession?.({ action: "status" })).resolves.toEqual({ connected: true });
    const opened: string[] = [];
    const handle = await app?.addListener("pushOpened", ({ url }) => opened.push(url));
    deliver({ url: "/agenda" });
    await handle?.remove();
    expect(opened).toEqual(["/agenda"]);
    expect(calls).toEqual([
      ["Jarvis", "pushStatus", {}],
      ["Jarvis", "marketSession", { action: "status" }],
      ["Jarvis", "addListener", { eventName: "pushOpened" }],
      ["Jarvis", "removeListener", { callbackId: "cb-1", eventName: "pushOpened" }],
    ]);
    vi.unstubAllGlobals();
  });
});

describe("actions the owner starts outside the app", () => {
  it("asks the session for a call when Siri, a control or Back Tap opens the app for one", async () => {
    let emit: (data: { action: string }) => void = () => {};
    const requestCall = vi.fn();
    listenForAppActions(fakeApp({ addListener: async (_event, listener) => ((emit = listener as typeof emit), { remove: async () => {} }) }), { requestCall });
    await Promise.resolve();
    emit({ action: "unknown" });
    expect(requestCall).not.toHaveBeenCalled();
    emit({ action: "call" });
    expect(requestCall).toHaveBeenCalledTimes(1);
    emit({ action: "morning" });
    expect(requestCall).toHaveBeenLastCalledWith(DAY_OPENERS.morning);
    emit({ action: "evening" });
    expect(requestCall).toHaveBeenLastCalledWith(DAY_OPENERS.evening);
  });

  it("opens the call with the owner's own words when «Pedile a JARVIS» brings them", async () => {
    let emit: (data: { action: string; opener?: string }) => void = () => {};
    const requestCall = vi.fn();
    listenForAppActions(fakeApp({ addListener: async (_event, listener) => ((emit = listener as typeof emit), { remove: async () => {} }) }), { requestCall });
    await Promise.resolve();
    emit({ action: "call", opener: "  ¿Qué tengo mañana?  " });
    expect(requestCall).toHaveBeenLastCalledWith("¿Qué tengo mañana?");
    emit({ action: "call", opener: " " });
    expect(requestCall).toHaveBeenLastCalledWith();
  });
});

describe("what each build of the app can do", () => {
  it("answers at once after reading it once, and hands notification buttons only to builds that take them", async () => {
    const setNotificationButtons = vi.fn(async () => {});
    await loadNativeFeatures(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "50", features: ["call"] }) }));
    expect(hasNativeFeature("haptic")).toBe(false);
    await registerNotificationButtons(fakeApp({ setNotificationButtons }));
    expect(setNotificationButtons).not.toHaveBeenCalled();

    await loadNativeFeatures(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "53", features: ["haptic", "notificationButtons"] }) }));
    expect(hasNativeFeature("haptic")).toBe(true);
    await registerNotificationButtons(fakeApp({ setNotificationButtons }));
    expect(setNotificationButtons).toHaveBeenCalledWith({ sets: NOTIFICATION_BUTTONS });

    await loadNativeFeatures(fakeApp({ info: async () => Promise.reject(new Error("gone")) }));
    expect(hasNativeFeature("haptic")).toBe(false);
  });

  it("knows every set of buttons the server names, with the reply's first", () => {
    expect(NOTIFICATION_BUTTONS.map((set) => set.id)).toEqual(["jarvis.reply", "jarvis.reminder"]);
    for (const set of NOTIFICATION_BUTTONS) {
      for (const button of set.buttons) {
        if (button.kind === "say") expect(button.words).toBeTruthy();
        if (button.kind === "open") expect(button.path).toMatch(/^\//);
      }
    }
  });
});

describe("Construir's Live Activity", () => {
  it("starts with the first words of the request and ignores an iPhone that has them turned off", async () => {
    const start = vi.fn(async () => Promise.reject(new Error("disabled")));
    startBuildActivity(fakeApp({ startBuildActivity: start }), "x".repeat(200));
    expect(start).toHaveBeenCalledWith({ request: "x".repeat(80) });
    await Promise.resolve();
  });

  it("hands every token Apple gives it to the session, Construir's or a long process's", async () => {
    let emit: (data: ActivityToken) => void = () => {};
    const registerActivity = vi.fn();
    followLiveActivities(fakeApp({ addListener: async (_event, listener) => ((emit = listener as typeof emit), { remove: async () => {} }) }), { registerActivity });
    await Promise.resolve();
    emit({ activityId: "A1", token: TOKEN, environment: "sandbox" });
    emit({ activityId: "A1", token: TOKEN, environment: "anything" });
    emit({ activityId: "W1", token: TOKEN, environment: "production", kind: "work", ref: "video:v1" });
    expect(registerActivity.mock.calls).toEqual([
      [{ activityId: "A1", kind: "build", token: TOKEN, environment: "sandbox" }],
      [{ activityId: "A1", kind: "build", token: TOKEN, environment: "production" }],
      [{ activityId: "W1", kind: "work", ref: "video:v1", token: TOKEN, environment: "production" }],
    ]);
  });
});

describe("the share sheet's token", () => {
  const issued = (status = 201) => vi.fn(async () => new Response(JSON.stringify({ token: "phone-token" }), { status }));

  it("asks the server for one only when the app has none, and hands it to the app", async () => {
    const keepShareToken = vi.fn(async () => {});
    const request = issued();
    await expect(prepareSharing(fakeApp({ shareReady: async () => ({ ready: false }), keepShareToken }), request)).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith("/api/phone/token", { method: "POST", credentials: "same-origin" });
    expect(keepShareToken).toHaveBeenCalledWith({ token: "phone-token" });

    const again = issued();
    await prepareSharing(fakeApp(), again);
    expect(again).not.toHaveBeenCalled();
  });

  it("gives up quietly when the server or the keychain refuse", async () => {
    const keepShareToken = vi.fn(async () => {});
    await expect(prepareSharing(fakeApp({ shareReady: async () => ({ ready: false }), keepShareToken }), issued(401))).resolves.toBe(false);
    expect(keepShareToken).not.toHaveBeenCalled();
    const broken = fakeApp({ shareReady: async () => ({ ready: false }), keepShareToken: async () => Promise.reject(new Error("keychain")) });
    await expect(prepareSharing(broken, issued())).resolves.toBe(false);
  });
});

describe("the call run by the app", () => {
  const withCall = async () => ({ apnsEnvironment: "sandbox", version: "1.1", build: "50", features: ["call"] });

  it("is only used by versions of the app that can run it, asking once", async () => {
    const info = vi.fn(withCall);
    const call = nativeCall(fakeApp({ info }));
    await expect(call.supported()).resolves.toBe(true);
    await expect(call.supported()).resolves.toBe(true);
    expect(info).toHaveBeenCalledTimes(1);
    await expect(nativeCall(fakeApp()).supported()).resolves.toBe(false);
    await expect(nativeCall(fakeApp({ info: () => Promise.reject(new Error("gone")) })).supported()).resolves.toBe(false);
  });

  it("passes the controls to the app and never throws from them", async () => {
    const setCallMuted = vi.fn(() => Promise.reject(new Error("bridge gone")));
    const startCall = vi.fn(async () => {});
    const call = nativeCall(fakeApp({ setCallMuted, startCall }));
    await call.start("c-1");
    expect(startCall).toHaveBeenCalledWith({ conversationId: "c-1" });
    expect(() => call.setMuted(true)).not.toThrow();
    expect(setCallMuted).toHaveBeenCalledWith({ muted: true });
  });

  it("shows every change and level, and a call that was already running when the page loaded", async () => {
    const listeners = new Map<string, (data: never) => void>();
    const app = fakeApp({
      info: withCall,
      callStatus: async () => ({ active: true, state: "speaking", muted: false, capturing: false }),
      addListener: async (event: string, listener: (data: never) => void) => (listeners.set(event, listener), { remove: async () => {} }),
    } as Partial<JarvisApp>);
    const session = { appCallChanged: vi.fn(), appCallLevels: vi.fn() };
    followNativeCall(app, session);
    await vi.waitFor(() => expect(session.appCallChanged).toHaveBeenCalledWith({ active: true, state: "speaking", muted: false, capturing: false, hint: null }));
    listeners.get("callState")?.({ active: true, state: "listening", muted: true, capturing: false, hint: "Tocá Listo" } as never);
    listeners.get("callLevels")?.({ input: 0.4, output: 0.1 } as never);
    expect(session.appCallChanged).toHaveBeenLastCalledWith({ active: true, state: "listening", muted: true, capturing: false, hint: "Tocá Listo" });
    expect(session.appCallLevels).toHaveBeenCalledWith(0.4, 0.1);
  });

  it("never asks an older app for its call", async () => {
    const callStatus = vi.fn(async () => ({ active: true }));
    followNativeCall(fakeApp({ callStatus }), { appCallChanged: vi.fn(), appCallLevels: vi.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(callStatus).not.toHaveBeenCalled();
  });

  it("reads an unknown state as listening, and keeps only the endings the owner should hear about", () => {
    expect(appCallState({ active: true, state: "dancing" })).toEqual({ active: true, state: "listening", muted: false, capturing: false, hint: null });
    expect(appCallState({ active: false, ended: "signedOut" })).toMatchObject({ active: false, ended: "signedOut" });
    expect(appCallState({ active: false, ended: "voiceUnavailable", hint: "ElevenLabs se quedó sin créditos" })).toMatchObject({ ended: "voiceUnavailable", hint: "ElevenLabs se quedó sin créditos" });
    expect(appCallState({ active: false, ended: "hangup" })).not.toHaveProperty("ended");
  });
});

describe("the app's paper scanner", () => {
  it("is offered only by versions of the app that have it", async () => {
    expect(await appScanner(fakeApp())).toBeUndefined();
    expect(await appScanner(fakeApp({ info: async () => Promise.reject(new Error("gone")) }))).toBeUndefined();
    expect(await appScanner(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.1", build: "50", features: ["call", "scan"] }) }))).toBeTypeOf("function");
  });

  it("turns a scan into a PDF named after the moment it was taken", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 15, 4, 7) });
    const pdf = btoa("%PDF-1.7 scan");
    const scan = await appScanner(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.1", build: "50", features: ["scan"] }), scanDocument: async () => ({ pdf, pages: 1 }) }));
    const file = await scan?.();
    vi.useRealTimers();
    expect(file?.name).toBe("Escaneo 2026-12-15 04.07.pdf");
    expect(file?.type).toBe("application/pdf");
    expect(await file?.text()).toBe("%PDF-1.7 scan");
  });

  it("answers null when the owner closes the camera without scanning", async () => {
    const scan = await appScanner(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.1", build: "50", features: ["scan"] }) }));
    expect(await scan?.()).toBeNull();
  });
});

describe("JARVIS in the iPhone's search", () => {
  it("lists files and publications by title, with when they go away and the section they open", () => {
    const file = { id: "t1", origin: "phone", name: "Compartido.jpeg", mediaType: "image/jpeg", size: 36_864, createdAt: "2026-12-15T04:00:00.000Z", expiresAt: "2026-12-16T04:00:00.000Z" } as const;
    const kept = { kind: "page", id: "p1", title: "Propuesta para Juan", url: "https://p.example.test/x", links: [], state: "ready", removable: true, createdAt: "2026-12-14T10:00:00.000Z", expiresAt: null, keepable: true } as const;
    const items = spotlightItems([{ ...file, preview: "image" }], [kept as never]);
    expect(items).toEqual([
      { id: "archivo:t1", title: "Compartido.jpeg", detail: "Archivos · 36 KB", path: "/archivos", expiresAt: Date.parse("2026-12-16T04:00:00.000Z") / 1000 },
      { id: "publicacion:p1", title: "Propuesta para Juan", detail: "Publicaciones", path: "/publicaciones" },
    ]);
  });
});

describe("the app's lock", () => {
  it("is only offered by app versions that have it", async () => {
    expect(await appLockStatus(fakeApp())).toBeUndefined();
    const app = fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "9", features: ["lock"] }) });
    expect(await appLockStatus(app)).toEqual({ biometry: "faceID", available: true, enabled: false });
  });
});

describe("the app's contact picker", () => {
  it("is only offered by app versions that have it, and hands back the picked people", async () => {
    expect(await appContactPicker(fakeApp())).toBeUndefined();
    const pick = await appContactPicker(fakeApp({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "9", features: ["contacts"] }) }));
    expect(await pick?.()).toEqual([{ name: "Lucía", phones: ["+54 9 351 555 1234"], emails: [] }]);
  });
});

describe("the call's transcription on the iPhone", () => {
  const withTranscription = (available: boolean) =>
    fakeApp({
      info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "9", features: ["transcription"] }),
      phoneTranscription: async () => ({ enabled: true, available }),
    });

  it("is only offered by app versions and iPhones that can transcribe Spanish", async () => {
    expect(await appPhoneTranscription(fakeApp())).toBeUndefined();
    expect(await appPhoneTranscription(withTranscription(false))).toBeUndefined();
    expect(await appPhoneTranscription(withTranscription(true))).toEqual({ enabled: true, available: true });
  });
});

describe("the dictation's transcription on the iPhone", () => {
  const dictating = (overrides: Partial<JarvisApp> = {}) =>
    fakeApp({
      info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "9", features: ["transcription", "dictation"] }),
      phoneTranscription: async () => ({ enabled: true, available: true }),
      ...overrides,
    });

  it("is available only with an app version that dictates, the setting on and an iPhone that can", async () => {
    expect(await phoneDictation(fakeApp()).available()).toBe(false);
    expect(await phoneDictation(dictating({ phoneTranscription: async () => ({ enabled: false, available: true }) })).available()).toBe(false);
    expect(await phoneDictation(dictating({ phoneTranscription: async () => ({ enabled: true, available: false }) })).available()).toBe(false);
    expect(await phoneDictation(dictating()).available()).toBe(true);
  });

  it("sends the recording to the app as base64 and gives back its text, or null when the app could not", async () => {
    const transcribeDictation = vi.fn(async (_options: { pcm: string }) => ({ text: "comprar pan" }));
    expect(await phoneDictation(dictating({ transcribeDictation })).transcribe(new Uint8Array([1, 2, 3]))).toBe("comprar pan");
    expect(transcribeDictation).toHaveBeenCalledWith({ pcm: "AQID" });
    expect(await phoneDictation(dictating({ transcribeDictation: async () => ({}) })).transcribe(new Uint8Array([1]))).toBeNull();
  });
});
