import { afterEach, describe, expect, it, vi } from "vitest";
import { addMonths, dayOf, knownZone, monthGrid, periodLabel, rangeOf, shiftDay, startOfDay, visibleDays, weekStart } from "./dates.js";

const ZONE = "America/Argentina/Buenos_Aires";
const at = (iso: string) => Date.parse(iso);

afterEach(() => vi.unstubAllEnvs());

describe("agenda dates", () => {
  it("reads the date in the owner's zone around midnight, whatever the device's zone is", () => {
    for (const device of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
      vi.stubEnv("TZ", device);
      expect(new Date(at("2026-12-10T02:59:00Z")).getTimezoneOffset()).toBe(device === "Asia/Tokyo" ? -540 : device === "UTC" ? 0 : 480);
      expect(dayOf(at("2026-12-10T02:59:00Z"), ZONE)).toBe("2026-12-09");
      expect(dayOf(at("2026-12-10T03:00:00Z"), ZONE)).toBe("2026-12-10");
      expect(startOfDay("2026-12-10", ZONE)).toBe(at("2026-12-10T03:00:00Z"));
    }
  });

  it("starts days at local midnight in zones that change their clocks", () => {
    expect(startOfDay("2026-03-29", "Europe/Madrid")).toBe(at("2026-03-28T23:00:00Z"));
    expect(startOfDay("2026-03-30", "Europe/Madrid")).toBe(at("2026-03-29T22:00:00Z"));
    expect(startOfDay("2027-01-01", ZONE)).toBe(at("2027-01-01T03:00:00Z"));
  });

  it("falls back to the owner's zone, not the device's, when a zone is missing or unknown", () => {
    expect(knownZone("Europe/Madrid")).toBe("Europe/Madrid");
    expect(knownZone("Marte/Olympus")).toBe(ZONE);
    expect(knownZone(undefined)).toBe(ZONE);
    expect(knownZone("")).toBe(ZONE);
  });

  it("starts the week on Monday", () => {
    expect(weekStart("2026-12-10")).toBe("2026-12-07");
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2027-01-01")).toBe("2026-12-28");
  });

  it("covers the month with whole weeks, leading and trailing days included", () => {
    const december = monthGrid("2026-12-19");
    expect([december[0], december.at(-1), december.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
    const february = monthGrid("2027-02-10");
    expect([february[0], february.at(-1), february.length]).toEqual(["2027-02-01", "2027-02-28", 28]);
    const march = monthGrid("2026-03-31");
    expect([march[0], march.at(-1), march.length]).toEqual(["2026-02-23", "2026-04-05", 42]);
  });

  it("moves a month without leaving it when the day does not exist", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-03-31", -1)).toBe("2027-02-28");
    expect(addMonths("2026-12-19", 1)).toBe("2027-01-19");
  });

  it("switches views around the same selected day and steps a whole period", () => {
    expect(visibleDays("day", "2026-12-10")).toEqual(["2026-12-10"]);
    expect(visibleDays("week", "2026-12-10")).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(visibleDays("month", "2026-12-10")).toHaveLength(35);
    expect(shiftDay("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("week", "2026-12-10", -1)).toBe("2026-12-03");
    expect(shiftDay("month", "2026-12-10", 1)).toBe("2027-01-10");
  });

  it("asks only for the visible days, from the first midnight to the one after the last", () => {
    expect(rangeOf(visibleDays("week", "2026-12-10"), ZONE)).toEqual({ from: at("2026-12-07T03:00:00Z"), to: at("2026-12-14T03:00:00Z") });
    expect(rangeOf(visibleDays("day", "2026-12-10"), ZONE)).toEqual({ from: at("2026-12-10T03:00:00Z"), to: at("2026-12-11T03:00:00Z") });
    expect(rangeOf(visibleDays("month", "2026-12-10"), ZONE)).toEqual({ from: at("2026-11-30T03:00:00Z"), to: at("2027-01-04T03:00:00Z") });
  });

  it("names the period, with the year only when it is not this one", () => {
    expect(periodLabel("day", "2026-12-10", "2026-12-19")).toBe("Jueves 10 de diciembre");
    expect(periodLabel("week", "2026-12-10", "2026-12-19")).toBe("7 al 13 de diciembre");
    expect(periodLabel("week", "2026-12-30", "2026-12-19")).toBe("28 de diciembre al 3 de enero de 2027");
    expect(periodLabel("week", "2026-12-30", "2027-01-02")).toBe("28 de diciembre de 2026 al 3 de enero");
    expect(periodLabel("month", "2026-12-10", "2026-12-19")).toBe("Diciembre de 2026");
  });
});
