import type { StudioBrand, StudioPlan, StudioRequest } from "@jarvis/contracts";
import { allowedAttachments, applyRequest, keepScenes, normalizePlan, planIssues, totalMs } from "../studio/plan.js";
import { logoComingSoonPlan, samplePlan, sampleRequest, type SampleName } from "../studio/studio-samples.js";
import type { StudioStore, StudioVersion } from "../studio/studio-store.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "studio" };
const DISABLED = "El estudio de video no está configurado en el servidor.";
const NOTE =
  "Se arma en segundo plano (guion, voz, animación, render y control de calidad) y tarda unos minutos: el chat avisa cuando está listo. No digas que ya está. Si falta una parte (voz natural, música, video generado por IA), el aviso dice cuál.";

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function attachmentProblem(ctx: ToolContext, ids: readonly string[]): string | undefined {
  for (const id of ids) {
    if (!ctx.services.attachments?.get(id)) return "Uno de los archivos adjuntos no existe: pedile al dueño que lo vuelva a mandar.";
  }
  return undefined;
}

function checkedPlan(ctx: ToolContext, plan: StudioPlan, request: StudioRequest, parent?: StudioPlan): { plan: StudioPlan; warnings: string[] } | { problem: ReturnType<typeof fail> } {
  const allowed = allowedAttachments(request, ctx.services.studio?.brand(), parent);
  const normalized = applyRequest(normalizePlan(plan), request);
  const issues = planIssues(normalized, { has: (id) => allowed.has(id) && Boolean(ctx.services.attachments?.get(id)) }, request);
  if (issues.errors.length > 0) return { problem: fail("invalid_input", `El plan tiene problemas: ${issues.errors.slice(0, 5).join(" ")}`) };
  return { plan: normalized, warnings: issues.warnings };
}

function summary(store: StudioStore, version: StudioVersion, includePlan: boolean) {
  const ready = store.latestReady(version.studioId);
  return {
    studioId: version.studioId,
    title: version.plan?.title ?? store.get(version.studioId)?.title,
    version: version.version,
    status: version.held ? "para_revisar" : version.status,
    stage: version.stage,
    progress: Math.round(version.progress * 100),
    ...(version.durationMs !== undefined ? { duration: seconds(version.durationMs) } : {}),
    ...(version.error ? { error: version.error } : {}),
    ...(version.notes.length > 0 ? { notes: version.notes } : {}),
    ...(ready
      ? {
          readyVersion: ready.version,
          files: { full: ready.files.full, light: ready.files.light, thumbnail: ready.files.thumbnail, captions: ready.files.srt },
          checks: ready.qa?.checks.map((check) => `${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}`),
          measured: ready.usage ? { renderMs: ready.usage.renderMs, totalMs: ready.usage.totalMs, costUsd: ready.usage.costUsd, engine: ready.usage.engine, model: ready.usage.model, voice: ready.usage.voiceEngine } : undefined,
        }
      : {}),
    versions: store.versions(version.studioId).map((item) => ({ version: item.version, status: item.status })),
    ...(includePlan && version.plan ? { plan: version.plan } : {}),
  };
}

export const studioCreate = defineTool({
  name: "studio_create",
  description:
    "Estudio de video: genera un video animado a partir de un pedido en lenguaje natural (reel, explicativo, anuncio, producto en 3D, tipografía en movimiento) con voz, subtítulos, música y efectos de sonido, en vertical, horizontal o cuadrado, MP4 listo para el iPhone. Pasá el pedido tal cual lo dijo el dueño y lo que haya decidido (formato, duración, voz, subtítulos, música, adjuntos); el estudio infiere estilo y ritmo y escribe el guion y la línea de tiempo, y no inventa datos del proyecto (usa solo los de la marca). Con reviewFirst arma el guion y espera el visto bueno (studio_approve) antes de renderizar. Pregunta solo si falta algo indispensable. Para cambiar un video ya hecho usá studio_revise; para video generado por IA con tomas reales de cámara, ai_video_create.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const problem = attachmentProblem(ctx, input.attachmentIds);
    if (problem) return fail("invalid_input", problem);
    const { plan: given, ...request } = input;
    let plan: StudioPlan | undefined;
    let warnings: string[] = [];
    if (given) {
      const checked = checkedPlan(ctx, given, request);
      if ("problem" in checked) return checked.problem;
      plan = checked.plan;
      warnings = checked.warnings;
    }
    const version = store.create({ request, ...(plan ? { plan } : {}), review: request.reviewFirst }, plan?.title ?? request.request.slice(0, 60), ctx.services.ownerName ?? "su dueño", ctx.now());
    const card = store.card(version.studioId);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ studioId: version.studioId, version: version.version, status: version.status, ...(plan ? { duration: seconds(totalMs(plan)) } : {}), ...(warnings.length > 0 ? { warnings } : {}) }], { note: NOTE });
  },
});

