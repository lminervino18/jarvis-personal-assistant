import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JarvisApp } from "../native/app.js";
import { TranscriptionRow } from "./TranscriptionRow.js";

const app = {} as JarvisApp;
const render = (enabled: boolean) => renderToStaticMarkup(<TranscriptionRow app={app} initial={{ enabled, available: true }} />);

describe("TranscriptionRow", () => {
  it("says the iPhone transcribes while the voice still reaches JARVIS", () => {
    const html = render(true);
    expect(html).toContain("Transcribir en el iPhone");
    expect(html).toContain("checked");
    expect(html).toContain("para reconocer tu voz");
  });

  it("says JARVIS transcribes once it is off", () => {
    const html = render(false);
    expect(html).not.toContain("checked");
    expect(html).toContain("JARVIS pasa a texto lo que dictás y lo que decís en la llamada.");
  });
});
