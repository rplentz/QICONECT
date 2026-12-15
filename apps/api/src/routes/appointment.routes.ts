import { Router } from "express";
import {
  addCalendarDays,
  canPatientCancelAppointment,
  getDateKeysInMonth,
  getDateKeyInTimeZone,
  getPatientSlotIntervalMinutes,
  getPatientSlotsForDate,
  type AvailabilityWindow,
  type BusyAppointment,
} from "@qiconect/contracts";
import { z } from "zod";
import { db } from "../db/database.js";
import { getAuth, requireAuth, requireRole } from "../middleware/auth.js";
import { queueAppointmentNotice, queueCancellationNotice } from "../services/notifications.js";
import { HttpError } from "../utils/http-error.js";

export const appointmentRouter = Router();
const statusName = (id: number) => ({ 1: "ACTIVE", 2: "INACTIVE", 3: "CONFIRMED", 4: "CANCELLED", 5: "RESCHEDULED", 6: "WAITING", 7: "IN_PROGRESS", 8: "PAID" } as Record<number, string>)[id] ?? "WAITING";
async function hasUserPhoneColumn(): Promise<boolean> {
  const column = await db.first(
    "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='USUARIO' AND COLUMN_NAME='telefone'",
  ) as { count: number };
  return Number(column.count) > 0;
}
async function hasTherapistSpecialtyStatusColumn(): Promise<boolean> {
  const column = await db.first(
    "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='TERAPEUTA_ESPECIALIDADE' AND COLUMN_NAME='status'",
  ) as { count: number };
  return Number(column.count) > 0;
}
const select = `SELECT a.id,CAST(a.paciente_id AS CHAR) AS patientId,CAST(a.terapeuta_id AS CHAR) AS therapistId,
  CAST(a.terapia_id AS CHAR) AS therapyId,a.dt_inicio AS startsAt,a.dt_fim AS endsAt,s.nome AS statusName,a.status,
  a.paciente_id,a.terapeuta_id,a.terapia_id,
  t.nome AS therapyName,pu.nome AS patientName,tu.nome AS therapistName
  FROM AGENDA a JOIN STATUS s ON s.id=a.status JOIN TERAPIA t ON t.id=a.terapia_id
  JOIN PACIENTE p ON p.id=a.paciente_id JOIN USUARIO pu ON pu.id=p.usuario_id
  JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id`;

async function rowsForClinic(clinicId: number, role: string, userId: number): Promise<Array<Record<string, any>>> {
  const patient = role === "PATIENT"
    ? await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?", [userId, clinicId]) as { id: number } | undefined
    : undefined;
  const therapist = role === "THERAPIST"
    ? await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [userId]) as { id: number } | undefined
    : undefined;
  return await db.query(
    `${select} WHERE p.clinica_id=? AND (? IS NULL OR a.paciente_id=?) AND (? IS NULL OR a.terapeuta_id=?) ORDER BY a.dt_inicio`,
    [clinicId, patient?.id ?? null, patient?.id ?? null, therapist?.id ?? null, therapist?.id ?? null],
  ) as Array<Record<string, any>>;
}

function mapAppointment(row: Record<string, any>) {
  return { ...row, id: String(row.id), status: statusName(row.status), rescheduledAt: row.status === 5 ? row.startsAt : null };
}