export const studioRevise = defineTool({
  name: "studio_revise",
  description:
    "Hace una versión nueva de un video del estudio sin rehacer lo que no cambia: «dejá el inicio igual y cambiá el final», «hacelo más corto», «pasalo a horizontal». Indicá el cambio con las palabras del dueño y, si hace falta, las escenas que no deben tocarse (ids de studio_status con includePlan); esas se reutilizan tal cual. La versión anterior queda disponible.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const current = store.version(input.studioId);
    if (!current) return fail("not_found", "No encuentro ese video.");
    const parent = store.latestReady(input.studioId) ?? current;
    if (!parent.plan) return fail("invalid_input", "Ese video todavía no tiene guion: esperá a que termine de planificarse.");
    const request: StudioRequest = { ...parent.request, request: input.instruction, reviewFirst: input.reviewFirst ?? false };
    const keep = input.keepScenes ?? [];
    let plan: StudioPlan | undefined;
    if (input.plan) {
      const checked = checkedPlan(ctx, input.plan, parent.request, parent.plan);
      if ("problem" in checked) return checked.problem;
      plan = keep.length > 0 ? keepScenes(parent.plan, checked.plan, keep) : checked.plan;
    }
    const version = store.revise(input.studioId, { request, ...(plan ? { plan } : {}), review: request.reviewFirst, instruction: input.instruction, parentVersion: parent.version, keep }, ctx.now());
    if (!version) return fail("not_found", "No encuentro ese video.");
    const card = store.card(version.studioId);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ studioId: version.studioId, version: version.version, status: version.status, basedOn: parent.version }], { note: NOTE });
  },
});

export const studioStatus = defineTool({
  name: "studio_status",
  description: "Estado de un video del estudio (etapa, avance, duración, archivos, controles de calidad, tiempos medidos, versiones y, si lo pedís, el plan completo con las escenas) o, sin studioId, la lista de los últimos videos.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    if (!input.studioId) {
      return ok(
        SOURCE,
        store.list(10).map((studio) => ({ studioId: studio.id, title: studio.title, version: studio.currentVersion, status: studio.status, ...(studio.durationMs ? { duration: seconds(studio.durationMs) } : {}) })),
      );
    }
    const version = store.version(input.studioId);
    if (!version) return fail("not_found", "No encuentro ese video.");
    return ok(SOURCE, [summary(store, version, input.includePlan ?? false)]);
  },
});

export const studioApprove = defineTool({
  name: "studio_approve",
  description: "Aprueba el guion de un video que quedó esperando el visto bueno (reviewFirst) para que el estudio lo renderice, o un video terminado que quedó «para revisar» por un problema grave, solo cuando el dueño lo vio y dice que está bien. Para pedir cambios al guion usá studio_revise.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const version = store.version(input.studioId);
    if (!version) return fail("not_found", "No encuentro ese video.");
    if (version.held && store.release(input.studioId, version.version, ctx.now())) {
      const card = store.card(input.studioId, version.version);
      if (card) ctx.emitCard(card);
      return ok(SOURCE, [{ studioId: input.studioId, version: version.version, status: "ready" }]);
    }
    if (version.status !== "draft") return fail("invalid_input", "Ese video no está esperando aprobación.");
    if (!store.approve(input.studioId, version.version, ctx.now())) return fail("invalid_input", "Ese video ya no está esperando aprobación.");
    const card = store.card(input.studioId, version.version);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ studioId: input.studioId, version: version.version, status: "queued" }], { note: NOTE });
  },
});

export const studioControl = defineTool({
  name: "studio_control",
  description: "Cancela o reintenta la versión actual de un video del estudio (reintentar sirve cuando falló o se canceló; reutiliza las escenas ya renderizadas).",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const version = store.version(input.studioId);
    if (!version) return fail("not_found", "No encuentro ese video.");
    const done = input.action === "cancel" ? store.cancel(input.studioId, version.version, ctx.now()) : store.retry(input.studioId, version.version, ctx.now());
    if (!done) return fail("invalid_input", input.action === "cancel" ? "Ese video ya no se está armando." : "Ese video no está fallado ni cancelado.");
    const card = store.card(input.studioId, version.version);
    if (card) ctx.emitCard(card);
    return ok(SOURCE, [{ studioId: input.studioId, version: version.version, action: input.action }]);
  },
});

