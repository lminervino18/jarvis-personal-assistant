import { useState, type KeyboardEvent } from "react";
import type { BuildRepo } from "@jarvis/contracts";
import type { BuildRepos } from "../conversation/build-sessions.js";

const SHOWN = 50;
const GITHUB_REPO = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?:\.git)?\/?$/;

/** The repositories whose name has every word of the query, the first `limit`. */
export function matchRepos(repos: BuildRepo[], query: string, limit = SHOWN): BuildRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return repos.filter((item) => words.every((word) => item.repo.toLowerCase().includes(word))).slice(0, limit);
}

/** `owner/name` when the owner typed or pasted a repository (or its GitHub link) that the list does not have. */
export function typedRepo(query: string, repos: BuildRepo[]): string | undefined {
  const match = GITHUB_REPO.exec(query.trim());
  if (!match || match[2] === "." || match[2] === "..") return undefined;
  const repo = `${match[1]}/${match[2]}`;
  return repos.some((item) => item.repo.toLowerCase() === repo.toLowerCase()) ? undefined : repo;
}

interface Props {
  repos: BuildRepos | null;
  /** JARVIS when `repo` is undefined. */
  onPick(repo?: string): void;
  onClose(): void;
}

/**
 * What «Nueva» opens: JARVIS first, then the owner's GitHub repositories, searchable, with room to
 * paste one the list does not show. Each choice opens a session on that project.
 */
export function BuildProjectPicker({ repos, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const all = repos?.repos ?? [];
  const matches = matchRepos(all, query);
  const typed = typedRepo(query, all);
  const jarvis = !query.trim() || "jarvis".includes(query.trim().toLowerCase());

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const first = typed ?? matches[0]?.repo;
      if (jarvis) onPick();
      else if (first) onPick(first);
    }
  };

  return (
    <div id="build-picker" className="build-picker" role="dialog" aria-label="Nueva sesión: elegí el proyecto">
      <input
        className="build-picker-search"
        type="search"
        value={query}
        placeholder="Buscá o pegá owner/nombre"
        aria-label="Buscar proyecto"
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKey}
      />
      <ul className="build-picker-list">
        {jarvis && (
          <li>
            <button type="button" onClick={() => onPick()}>
              <span className="build-picker-name">JARVIS</span>
              <span className="build-picker-tag">este asistente</span>
            </button>
          </li>
        )}
        {typed && (
          <li>
            <button type="button" onClick={() => onPick(typed)}>
              <span className="build-picker-name">Abrir {typed}</span>
            </button>
          </li>
        )}
        {matches.map((item) => (
          <li key={item.repo}>
            <button type="button" onClick={() => onPick(item.repo)}>
              <span className="build-picker-name">{item.repo}</span>
              {item.private && <span className="build-picker-tag">privado</span>}
            </button>
          </li>
        ))}
      </ul>
      {repos === null && <p className="build-picker-note">Cargando tus repositorios…</p>}
      {repos?.error && (
        <p className="build-picker-note" data-tone="orange">
          {repos.error}
        </p>
      )}
      {repos && !repos.error && query.trim() && !jarvis && !typed && matches.length === 0 && <p className="build-picker-note">Ningún repositorio coincide.</p>}
    </div>
  );
}