async function ensureAvailability(
  therapistId: number,
  start: Date,
  end: Date,
  clinicId: number,
  durationMinutes: number,
  timeZone: string,
): Promise<void> {
  const localStart = new Date(start.toLocaleString("en-US", { timeZone }));
  const localEnd = new Date(end.toLocaleString("en-US", { timeZone }));
  if (localStart.toDateString() !== localEnd.toDateString()) throw new HttpError(400, "INVALID_SLOT", "O atendimento deve ocorrer no mesmo dia.");
  const therapist = await db.first("SELECT usuario_id FROM TERAPEUTA WHERE id=?", [therapistId]) as { usuario_id: number } | undefined;
  if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado.");
  const weekday = localStart.getDay();
  const fmt = (date: Date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const availableWindows = await db.query(
    `SELECT hr_ini AS startsAt FROM TERAPEUTA_DISPONIBILIDADE
     WHERE usuario_id=? AND clinica_id=? AND dia_semana=? AND hr_ini<=? AND hr_fim>=?`,
    [therapist.usuario_id, clinicId, weekday, fmt(localStart), fmt(localEnd)],
  ) as Array<{ startsAt: string }>;
  if (availableWindows.length === 0) {
    throw new HttpError(409, "OUTSIDE_AVAILABILITY", "Este horário está fora da disponibilidade do terapeuta.");
  }

  const startMinutes = localStart.getHours() * 60 + localStart.getMinutes();
  const intervalMinutes = getPatientSlotIntervalMinutes(durationMinutes);
  const matchesInterval = start.getSeconds() === 0
    && start.getMilliseconds() === 0
    && availableWindows.some((window) => {
      const [hours, minutes] = window.startsAt.slice(0, 5).split(":").map(Number);
      const offsetMinutes = startMinutes - hours * 60 - minutes;
      return offsetMinutes >= 0 && offsetMinutes % intervalMinutes === 0;
    });
  if (!matchesInterval) {
    throw new HttpError(409, "INVALID_SLOT_INTERVAL", "Os horários devem respeitar a duração da terapia e o intervalo mínimo de 1 hora.");
  }
}

async function ensureNoConflict(clinicId: number, patientId: number, therapistId: number, start: Date, end: Date, excluding?: number): Promise<void> {
  const conflict = await db.first(
    `SELECT 1 FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id
     WHERE p.clinica_id=? AND a.status<>4 AND a.dt_inicio<? AND a.dt_fim>?
       AND (a.terapeuta_id=? OR a.paciente_id=?) AND (? IS NULL OR a.id<>?) LIMIT 1`,
    [clinicId, end, start, therapistId, patientId, excluding ?? null, excluding ?? null],
  );
  if (conflict) throw new HttpError(409, "SLOT_TAKEN", "Este horário não está mais disponível.");
}

appointmentRouter.get("/appointments/available-slots", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    if (auth.role !== "PATIENT" && auth.role !== "CLINIC_ADMIN") {
      throw new HttpError(403, "FORBIDDEN", "Você não pode consultar horários para agendamento.");
    }
    const input = z.object({
      therapistId: z.coerce.number().int().positive(),
      therapyId: z.coerce.number().int().positive(),
      patientId: z.coerce.number().int().positive().optional(),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    }).parse(request.query);
    const clinicId = Number(auth.clinicId);
    if (auth.role === "CLINIC_ADMIN" && !input.patientId) {
      throw new HttpError(400, "PATIENT_REQUIRED", "Selecione um paciente para consultar a disponibilidade.");
    }
    const patient = auth.role === "PATIENT"
      ? await db.first(
        "SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?",
        [Number(auth.userId), clinicId],
      ) as { id: number } | undefined
      : input.patientId
        ? await db.first(
          "SELECT id FROM PACIENTE WHERE id=? AND clinica_id=?",
          [input.patientId, clinicId],
        ) as { id: number } | undefined
        : undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    const therapist = await db.first(
      `SELECT tr.id FROM TERAPEUTA tr JOIN USUARIO_CLINICA uc ON uc.usuario_id=tr.usuario_id
       WHERE tr.id=? AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
      [input.therapistId, clinicId],
    ) as { id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado nesta clínica.");
    const therapy = await db.first(
      "SELECT duracao_min AS durationMinutes,especialidade_id AS specialtyId FROM TERAPIA WHERE id=? AND status=1",
      [input.therapyId],
    ) as { durationMinutes: number; specialtyId: number } | undefined;
    if (!therapy) throw new HttpError(404, "THERAPY_NOT_FOUND", "Terapia não encontrada.");
    const specialtyStatusAvailable = await hasTherapistSpecialtyStatusColumn();
    const activeSpecialtyFilter = specialtyStatusAvailable ? " AND status=1" : "";
    const therapistOffersTherapy = await db.first(
      `SELECT 1 FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND especialidade_id=? AND clinica_id=?${activeSpecialtyFilter}`,
      [therapist.id, therapy.specialtyId, clinicId],
    );
    if (!therapistOffersTherapy) throw new HttpError(409, "THERAPY_NOT_ASSIGNED", "Esta terapia não está vinculada ao terapeuta selecionado.");

    const availability = await db.query(
      `SELECT CAST(t.id AS CHAR) AS therapistId,d.dia_semana AS weekday,
        d.hr_ini AS startsAt,d.hr_fim AS endsAt
       FROM TERAPEUTA_DISPONIBILIDADE d
       JOIN TERAPEUTA t ON t.usuario_id=d.usuario_id
       JOIN TERAPEUTA_ESPECIALIDADE te ON te.terapeuta_id=t.id AND te.clinica_id=d.clinica_id${specialtyStatusAvailable ? " AND te.status=1" : ""}
       JOIN USUARIO_CLINICA uc ON uc.usuario_id=t.usuario_id AND uc.clinica_id=d.clinica_id
         AND uc.perfil_id=3 AND uc.status=1
       WHERE d.clinica_id=? AND t.id=? AND te.especialidade_id=?
       ORDER BY t.id,d.dia_semana,d.hr_ini`,
      [clinicId, therapist.id, therapy.specialtyId],
    ) as AvailabilityWindow[];
    const therapistIds = [...new Set(availability.map((window) => String(window.therapistId)))];
    if (therapistIds.length === 0) {
      response.json({ slots: [] });
      return;
    }

    const today = getDateKeyInTimeZone(new Date(), auth.clinicTimezone);
    const dateKeys = getDateKeysInMonth(input.month ?? today.slice(0, 7));
    const rangeStart = new Date(`${addCalendarDays(dateKeys[0], -1)}T00:00:00.000Z`);
    const rangeEnd = new Date(`${addCalendarDays(dateKeys[dateKeys.length - 1], 2)}T00:00:00.000Z`);
    const therapistPlaceholders = therapistIds.map(() => "?").join(",");
    const conflicts = await db.query(
      `SELECT CAST(a.terapeuta_id AS CHAR) AS therapistId,CAST(a.paciente_id AS CHAR) AS patientId,
        a.dt_inicio AS startsAt,a.dt_fim AS endsAt
       FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id
       WHERE p.clinica_id=? AND (a.status IS NULL OR a.status<>4)
         AND a.dt_inicio<? AND a.dt_fim>?
         AND (a.terapeuta_id IN (${therapistPlaceholders}) OR a.paciente_id=?)`,
      [clinicId, rangeEnd, rangeStart, ...therapistIds.map(Number), patient.id],
    ) as Array<{
      therapistId: string;
      patientId: string;
      startsAt: Date | string;
      endsAt: Date | string;
    }>;
    const busyByTherapist = new Map<string, BusyAppointment[]>();
    for (const therapistId of therapistIds) {
      busyByTherapist.set(
        therapistId,
        conflicts
          .filter((conflict) => conflict.therapistId === therapistId || Number(conflict.patientId) === patient.id)
          .map((conflict) => ({
            startsAt: new Date(conflict.startsAt).toISOString(),
            endsAt: new Date(conflict.endsAt).toISOString(),
            status: "CONFIRMED",
          })),
      );
    }

    const slots: Array<{ therapistId: string; startsAt: string }> = [];
    for (const dateKey of dateKeys) {
      for (const therapistId of therapistIds) {
        const therapistSlots = getPatientSlotsForDate(
          dateKey,
          therapistId,
          availability,
          therapy.durationMinutes,
          busyByTherapist.get(therapistId) ?? [],
          auth.clinicTimezone,
        );
        slots.push(...therapistSlots.map((slot) => ({ therapistId, startsAt: slot.startsAt })));
      }
    }
    slots.sort((left, right) => left.startsAt.localeCompare(right.startsAt));
    response.json({ slots });
  } catch (error) {
    next(error);
  }
});

appointmentRouter.get("/appointments", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const appointments = await rowsForClinic(Number(auth.clinicId), auth.role, Number(auth.userId));
  response.json({ appointments: appointments.map(mapAppointment) });
});

appointmentRouter.post("/appointments", requireAuth, async (request, response, next) => {
  try {
    const input = z.object({
      therapistId: z.coerce.number().positive(),
      therapyId: z.coerce.number().positive(),
      patientId: z.coerce.number().positive().optional(),
      startsAt: z.string().datetime({ offset: true }),
    }).parse(request.body);
    const auth = getAuth(request);
    const patient = auth.role === "PATIENT"
      ? await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?", [Number(auth.userId), Number(auth.clinicId)]) as { id: number } | undefined
      : await db.first("SELECT id FROM PACIENTE WHERE id=? AND clinica_id=?", [input.patientId ?? null, Number(auth.clinicId)]) as { id: number } | undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    const therapist = await db.first(
      `SELECT tr.id,tr.usuario_id FROM TERAPEUTA tr JOIN USUARIO_CLINICA uc ON uc.usuario_id=tr.usuario_id
       WHERE tr.id=? AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
      [input.therapistId, Number(auth.clinicId)],
    ) as { id: number; usuario_id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado nesta clínica.");
    const therapy = await db.first(
      "SELECT duracao_min,especialidade_id AS specialtyId FROM TERAPIA WHERE id=? AND status=1",
      [input.therapyId],
    ) as { duracao_min: number; specialtyId: number } | undefined;
    if (!therapy) throw new HttpError(404, "THERAPY_NOT_FOUND", "Terapia não encontrada.");
    const specialtyStatusAvailable = await hasTherapistSpecialtyStatusColumn();
    const activeSpecialtyFilter = specialtyStatusAvailable ? " AND status=1" : "";
    const therapistOffersTherapy = await db.first(
      `SELECT 1 FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND especialidade_id=? AND clinica_id=?${activeSpecialtyFilter}`,
      [therapist.id, therapy.specialtyId, Number(auth.clinicId)],
    );
    if (!therapistOffersTherapy) throw new HttpError(409, "THERAPY_NOT_ASSIGNED", "Esta terapia não está vinculada ao terapeuta selecionado.");
    const start = new Date(input.startsAt);
    const end = new Date(start.getTime() + therapy.duracao_min * 60000);
    await ensureAvailability(therapist.id, start, end, Number(auth.clinicId), therapy.duracao_min, auth.clinicTimezone);
    await ensureNoConflict(Number(auth.clinicId), patient.id, therapist.id, start, end);
    const result = await db.execute(
      "INSERT INTO AGENDA(paciente_id,terapeuta_id,terapia_id,dt_inicio,dt_fim,status) VALUES(?,?,?,?,?,3)",
      [patient.id, therapist.id, input.therapyId, start, end],
    );
    const userPhoneColumn = await hasUserPhoneColumn();
    const patientPhoneExpression = userPhoneColumn ? "COALESCE(NULLIF(u.telefone,''),p.telefone)" : "p.telefone";
    const therapistPhoneExpression = userPhoneColumn ? "u.telefone" : "NULL";
    const recipients = await db.query(
      `SELECT u.email,${patientPhoneExpression} AS phone FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id WHERE p.id=?
       UNION ALL SELECT u.email,${therapistPhoneExpression} AS phone FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id WHERE t.id=?`,
      [patient.id, therapist.id],
    ) as Array<{ email: string; phone: string | null }>;
    await queueAppointmentNotice(auth.clinicId, recipients, "APPOINTMENT_CONFIRMED", String(result.insertId));
    response.status(201).json({ appointment: { id: String(result.insertId), startsAt: start.toISOString(), endsAt: end.toISOString(), status: "CONFIRMED" } });
  } catch (error) {
    next(error);
  }
});