export const studioBrand = defineTool({
  name: "studio_brand",
  description:
    "Perfil de marca del estudio (Lorenzo+Juan): logo, colores, tipografías, tono, datos confirmados y ejemplos aprobados. Con get lo lee; con set guarda solo los campos que mandes. Sin perfil, el estudio usa un estilo provisorio editable y no inventa nada del proyecto. Guardá en «facts» solo lo que el dueño confirmó.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const current = store.brand();
    if (input.action === "get") return ok(SOURCE, [current ?? { provisional: true, note: "Todavía no hay perfil de marca: se usa el estilo provisorio." }]);
    if (!input.brand) return fail("invalid_input", "Mandá los campos de la marca que querés guardar.");
    const merged: StudioBrand = {
      name: input.brand.name ?? current?.name ?? "Lorenzo+Juan",
      ...(input.brand.logoAttachmentId ?? current?.logoAttachmentId ? { logoAttachmentId: (input.brand.logoAttachmentId ?? current?.logoAttachmentId)! } : {}),
      palette: { ...current?.palette, ...input.brand.palette },
      fonts: { ...current?.fonts, ...input.brand.fonts },
      ...(input.brand.tone ?? current?.tone ? { tone: (input.brand.tone ?? current?.tone)! } : {}),
      facts: input.brand.facts ?? current?.facts ?? [],
      examples: input.brand.examples ?? current?.examples ?? [],
    };
    const problem = attachmentProblem(ctx, [...(merged.logoAttachmentId ? [merged.logoAttachmentId] : []), ...merged.examples.flatMap((example) => (example.attachmentId ? [example.attachmentId] : []))]);
    if (problem) return fail("invalid_input", problem);
    store.saveBrand(merged, ctx.now());
    return ok(SOURCE, [merged]);
  },
});

const SAMPLE_ORDER: SampleName[] = ["logo", "eclipse", "product", "edit", "pizzeria", "padel"];

export const studioSamples = defineTool({
  name: "studio_samples",
  description:
    "Genera las cuatro pruebas de aceptación del estudio con material propio y sin costo (con `which` también «pizzeria» y «padel»: anuncios de 25 s con una aplicación de demostración grabada funcionando dentro de un celular y una computadora, con voz, subtítulos y revisión visual): 1) Lorenzo+Juan vertical de 12 s con tipografía cinética, 2) explicativo horizontal de 30 s sobre el eclipse solar con voz y subtítulos, 3) auriculares ficticios en 3D vertical de 10 s, 4) edición de la primera que cambia solo los últimos dos segundos («Próximamente»). La cuarta necesita la primera lista: pedila de nuevo cuando termine.",
  async execute(ctx, input) {
    const store = ctx.services.studio;
    if (!store) return fail("disabled", DISABLED);
    const wanted = SAMPLE_ORDER.filter((name) => (input.which ? input.which.includes(name) : name !== "pizzeria" && name !== "padel"));
    const started: Record<string, unknown>[] = [];
    const notes: string[] = [];
    for (const name of wanted) {
      if (name === "edit") {
        const logo = store.list(50).find((studio) => studio.title === samplePlan("logo").title);
        const ready = logo ? store.latestReady(logo.id) : undefined;
        if (!logo || !ready) {
          notes.push("La edición necesita la prueba de Lorenzo+Juan lista: pedila de nuevo cuando termine.");
          continue;
        }
        const request = sampleRequest("edit");
        const version = store.revise(logo.id, { request, plan: logoComingSoonPlan(), review: false, instruction: request.request, parentVersion: ready.version, keep: ["apertura", "ritmo"] }, ctx.now());
        if (version) started.push({ sample: name, studioId: version.studioId, version: version.version });
        continue;
      }
      const plan = samplePlan(name);
      const version = store.create({ request: sampleRequest(name), plan, review: false }, plan.title, ctx.services.ownerName ?? "su dueño", ctx.now());
      const card = store.card(version.studioId);
      if (card) ctx.emitCard(card);
      started.push({ sample: name, studioId: version.studioId, version: version.version });
    }
    return ok(SOURCE, started, { note: [NOTE, ...notes].join(" ") });
  },
});

export const studioTools = [studioCreate, studioRevise, studioStatus, studioApprove, studioControl, studioBrand, studioSamples] as const;
