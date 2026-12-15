import { describe, expect, it } from "vitest";
import { importSummary } from "./ContactsRow.js";

describe("importSummary", () => {
  it("tells who was added, who got the owner's name and who was left out", () => {
    expect(importSummary({ created: 2, updated: 1, skipped: 0 })).toBe("Sumé 2 personas y le puse tu nombre a 1 persona que ya conocía.");
    expect(importSummary({ created: 0, updated: 3, skipped: 0 })).toBe("Le puse tu nombre a 3 personas que ya conocía.");
    expect(importSummary({ created: 1, updated: 0, skipped: 1 })).toBe(
      "Sumé 1 persona. Dejé afuera 1 persona: sin teléfono ni mail, o que podían ser más de una persona.",
    );
    expect(importSummary({ created: 0, updated: 0, skipped: 0 })).toBe("No sumé a nadie.");
  });
});
