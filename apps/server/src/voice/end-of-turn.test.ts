import { describe, expect, it } from "vitest";
import { END_OF_TURN_WAIT_MS, endOfTurnWaitMs, turnLooksComplete } from "./end-of-turn.js";
import { isBackchannel } from "./filler.js";

describe("end of turn", () => {
  it("closes quickly on questions, short answers and finished sentences", () => {
    for (const text of ["¿Qué hora es?", "Sí.", "Dale", "No, gracias.", "Mandale un WhatsApp a Juan diciendo que llego tarde.", "Buscá el del viernes."]) {
      expect(turnLooksComplete(text), text).toBe(true);
    }
  });

  it("keeps the turn open when the words hang on a connector, an ellipsis or a self-correction", () => {
    for (const text of ["Quiero que...", "Quiero que", "Buscá el de mañana…", "Buscá el de mañana, perdón", "Mandale a", "Necesito", "Revisá el correo y", "Eh", "o sea", ""]) {
      expect(turnLooksComplete(text), text).toBe(false);
    }
  });

  it("waits after a pause only as long as the words ask for", () => {
    for (const text of ["Sí.", "Dale", "No, gracias.", "¿Sí?"]) expect(endOfTurnWaitMs(text), text).toBe(0);
    expect(endOfTurnWaitMs("¿Qué hora es?")).toBe(END_OF_TURN_WAIT_MS.short);
    expect(endOfTurnWaitMs("Mandale un WhatsApp a Juan")).toBe(END_OF_TURN_WAIT_MS.short);
    expect(endOfTurnWaitMs("Pasame el de.")).toBe(END_OF_TURN_WAIT_MS.short);
    expect(endOfTurnWaitMs("Sí, pero")).toBe(END_OF_TURN_WAIT_MS.open);
    expect(endOfTurnWaitMs("")).toBe(END_OF_TURN_WAIT_MS.short);
    expect(endOfTurnWaitMs(" … ")).toBe(END_OF_TURN_WAIT_MS.short);
    for (const text of ["Quiero que...", "Quiero que", "Buscá el de mañana,", "Revisá el correo y", undefined]) {
      expect(endOfTurnWaitMs(text), String(text)).toBe(END_OF_TURN_WAIT_MS.open);
    }
    expect(END_OF_TURN_WAIT_MS.short).toBeLessThan(END_OF_TURN_WAIT_MS.open);
  });

  it("never closes at once on Whisper's punctuation of a sentence cut at a pause", () => {
    for (const text of ["Mándale un WhatsApp a Juan.", "La correspondencia está ahí.", "Hacename una reunión con Lorenzo.", "¿Qué temo mañana?", "¡WhatsApp!", "Busca Meduela.", "Dice Alberto, tengo algo que te puede"]) {
      expect(endOfTurnWaitMs(text), text).toBe(END_OF_TURN_WAIT_MS.short);
    }
    for (const text of ["Los pescados, como no caminan,", "Invitaron a las ranas y los sapos a los flamencos y", "Pero está en un error y es verosímil que..."]) {
      expect(endOfTurnWaitMs(text), text).toBe(END_OF_TURN_WAIT_MS.open);
    }
  });

  it("treats short acknowledgements during the reply as backchannel, not as a new turn", () => {
    for (const text of ["Ajá.", "Sí, claro.", "Dale.", "Mhm", "Ok"]) expect(isBackchannel(text), text).toBe(true);
    for (const text of ["Pará.", "Callate", "Esperá, no.", "No, el del viernes", "Sí, pero mandalo mañana"]) expect(isBackchannel(text), text).toBe(false);
  });
});
