const ovante = {
  name: "Ovante",
  kind: "marca",
  colors: { background: "#EFE7DB", ink: "#2B2B2B", accent: "#8C6A4F", support: "#D9C9B4", extra: ["#5A4030", "#C98A2B", "#6B2A3A"] },
  fonts: { display: "Fraunces", body: "Inter" },
  styles: ["editorial", "elegante"],
  notes:
    "Estudio de Lorenzo y Juan. Café como superficie de marca, crema como luz y fondo en lugar del blanco, carbón para el texto (nunca negro puro), espresso para texto chico, arena para superficies secundarias, laurel dorado como chispa (menos del 5 % de la pieza) y bordó para detalles. Fraunces para títulos e Inter para todo lo demás. Voz directa, cálida y precisa, en rioplatense con voseo: dice qué hace, en cuánto tiempo y a qué precio. Una idea por pieza, mucho aire, superficies lisas.",
  likes: ["mostrar producto real: pantallas y dispositivos", "titular grande y una sola línea de apoyo", "composiciones distintas entre piezas"],
  avoid: ["transformación digital, sinergia, robots, cerebros y circuitos", "degradados, sombras exageradas, emojis y clip-art", "más de un acento laurel por pieza"],
};

export const sql = /* sql */ `
CREATE TABLE design_identities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('marca', 'persona', 'cliente', 'proyecto', 'general')),
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO design_identities (id, name, kind, data_json, created_at, updated_at)
VALUES ('ovante', 'Ovante', 'marca', '${JSON.stringify(ovante).replaceAll("'", "''")}', '2026-12-24T00:00:00.000Z', '2026-12-24T00:00:00.000Z');
`;
