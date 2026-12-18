import type { BuildRepo } from "@jarvis/contracts";
import { ProjectError, type RepoProjects } from "../projects/repo-projects.js";
import type { BuildSessionRepo } from "./build-chat-store.js";

/** The owner's GitHub repositories, for Construir sessions that work on them instead of JARVIS. */
export interface BuildRepoSource {
  /** The repositories a session can open, most recently pushed first. */
  list(): Promise<BuildRepo[]>;
  /** Clones or updates the copy the runner starts from; answers its project folder and the repository with its base branch. */
  prepare(repo: string): Promise<{ project: string; repo: BuildSessionRepo }>;
}

/**
 * Construir reaches the owner's repositories exactly as tasks do: the server clones them with the
 * GitHub connection into the projects folder, and the runner only ever copies that folder. Where each
 * publication lands is decided when it is published, from the repository's own instructions.
 */
export function buildRepoSource(projects: RepoProjects): BuildRepoSource {
  return {
    list: () => projects.repos(),
    prepare: async (input) => {
      const { project, target } = await projects.prepare(input);
      if (target.kind !== "github") throw new ProjectError("invalid_input", "Eso no es un repositorio de GitHub.");
      return { project, repo: { repo: target.repo, base: target.base } };
    },
  };
}
