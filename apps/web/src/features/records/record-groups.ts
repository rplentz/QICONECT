import { getDateKeyInTimeZone } from "@qiconect/contracts";
import type { ClinicalRecord } from "../../lib/api.js";

export interface AttendanceEvolutionGroup {
  dateKey: string;
  records: ClinicalRecord[];
}

export interface PatientEvolutionGroup {
  patientId: string;
  patientName: string;
  attendances: AttendanceEvolutionGroup[];
}

export function groupRecordsByPatientAndAttendance(
  records: ClinicalRecord[],
  timeZone: string,
): PatientEvolutionGroup[] {
  const patients = new Map<string, Map<string, ClinicalRecord[]>>();
  const patientNames = new Map<string, string>();

  for (const record of records) {
    const patientId = record.patientId ?? record.patientName ?? "unknown";
    const patientName = record.patientName ?? "Paciente";
    const attendanceDate = record.attendanceAt ?? record.createdAt;
    const parsedDate = attendanceDate ? new Date(attendanceDate) : null;
    const dateKey = parsedDate && !Number.isNaN(parsedDate.getTime())
      ? getDateKeyInTimeZone(parsedDate, timeZone)
      : "";

    let attendanceGroups = patients.get(patientId);
    if (!attendanceGroups) {
      attendanceGroups = new Map();
      patients.set(patientId, attendanceGroups);
    }
    patientNames.set(patientId, patientName);
    let groupedRecords = attendanceGroups.get(dateKey);
    if (!groupedRecords) {
      groupedRecords = [];
      attendanceGroups.set(dateKey, groupedRecords);
    }
    groupedRecords.push(record);
  }

  return [...patients.entries()]
    .map(([patientId, attendanceGroups]) => ({
      patientId,
      patientName: patientNames.get(patientId) ?? "Paciente",
      attendances: [...attendanceGroups.entries()]
        .sort(([first], [second]) => first && second ? first.localeCompare(second) : first ? -1 : second ? 1 : 0)
        .map(([dateKey, groupedRecords]) => ({
          dateKey,
          records: groupedRecords.sort((first, second) =>
            (Date.parse(first.createdAt) || 0) - (Date.parse(second.createdAt) || 0)
            || first.id.localeCompare(second.id),
          ),
        })),
    }))
    .sort((first, second) => first.patientName.localeCompare(second.patientName, "pt-BR"));
}