appointmentRouter.post("/appointments/:id/cancel", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const id = z.coerce.number().positive().parse(request.params.id);
    const row = await db.first(`${select} WHERE a.id=? AND p.clinica_id=?`, [id, Number(auth.clinicId)]) as Record<string, any> | undefined;
    if (!row) throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "Agendamento não encontrado.");
    if (row.status === 4) throw new HttpError(409, "ALREADY_CANCELLED", "Este agendamento já foi cancelado.");
    if (auth.role === "PATIENT") {
      const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
      if (patient?.id !== row.paciente_id) throw new HttpError(403, "FORBIDDEN", "Você só pode cancelar seus próprios agendamentos.");
      if (!canPatientCancelAppointment(new Date(row.startsAt), new Date())) {
        throw new HttpError(409, "CANCELLATION_WINDOW_CLOSED", "O cancelamento pelo paciente deve ocorrer com pelo menos quatro horas de antecedência.");
      }
    }
    await db.execute("UPDATE AGENDA SET status=4 WHERE id=?", [id]);
    const therapistPhoneExpression = await hasUserPhoneColumn() ? "u.telefone" : "NULL";
    const therapist = await db.first(
      `SELECT u.email,${therapistPhoneExpression} AS phone FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id WHERE t.id=?`,
      [row.terapeuta_id],
    ) as { email: string; phone: null };
    await queueCancellationNotice(auth.clinicId, therapist, String(id));
    response.json({ status: "CANCELLED", notifications: "NOT_CONFIGURED" });
  } catch (error) {
    next(error);
  }
});

