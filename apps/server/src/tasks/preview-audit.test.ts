import { describe, expect, it } from "vitest";
import { auditProblems, auditVerdict } from "./preview-audit.js";
import type { PublicationAudit } from "./task-store.js";

const clean = [{ viewport: "390 px", problems: [] }, { viewport: "1440 px", problems: [] }];
const broken = [{ viewport: "390 px", problems: ["Hay scroll horizontal", "Falta el favicon."] }, { viewport: "1440 px", problems: ["Falta el favicon."] }];
const back: PublicationAudit = { status: "done", problems: [], returned: true };
const rested: PublicationAudit = { status: "done", problems: [], returned: false };

describe("the audit of a review version", () => {
  it("says a problem once, with the widths it showed at when it was not at all of them", () => {
    expect(auditProblems(broken)).toEqual(["Hay scroll horizontal (a 390 px)", "Falta el favicon."]);
  });

  it("always sends the first version back, so the agents see what they built", () => {
    expect(auditVerdict(clean, [])).toEqual({ problems: [], firstLook: true, back: true });
    expect(auditVerdict(clean, [{ status: "skipped", reason: "Sin navegador" }])).toMatchObject({ firstLook: true, back: true });
  });

  it("sends a later version back only with measured problems, and never more than twice in a row", () => {
    expect(auditVerdict(clean, [back])).toMatchObject({ firstLook: false, back: false });
    expect(auditVerdict(broken, [back])).toMatchObject({ back: true });
    expect(auditVerdict(broken, [back, back])).toMatchObject({ back: false });
    expect(auditVerdict(broken, [back, back, rested])).toMatchObject({ back: true });
  });
});
