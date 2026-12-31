import "./zod-config.js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { fetchAuthState } from "./auth/api.js";
import { WebAudioEngine } from "./audio/engine.js";
import { browserVoice } from "./audio/system-voice.js";
import { parseIntegrationResult } from "./conversation/integration-result.js";
import { browserLocation } from "./conversation/browser-location.js";
import { Session } from "./conversation/session.js";
import { demoTransport } from "./demo/demo-server.js";
import { Conversation } from "./ui/Conversation.js";
import { loginRoute, RemoteLogin } from "./ui/RemoteLogin.js";
import { PublicDownload, PublicUpload, publicRoute } from "./ui/PublicPages.js";
import { registerServiceWorker } from "./pwa/register.js";
import { preventZoom } from "./pwa/no-zoom.js";
import { clearBadgeWhenOpen, currentPushSubscription, readPushStatus, subscribeToPush } from "./pwa/push.js";
import {
  appPhoneActions,
  currentNativeDevice,
  followLiveActivities,
  followNativeCall,
  listenForAppActions,
  listenForNotificationTaps,
  loadNativeFeatures,
  nativeApp,
  nativeCall,
  registerNativeDevice,
  registerNotificationButtons,
  startBuildActivity,
} from "./native/app.js";

const PUSH_OFFER_KEY = "jarvis.push-offer";

const pushOffer = {
  status: readPushStatus,
  asked: () => localStorage.getItem(PUSH_OFFER_KEY) === "1",
  markAsked: () => {
    try {
      localStorage.setItem(PUSH_OFFER_KEY, "1");
    } catch {
      return;
    }
  },
};
import "./styles.css";

preventZoom(document);
if ("userAgentData" in navigator) document.documentElement.classList.add("refract");
const root = createRoot(document.getElementById("root") as HTMLElement);

const params = new URLSearchParams(window.location.search);
const demo = params.has("demo");

function createSession(): Session {
  const app = nativeApp();
  if (app) {
    listenForNotificationTaps(app);
    void loadNativeFeatures(app).then(() => registerNotificationButtons(app));
  }
  const push = app
    ? { registerDevice: () => registerNativeDevice(app), currentDevice: () => currentNativeDevice(app) }
    : { subscribePush: subscribeToPush, currentPushSubscription };
  const systemVoice = browserVoice();
  const session = new Session({
    createEngine: (options) => new WebAudioEngine(options),
    loadDetectors: () => import("./audio/silero.js").then((module) => module.loadSileroDetectors()),
    ...(systemVoice ? { systemVoice } : {}),
    isSessionValid: async () => (await fetchAuthState())?.authenticated !== false,
    ...push,
    pushOffer,
    ...(app ? { buildActivity: (request: string) => startBuildActivity(app, request), nativeCall: nativeCall(app) } : {}),
    phone: app ? appPhoneActions(app) : browserLocation(),
  });
  if (app) {
    listenForAppActions(app, session);
    followLiveActivities(app, session);
    followNativeCall(app, session);
  }
  const result = parseIntegrationResult(window.location.search);
  if (result) {
    session.showIntegrationResult(result);
    window.history.replaceState(null, "", window.location.pathname);
  }
  return session;
}

function createDemoSession(): Session {
  const session = new Session({
    transport: demoTransport({ stepMs: 700, voice: params.has("voz") }),
    createEngine: (options) => new WebAudioEngine(options),
  });
  session.start();
  return session;
}

const shared = publicRoute(window.location.pathname);
const remoteLogin = loginRoute(window.location.pathname);

if (shared) {
  root.render(<StrictMode>{shared.page === "upload" ? <PublicUpload token={shared.token} /> : <PublicDownload token={shared.token} />}</StrictMode>);
} else if (remoteLogin) {
  root.render(<StrictMode><RemoteLogin id={remoteLogin} /></StrictMode>);
} else {
  root.render(<StrictMode>{demo ? <Conversation session={createDemoSession()} demo /> : <App session={createSession()} />}</StrictMode>);
  if (!demo) {
    if (!nativeApp()) registerServiceWorker();
    clearBadgeWhenOpen();
  }
}
