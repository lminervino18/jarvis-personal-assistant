import { readFileSync, writeFileSync } from "node:fs";
const [src, out] = process.argv.slice(2);
const items = JSON.parse(readFileSync(src, "utf8"));
const CLASS = { quick: "Quick wins", estructural: "Mejoras estructurales", avanzada: "Integraciones avanzadas", experimental: "Experimentales", no: "No vale la pena" };
const STATE = { verificada: "Implementada y verificada", parcial: "Implementada parcialmente", "sin-verificar": "Implementada sin verificar", pendiente: "Pendiente", experimental: "Experimental", "no-viable": "No viable" };
const IMPACT = ["", "bajo", "medio", "alto"];
const cell = (v) => String(v).replaceAll("|", "\\|");
const lines = [
  "# Propuestas para el iPhone",
  "",
  "Generado desde `proposals.json` (la misma fuente que la página de decisiones). Para cambiar una propuesta, editar el JSON y regenerar este archivo.",
  "",
  "Estados: implementada y verificada, implementada parcialmente, implementada sin verificar, pendiente, experimental, no viable.",
  "",
  "## Matriz",
  "",
  "| Prioridad | Propuesta | Clase | Área | Estado | Impacto | Complejidad | Esfuerzo | Depende de |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...[...items].sort((a, b) => a.prioridad - b.prioridad).map((p) =>
    `| ${p.prioridad} | ${cell(p.nombre)} | ${CLASS[p.clase]} | ${p.area} | ${STATE[p.estado]} | ${IMPACT[p.impacto]} | ${p.complejidad} | ${p.esfuerzo} (${cell(p.dias)} ${p.dias === "1" ? "día" : "días"}) | ${p.deps.join(", ") || "—"} |`,
  ),
  "",
];
for (const [key, title] of Object.entries(CLASS)) {
  lines.push(`## ${title}`, "");
  for (const p of items.filter((i) => i.clase === key).sort((a, b) => a.prioridad - b.prioridad)) {
    lines.push(
      `### ${p.nombre} (\`${p.id}\`)`,
      "",
      p.desc,
      "",
      `- **Utilidad:** ${p.utilidad}`,
      `- **Estado:** ${STATE[p.estado]}. ${p.evidencia}`,
      `- **Viabilidad:** ${p.viabilidad}`,
      `- **iPhone:** ${p.iphone}`,
      `- **Costo:** ${p.costo}. **Recursos:** ${p.recursos}`,
      `- **Riesgos:** ${p.riesgos}`,
      `- **Restricciones:** ${p.restricciones}`,
      `- **Recomendación:** ${p.recomendacion}`,
      ...(p.refs.length ? [`- **Referencias:** ${p.refs.map((r) => (r.startsWith("http") ? r : `\`${r}\``)).join(", ")}`] : []),
      "",
    );
  }
}
writeFileSync(out, lines.join("\n"));
