import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AppLockStatus, JarvisApp } from "../native/app.js";
import { AppLockRow } from "./AppLockRow.js";

const app = {} as JarvisApp;
const faceId: AppLockStatus = { biometry: "faceID", available: true, enabled: false };
const render = (lock: AppLockStatus) => renderToStaticMarkup(<AppLockRow app={app} initialLock={lock} />);

describe("AppLockRow", () => {
  it("offers to ask for Face ID when the app opens, with the passcode as the way back in", () => {
    const html = render(faceId);
    expect(html).toContain("Pedir Face ID al abrir");
    expect(html).not.toContain("checked");
    expect(html).not.toContain("disabled");
    expect(html).toContain("Si no te reconoce, entrás con el código del iPhone.");
  });

  it("says when it asks once it is on", () => {
    const html = render({ ...faceId, enabled: true });
    expect(html).toContain("checked");
    expect(html).toContain("al volver después de un minuto afuera");
  });

  it("cannot be turned on without a passcode, and names the passcode when there is no sensor", () => {
    const html = render({ biometry: "none", available: false, enabled: false });
    expect(html).toContain("Pedir el código al abrir");
    expect(html).toContain("disabled");
    expect(html).toContain("poné un código en el iPhone");
  });
});
