import type { ReactNode } from "react";
import { useState } from "react";
import { saveFromUrl } from "./save.js";

/** Looks like the download link it replaces but saves in place, so the app never navigates away from the file. */
export function SaveLink({ url, name, mediaType, className, tone, label, children }: { url: string; name: string; mediaType?: string; className?: string; tone?: string; label?: string; children: ReactNode }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const click = () => {
    setState("busy");
    void saveFromUrl(url, name, mediaType).then((done) => setState(done ? "idle" : "failed"));
  };
  return (
    <button type="button" className={className} data-tone={tone} aria-label={label} disabled={state === "busy"} onClick={click}>
      {state === "failed" ? "No se pudo bajar" : children}
    </button>
  );
}
