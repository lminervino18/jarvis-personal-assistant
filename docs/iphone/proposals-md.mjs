import { readFileSync, writeFileSync } from "node:fs";
const [src, out] = process.argv.slice(2);
const data = JSON.parse(readFileSync(src, "utf8"));
const REC = { si: "Sí", probar: "Probar primero", despues: "Más adelante", no: "No" };
const CLASS = { quick: "quick win", base: "base", grande: "grande", experimental: "experimental" };
const VERIF = { confirmada: "confirmada", limitada: "con limitaciones", "a-probar": "a probar en el iPhone", "requiere-apple": "requiere aprobación de Apple" };
const SUPPORT = { si: "sí", parcial: "parcial", no: "no" };
const cell = (v) => String(v).replaceAll("|", "\\|");
const support = (s) => `${SUPPORT[s.s]}${s.t ? `: ${s.t}` : ""}`;
const refs = (list) => list.map((r) => (r.startsWith("http") ? r : `\`${r}\``)).join(", ");
const prefNames = new Map(data.preferencias.map((p) => [p.id, p.q]));

const lines = [
  "# Propuestas para el iPhone",
  "",
  `Generado desde \`proposals.json\` (versión ${data.version}, ${data.actualizado}), la misma fuente que la página de decisiones. Para cambiar una propuesta, editar el JSON y regenerar: \`node docs/iphone/proposals-md.mjs docs/iphone/proposals.json docs/iphone/proposals.md\`.`,
  "",
  "Cada propuesta dice qué hace en la web instalada, en la app y con Atajos. Las decisiones del dueño no viven acá: se exportan desde la página con los mismos IDs.",
  "",
  "## Resumen",
  "",
  "| Capítulo | Propuesta | Recomendación | Clase | Esfuerzo | Web | App | Verificación | Depende de |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...data.propuestas.map((p) =>
    `| ${p.cap} | ${cell(p.nombre)} (\`${p.id}\`) | ${REC[p.rec]} | ${CLASS[p.clase]} | ${p.esfuerzo} | ${SUPPORT[p.web.s]} | ${SUPPORT[p.app.s]} | ${VERIF[p.verif]} | ${p.deps.join(", ") || "—"} |`,
  ),
  "",
];

for (const cap of data.capitulos) {
  lines.push(`## ${cap.nombre}`, "", cap.intro, "");
  for (const p of data.propuestas.filter((i) => i.cap === cap.id)) {
    lines.push(
      `### ${p.nombre} (\`${p.id}\`)`,
      "",
      p.que,
      "",
      `- **Ejemplo:** ${p.ejemplo}`,
      `- **Web instalada:** ${support(p.web)}`,
      `- **App:** ${support(p.app)}`,
      `- **Atajos:** ${p.atajos}`,
      `- **Hoy:** ${support(p.existe)}`,
      `- **Costo:** ${p.costo} **Permisos:** ${p.permisos}`,
      `- **Límites:** ${p.limites}`,
      `- **Recomendación:** ${p.recomendacion}`,
      `- **Clase y esfuerzo:** ${CLASS[p.clase]}, ${p.esfuerzo}. **Verificación:** ${VERIF[p.verif]}.`,
      ...(p.deps.length ? [`- **Depende de:** ${p.deps.join(", ")}`] : []),
      ...(p.prefs.length ? [`- **Preguntas:** ${p.prefs.map((id) => prefNames.get(id)).join(" · ")}`] : []),
      `- **Técnico:** ${p.detalle}`,
      `- **Origen:** ${p.origen === "nueva" ? "nueva" : `\`${p.origen}\``}. **Reclasificación:** ${p.reclasif.join(", ")}`,
      ...(p.refs.length ? [`- **Referencias:** ${refs(p.refs)}`] : []),
      "",
    );
  }
}

lines.push("## Base técnica", "", "No requieren una decisión del dueño: las decide la implementación cuando una propuesta aprobada las necesita.", "");
for (const b of data.base) {
  lines.push(
    `### ${b.nombre} (\`${b.id}\`)`,
    "",
    b.que,
    "",
    `- **Estado:** ${b.estado}`,
    ...(b.deps.length ? [`- **Depende de:** ${b.deps.join(", ")}`] : []),
    `- **Reclasificación:** ${b.reclasif.join(", ")}`,
    ...(b.refs.length ? [`- **Referencias:** ${refs(b.refs)}`] : []),
    "",
  );
}

lines.push("## Descartadas", "");
for (const n of data.no) lines.push(`- **${n.nombre}** (\`${n.id}\`): ${n.que}`);
lines.push("", "## Fusionadas desde la versión 1", "");
for (const f of data.fusionadas) lines.push(`- \`${f.id}\` → \`${f.en}\`: ${f.motivo}`);
lines.push("");
writeFileSync(out, lines.join("\n"));