appointmentRouter.post("/appointments/:id/reschedule", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const id = z.coerce.number().positive().parse(request.params.id);
    const startValue = z.string().datetime({ offset: true }).parse(z.object({ startsAt: z.string() }).parse(request.body).startsAt);
    const old = await db.first(`${select} WHERE a.id=? AND p.clinica_id=?`, [id, Number(auth.clinicId)]) as Record<string, any> | undefined;
    if (!old) throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "Agendamento não encontrado.");
    if (auth.role === "PATIENT") {
      const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
      if (Number(patient?.id) !== old.paciente_id) throw new HttpError(403, "FORBIDDEN", "Você só pode remarcar seus próprios agendamentos.");
    }
    if (auth.role === "THERAPIST") {
      const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
      if (Number(therapist?.id) !== old.terapeuta_id) throw new HttpError(403, "FORBIDDEN", "Você só pode remarcar seus próprios atendimentos.");
    }
    const duration = await db.first("SELECT duracao_min FROM TERAPIA WHERE id=?", [old.terapia_id]) as { duracao_min: number };
    const start = new Date(startValue);
    const end = new Date(start.getTime() + duration.duracao_min * 60000);
    await ensureAvailability(old.terapeuta_id, start, end, Number(auth.clinicId), duration.duracao_min, auth.clinicTimezone);
    await ensureNoConflict(Number(auth.clinicId), old.paciente_id, old.terapeuta_id, start, end, id);
    await db.execute("UPDATE AGENDA SET dt_inicio=?,dt_fim=?,status=5 WHERE id=?", [start, end, id]);
    const userPhoneColumn = await hasUserPhoneColumn();
    const patientPhoneExpression = userPhoneColumn ? "COALESCE(NULLIF(u.telefone,''),p.telefone)" : "p.telefone";
    const therapistPhoneExpression = userPhoneColumn ? "u.telefone" : "NULL";
    const recipients = await db.query(
      `SELECT u.email,${patientPhoneExpression} AS phone FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id WHERE p.id=?
       UNION ALL SELECT u.email,${therapistPhoneExpression} AS phone FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id WHERE t.id=?`,
      [old.paciente_id, old.terapeuta_id],
    ) as Array<{ email: string; phone: string | null }>;
    await queueAppointmentNotice(auth.clinicId, recipients, "APPOINTMENT_RESCHEDULED", String(id));
    response.json({ notifications: "NOT_CONFIGURED" });
  } catch (error) {
    next(error);
  }
});

