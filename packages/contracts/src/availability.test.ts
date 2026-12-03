import { describe, expect, it } from "vitest";
import {
  getDateKeysInMonth,
  getPatientSlotIntervalMinutes,
  getPatientSlotsForDate,
  type AvailabilityWindow,
  type BusyAppointment,
} from "./availability.js";

const availability: AvailabilityWindow[] = [
  { therapistId: "7", weekday: 1, startsAt: "08:00:00", endsAt: "10:00:00" },
];

describe("getPatientSlotsForDate", () => {
  it("creates future slots within the therapist's weekly availability", () => {
    const slots = getPatientSlotsForDate(
      "2026-12-07",
      "7",
      availability,
      60,
      [],
      "America/Sao_Paulo",
      new Date("2026-12-01T00:00:00.000Z"),
    );

    expect(slots.map((slot) => slot.time)).toEqual(["08:00", "09:00"]);
    expect(slots[0].startsAt).toBe("2026-12-07T11:00:00.000Z");
  });

  it("uses the therapy duration when it exceeds one hour", () => {
    const slots = getPatientSlotsForDate(
      "2026-12-07",
      "7",
      [{ therapistId: "7", weekday: 1, startsAt: "08:00:00", endsAt: "12:00:00" }],
      90,
      [],
      "America/Sao_Paulo",
      new Date("2026-12-01T00:00:00.000Z"),
    );

    expect(slots.map((slot) => slot.time)).toEqual(["08:00", "09:30"]);
  });

  it("keeps a minimum one-hour interval for shorter therapies", () => {
    const slots = getPatientSlotsForDate(
      "2026-12-07",
      "7",
      availability,
      30,
      [],
      "America/Sao_Paulo",
      new Date("2026-12-01T00:00:00.000Z"),
    );

    expect(slots.map((slot) => slot.time)).toEqual(["08:00", "09:00"]);
    expect(getPatientSlotIntervalMinutes(30)).toBe(60);
  });

  it("excludes elapsed times and slots overlapping non-cancelled appointments", () => {
    const appointments: BusyAppointment[] = [
      {
        startsAt: "2026-12-07T11:00:00.000Z",
        endsAt: "2026-12-07T12:00:00.000Z",
        status: "CONFIRMED",
      },
      {
        startsAt: "2026-12-07T12:00:00.000Z",
        endsAt: "2026-12-07T13:00:00.000Z",
        status: "CANCELLED",
      },
    ];

    const slots = getPatientSlotsForDate(
      "2026-12-07",
      "7",
      availability,
      60,
      appointments,
      "America/Sao_Paulo",
      new Date("2026-12-07T11:30:00.000Z"),
    );

    expect(slots.map((slot) => slot.time)).toEqual(["09:00"]);
  });
});

describe("getDateKeysInMonth", () => {
  it("includes leap days and returns a complete month", () => {
    expect(getDateKeysInMonth("2024-02")).toHaveLength(29);
    expect(getDateKeysInMonth("2024-02")[28]).toBe("2024-02-29");
    expect(getDateKeysInMonth("2026-04")).toHaveLength(30);
  });

  it("rejects malformed months", () => {
    expect(() => getDateKeysInMonth("2026-13")).toThrow(RangeError);
  });
});
