import { useEffect, useState } from "react";
import { appContactPicker, type JarvisApp, type PickedContact } from "../native/app.js";
import { RowIcon } from "./SettingsParts.js";

/** What the server did with the picked contacts. */
export interface ContactImport {
  created: number;
  updated: number;
  skipped: number;
}

async function importContacts(contacts: PickedContact[]): Promise<ContactImport | null> {
  const response = await fetch("/api/contacts/import", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contacts }),
  }).catch(() => undefined);
  return response?.ok ? ((await response.json()) as ContactImport) : null;
}

const people = (count: number) => (count === 1 ? "1 persona" : `${count} personas`);

/** How the import went, in the owner's words. */
export function importSummary({ created, updated, skipped }: ContactImport): string {
  const parts = [
    created ? `Sumé ${people(created)}` : "",
    updated ? `${created ? "y le" : "Le"} puse tu nombre a ${people(updated)} que ya conocía` : "",
  ].filter(Boolean);
  const done = parts.length ? `${parts.join(" ")}.` : "No sumé a nadie.";
  return skipped ? `${done} Dejé afuera ${people(skipped)}: sin teléfono ni mail, o que podían ser más de una persona.` : done;
}

/** «Contactos del iPhone»: the owner picks people and JARVIS learns how they are saved; nothing is read without a pick. */
export function ContactsRow({ app }: { app: JarvisApp }) {
  const [pick, setPick] = useState<(() => Promise<PickedContact[]>) | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void appContactPicker(app).then((next) => alive && next && setPick(() => next));
    return () => {
      alive = false;
    };
  }, [app]);
  if (!pick) return null;

  const choose = async () => {
    setBusy(true);
    const contacts = await pick().catch(() => null);
    if (contacts?.length) {
      const result = await importContacts(contacts);
      setMessage(result ? importSummary(result) : "No pude guardarlos. Probá de nuevo en un rato.");
    } else if (contacts === null) {
      setMessage("No pude abrir los contactos.");
    }
    setBusy(false);
  };

  return (
    <div className="group">
      <button type="button" className="row row-action" disabled={busy} onClick={() => void choose()}>
        <span className="row-lead">
          <RowIcon glyph="people" tone="blue" />
          <span>{busy ? "Guardando…" : "Elegir contactos del iPhone"}</span>
        </span>
      </button>
      <p className="group-footer" role="status">
        {message ?? "Elegís a quién, y aprendo cómo lo tenés agendado para entenderte cuando lo nombrás. No leo el resto de la agenda."}
      </p>
    </div>
  );
}