appointmentRouter.patch("/appointments/:id/status", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const id = z.coerce.number().positive().parse(request.params.id);
    const input = z.object({ status: z.enum(["IN_PROGRESS"]) }).parse(request.body);
    const row = await db.first(`${select} WHERE a.id=? AND p.clinica_id=?`, [id, Number(auth.clinicId)]) as Record<string, any> | undefined;
    if (!row) throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "Agendamento não encontrado.");
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (therapist?.id !== row.terapeuta_id) throw new HttpError(403, "FORBIDDEN", "Você só pode iniciar seus próprios atendimentos.");
    const startedAt = new Date().toISOString();
    await db.execute("UPDATE AGENDA SET status=7 WHERE id=?", [id]);
    const attendance = await db.first(
      "SELECT id FROM ATENDIMENTO WHERE paciente_id=? AND terapeuta_id=? AND terapia_id=? AND dt_atend=?",
      [row.paciente_id, row.terapeuta_id, row.terapia_id, row.startsAt],
    ) as { id: number } | undefined;
    const attendanceId = attendance
      ? attendance.id
      : (await db.execute(
        "INSERT INTO ATENDIMENTO(paciente_id,terapeuta_id,terapia_id,dt_atend,status,dt_inicio_real) VALUES(?,?,?,?,7,?)",
        [row.paciente_id, row.terapeuta_id, row.terapia_id, row.startsAt, startedAt],
      )).insertId;
    if (attendance) {
      await db.execute("UPDATE ATENDIMENTO SET status=7,dt_inicio_real=COALESCE(dt_inicio_real,?) WHERE id=?", [startedAt, attendanceId]);
    }
    if (!await db.first("SELECT id FROM PRONTUARIO WHERE atendimento_id=?", [attendanceId])) {
      await db.execute("INSERT INTO PRONTUARIO(paciente_id,atendimento_id,status) VALUES(?,?,1)", [row.paciente_id, attendanceId]);
    }
    response.json({ status: input.status });
  } catch (error) {
    next(error);
  }
});
