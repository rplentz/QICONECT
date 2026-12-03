import { describe, expect, it } from "vitest";
import type { ClinicalRecord } from "../../lib/api.js";
import { groupRecordsByPatientAndAttendance } from "./record-groups.js";

function record(
  id: string,
  patientId: string,
  patientName: string,
  attendanceAt: string,
  createdAt = attendanceAt,
): ClinicalRecord {
  return {
    id,
    patientId,
    patientName,
    attendanceAt,
    type: "EVOLUTION",
    title: "Evolução clínica",
    content: {},
    createdAt,
    authorName: "Terapeuta",
  };
}

describe("groupRecordsByPatientAndAttendance", () => {
  it("groups by patient and sorts attendance dates chronologically in the clinic timezone", () => {
    const groups = groupRecordsByPatientAndAttendance([
      record("3", "2", "Bruna", "2026-12-03T15:00:00.000Z"),
      record("2", "1", "Ana", "2026-12-03T01:00:00.000Z"),
      record("1", "1", "Ana", "2026-12-01T15:00:00.000Z"),
    ], "America/Sao_Paulo");

    expect(groups.map((group) => group.patientName)).toEqual(["Ana", "Bruna"]);
    expect(groups[0].attendances.map((attendance) => attendance.dateKey)).toEqual(["2026-12-01", "2026-12-02"]);
  });

  it("sorts evolutions within the same attendance date chronologically", () => {
    const groups = groupRecordsByPatientAndAttendance([
      record("2", "1", "Ana", "2026-12-01T15:00:00.000Z", "2026-12-01T16:00:00.000Z"),
      record("1", "1", "Ana", "2026-12-01T15:00:00.000Z", "2026-12-01T14:00:00.000Z"),
    ], "America/Sao_Paulo");

    expect(groups[0].attendances[0].records.map((item) => item.id)).toEqual(["1", "2"]);
  });
});
