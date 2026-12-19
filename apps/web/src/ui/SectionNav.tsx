import type { CSSProperties, ReactNode } from "react";
import type { AssistantState } from "@jarvis/contracts";
import { Core } from "../core/Core.js";
import type { LevelReading } from "../core/core-style.js";
import { CalendarIcon, GearIcon, GlobeIcon, HammerIcon, ProjectsIcon, TransferIcon } from "./icons.js";

export type Section = "jarvis" | "agenda" | "transfers" | "publications" | "projects" | "build" | "settings";

const SECTIONS: { id: Exclude<Section, "jarvis">; label: string; icon: ReactNode }[] = [
  { id: "projects", label: "Proyectos", icon: <ProjectsIcon /> },
  { id: "transfers", label: "Archivos", icon: <TransferIcon /> },
  { id: "publications", label: "Creaciones", icon: <GlobeIcon /> },
  { id: "agenda", label: "Agenda", icon: <CalendarIcon /> },
  { id: "build", label: "Construir", icon: <HammerIcon /> },
  { id: "settings", label: "Configuración", icon: <GearIcon /> },
];

interface Props {
  current: string;
  state: AssistantState;
  label: string;
  online: boolean;
  getLevels(): LevelReading;
  onSelect(section: Section): void;
}

/** JARVIS and its sections: the sidebar on a computer and the drawer on the phone show this same list. */
export function SectionNav({ current, state, label, online, getLevels, onSelect }: Props) {
  return (
    <>
      <button type="button" className="nav-brand" aria-current={current === "jarvis" ? "page" : undefined} onClick={() => onSelect("jarvis")}>
        <span aria-hidden="true">
          <Core state={state} label={label} getLevels={getLevels} />
        </span>
        <span className="title-text">
          <strong>JARVIS</strong>
          <span className="brand-status" data-state={state} data-online={online}>
            {online ? label : "Sin conexión"}
          </span>
        </span>
      </button>
      {SECTIONS.map((section, index) => (
        <button
          key={section.id}
          type="button"
          className="nav-item"
          style={{ "--i": index + 1 } as CSSProperties}
          aria-current={current === section.id ? "page" : undefined}
          onClick={() => onSelect(section.id)}
        >
          {section.icon}
          <span>{section.label}</span>
        </button>
      ))}
    </>
  );
}
