import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.js";
import { getAuth, requireAuth, requireRole } from "../middleware/auth.js";
import { createClinicAccount } from "../services/accounts.js";
import { readUserPhoto, saveUserPhoto } from "../services/user-photos.js";
import { HttpError } from "../utils/http-error.js";

export const clinicRouter = Router();
const statusLabel = (id: number) => ({ 1: "ACTIVE", 2: "INACTIVE", 3: "CONFIRMED", 4: "CANCELLED", 5: "RESCHEDULED", 6: "WAITING", 7: "IN_PROGRESS", 8: "PAID" } as Record<number, string>)[id] ?? "WAITING";
async function hasTherapistSpecialtyStatusColumn(): Promise<boolean> {
  const column = await db.first(
    "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='TERAPEUTA_ESPECIALIDADE' AND COLUMN_NAME='status'",
  ) as { count: number };
  return Number(column.count) > 0;
}

clinicRouter.get("/dashboard", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const specialtyStatusAvailable = await hasTherapistSpecialtyStatusColumn();
  const activeSpecialtyFilter = specialtyStatusAvailable ? "AND link.status=1" : "";
  const patient = auth.role === "PATIENT"
    ? await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?", [Number(auth.userId), Number(auth.clinicId)]) as { id: number } | undefined
    : undefined;
  const therapist = auth.role === "THERAPIST"
    ? await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined
    : undefined;
  const appointments = await db.query(
    `SELECT a.id,a.dt_inicio AS startsAt,a.dt_fim AS endsAt,a.status,t.id AS therapyId,t.nome AS therapyName,
      pu.nome AS patientName,tu.nome AS therapistName FROM AGENDA a JOIN TERAPIA t ON t.id=a.terapia_id
      JOIN PACIENTE p ON p.id=a.paciente_id JOIN USUARIO pu ON pu.id=p.usuario_id
      JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id
      WHERE p.clinica_id=? AND DATE(a.dt_inicio)=DATE(?)
      AND (? IS NULL OR a.paciente_id=?) AND (? IS NULL OR a.terapeuta_id=?) ORDER BY a.dt_inicio LIMIT 200`,
    [Number(auth.clinicId), String(request.query.date ?? new Date().toISOString()).slice(0, 10),
      patient?.id ?? null, patient?.id ?? null, therapist?.id ?? null, therapist?.id ?? null],
  ) as Array<Record<string, unknown> & { status: number }>;
  const patientCountRow = await db.first(
    `SELECT COUNT(*) AS count FROM PACIENTE p JOIN USUARIO_CLINICA uc
     ON uc.usuario_id=p.usuario_id AND uc.clinica_id=p.clinica_id AND uc.perfil_id=4 AND uc.status=1
     WHERE p.clinica_id=?`,
    [Number(auth.clinicId)],
  ) as { count: number };
  const lastEncounter = await db.first(
    `SELECT a.id,a.dt_atend AS attendedAt,a.terapia_id AS therapyId,t.nome AS therapyName,
      (SELECT ag.id FROM AGENDA ag WHERE ag.paciente_id=a.paciente_id AND ag.terapeuta_id=a.terapeuta_id
       AND ag.terapia_id=a.terapia_id AND ag.dt_inicio=a.dt_atend ORDER BY ag.id DESC LIMIT 1) AS appointmentId
     FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id JOIN TERAPIA t ON t.id=a.terapia_id
     JOIN USUARIO_CLINICA uc ON uc.usuario_id=p.usuario_id AND uc.clinica_id=p.clinica_id
       AND uc.perfil_id=4 AND uc.status=1
     WHERE p.clinica_id=? AND (? IS NULL OR p.id=?) AND (? IS NULL OR a.terapeuta_id=?)
     ORDER BY a.dt_atend DESC LIMIT 1`,
    [Number(auth.clinicId), patient?.id ?? null, patient?.id ?? null, therapist?.id ?? null, therapist?.id ?? null],
  ) as { id: number; attendedAt: string; therapyId: number; therapyName: string; appointmentId: number | null } | undefined;
  const patientAttendances = auth.role === "PATIENT" && patient
    ? await db.query(
     `SELECT a.id AS encounterId,a.dt_atend AS attendedAt,a.terapia_id AS therapyId,t.nome AS therapyName,
       (SELECT ag.id FROM AGENDA ag WHERE ag.paciente_id=a.paciente_id AND ag.terapeuta_id=a.terapeuta_id
         AND ag.terapia_id=a.terapia_id AND ag.dt_inicio=a.dt_atend ORDER BY ag.id DESC LIMIT 1) AS appointmentId
      FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id JOIN TERAPIA t ON t.id=a.terapia_id
      WHERE p.clinica_id=? AND p.id=? ORDER BY a.dt_atend DESC,a.id DESC LIMIT 200`,
     [Number(auth.clinicId), patient.id],
    ) as Array<{ encounterId: number; attendedAt: string; therapyId: number; therapyName: string; appointmentId: number | null }>
    : [];
  const patientAttendanceCount = auth.role === "PATIENT" && patient
    ? await db.first(
      `SELECT COUNT(*) AS count FROM ATENDIMENTO a WHERE a.paciente_id=?`,
      [patient.id],
    ) as { count: number }
    : { count: 0 };
  const patientTherapies = auth.role === "PATIENT" && patient
    ? await db.query(
      `SELECT t.id AS therapyId,t.nome AS therapyName,MAX(a.dt_atend) AS lastAttendedAt
       FROM ATENDIMENTO a JOIN TERAPIA t ON t.id=a.terapia_id
       WHERE a.paciente_id=? GROUP BY t.id,t.nome ORDER BY lastAttendedAt DESC,t.nome`,
      [patient.id],
    ) as Array<{ therapyId: number; therapyName: string; lastAttendedAt: string }>
    : [];
  const nextPatientAppointment = auth.role === "PATIENT" && patient
    ? await db.first(
      `SELECT a.id,a.dt_inicio AS startsAt,t.nome AS therapyName
       FROM AGENDA a JOIN TERAPIA t ON t.id=a.terapia_id
       WHERE a.paciente_id=? AND a.dt_inicio>? AND a.status IN (1,3,6)
       ORDER BY a.dt_inicio LIMIT 1`,
      [patient.id, new Date()],
    ) as { id: number; startsAt: string; therapyName: string } | undefined
    : undefined;
  let adminOverview: Record<string, unknown> | null = null;
  if (auth.role === "CLINIC_ADMIN") {
    const userPhoneColumn = await db.first(
      "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='USUARIO' AND COLUMN_NAME='telefone'",
    ) as { count: number };
    const therapistPhoneExpression = Number(userPhoneColumn.count) > 0 ? "u.telefone" : "NULL";
    const patientPhoneExpression = Number(userPhoneColumn.count) > 0 ? "u.telefone" : "p.telefone";
    const localParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: auth.clinicTimezone, year: "numeric", month: "2-digit",
    }).formatToParts(new Date());
    const year = Number(localParts.find((part) => part.type === "year")?.value);
    const month = Number(localParts.find((part) => part.type === "month")?.value);
    const monthStartDate = new Date(Date.UTC(year, month - 3, 1));
    const nextMonthDate = new Date(Date.UTC(year, month, 1));
    const monthStart = `${monthStartDate.getUTCFullYear()}-${String(monthStartDate.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const nextMonthStart = `${nextMonthDate.getUTCFullYear()}-${String(nextMonthDate.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const monthBuckets = Array.from({ length: 3 }, (_, index) => {
      const date = new Date(Date.UTC(year, month - 3 + index, 1));
      const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
      const label = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" }).format(date);
      return { month: key, label: label.charAt(0).toLocaleUpperCase("pt-BR") + label.slice(1), appointments: 0 };
    });
    const [activeTherapistCount, distinctTherapyCount, diagnosisCount, monthlyAttendanceRows, adminTherapists, adminPatients] = await Promise.all([
      db.first(`SELECT COUNT(DISTINCT t.id) AS count FROM TERAPEUTA t
        JOIN USUARIO_CLINICA uc ON uc.usuario_id=t.usuario_id AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
        [Number(auth.clinicId)]) as Promise<{ count: number }>,
      db.first(`SELECT COUNT(DISTINCT therapy.id) AS count FROM TERAPEUTA_ESPECIALIDADE link
        JOIN ESPECIALIDADE specialty ON specialty.id=link.especialidade_id AND specialty.status=1
        JOIN TERAPIA therapy ON therapy.especialidade_id=specialty.id AND therapy.status=1
        JOIN USUARIO_CLINICA uc ON uc.clinica_id=link.clinica_id AND uc.perfil_id=3 AND uc.status=1
        JOIN TERAPEUTA therapist ON therapist.id=link.terapeuta_id AND therapist.usuario_id=uc.usuario_id
        WHERE link.clinica_id=? ${activeSpecialtyFilter}`, [Number(auth.clinicId)]) as Promise<{ count: number }>,
      db.first(`SELECT COUNT(*) AS count FROM DIAGNOSTICO d JOIN PACIENTE p ON p.id=d.paciente_id WHERE p.clinica_id=?`,
        [Number(auth.clinicId)]) as Promise<{ count: number }>,
      db.query(`SELECT DATE_FORMAT(a.dt_atend,'%Y-%m') AS month,COUNT(*) AS appointments
        FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id
        WHERE p.clinica_id=? AND DATE(a.dt_atend)>=DATE(?) AND DATE(a.dt_atend)<DATE(?)
        GROUP BY DATE_FORMAT(a.dt_atend,'%Y-%m')`, [Number(auth.clinicId), monthStart, nextMonthStart]) as Promise<Array<{ month: string; appointments: number }>>,
      db.query(`SELECT CAST(t.id AS CHAR) AS id,u.nome AS fullName,u.email,${therapistPhoneExpression} AS phone,u.foto_caminho AS photoPath
        FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id
        JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1
        ORDER BY u.nome`, [Number(auth.clinicId)]) as Promise<Array<{ id: string; fullName: string; email: string; phone: string | null; photoPath: string | null }>>,
      db.query(`SELECT CAST(p.id AS CHAR) AS id,u.nome AS fullName,u.email,${patientPhoneExpression} AS phone,u.foto_caminho AS photoPath
        FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id
        JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id AND uc.clinica_id=p.clinica_id AND uc.perfil_id=4 AND uc.status=1
        WHERE p.clinica_id=? ORDER BY u.nome`, [Number(auth.clinicId)]) as Promise<Array<{ id: string; fullName: string; email: string; phone: string | null; photoPath: string | null }>>,
    ]);
    const attendanceCounts = new Map(monthlyAttendanceRows.map((row) => [row.month, Number(row.appointments)]));
    adminOverview = {
      activeTherapists: Number(activeTherapistCount.count),
      distinctTherapies: Number(distinctTherapyCount.count),
      diagnosisCount: Number(diagnosisCount.count),
      monthlyAttendances: monthBuckets.map((bucket) => ({ ...bucket, appointments: attendanceCounts.get(bucket.month) ?? 0 })),
      therapists: adminTherapists.map(({ photoPath, ...item }) => ({ ...item, photoUrl: photoPath ? `/api/v1/therapists/${item.id}/photo` : null })),
      patients: adminPatients.map(({ photoPath, ...item }) => ({ ...item, photoUrl: photoPath ? `/api/v1/patients/${item.id}/photo` : null })),
    };
  }
  let therapistStats: Record<string, unknown> | null = null;
  if (auth.role === "THERAPIST" && therapist) {
    const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: auth.clinicTimezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const [year, month] = localDate.split("-").map(Number);
    const recentThreeMonthsStartDate = new Date(Date.UTC(year, month - 3, 1));
    const recentThreeMonthsStart = `${recentThreeMonthsStartDate.getUTCFullYear()}-${String(recentThreeMonthsStartDate.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const nextMonthDate = new Date(Date.UTC(year, month, 1));
    const nextMonth = `${nextMonthDate.getUTCFullYear()}-${String(nextMonthDate.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const recentThreeMonthsEndDate = new Date(Date.UTC(year, month - 1, 1));
    const recentThreeMonthsStartMonth = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" }).format(recentThreeMonthsStartDate);
    const recentThreeMonthsEndMonth = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" }).format(recentThreeMonthsEndDate);
    const period = recentThreeMonthsStartDate.getUTCFullYear() === recentThreeMonthsEndDate.getUTCFullYear()
      ? `${recentThreeMonthsStartMonth} – ${recentThreeMonthsEndMonth} de ${recentThreeMonthsEndDate.getUTCFullYear()}`
      : `${recentThreeMonthsStartMonth} de ${recentThreeMonthsStartDate.getUTCFullYear()} – ${recentThreeMonthsEndMonth} de ${recentThreeMonthsEndDate.getUTCFullYear()}`;
    const yearStart = `${year}-01-01`;
    const nextYear = `${year + 1}-01-01`;
    const recentThreeMonths = await db.first(
      `SELECT SUM(CASE WHEN a.status=3 THEN 1 ELSE 0 END) AS scheduled,
        SUM(CASE WHEN a.status=5 THEN 1 ELSE 0 END) AS rescheduled,
        SUM(CASE WHEN a.status=7 OR EXISTS(SELECT 1 FROM ATENDIMENTO x WHERE x.paciente_id=a.paciente_id
          AND x.terapeuta_id=a.terapeuta_id AND x.terapia_id=a.terapia_id AND x.dt_atend=a.dt_inicio AND x.status=7)
          THEN 1 ELSE 0 END) AS inProgress,
        SUM(CASE WHEN a.status=4 THEN 1 ELSE 0 END) AS cancelled,
        SUM(CASE WHEN a.status=8 OR EXISTS(SELECT 1 FROM ATENDIMENTO x WHERE x.paciente_id=a.paciente_id
          AND x.terapeuta_id=a.terapeuta_id AND x.terapia_id=a.terapia_id AND x.dt_atend=a.dt_inicio AND x.status=8)
          THEN 1 ELSE 0 END) AS finished
       FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id WHERE p.clinica_id=? AND a.terapeuta_id=?
         AND DATE(a.dt_inicio)>=DATE(?) AND DATE(a.dt_inicio)<DATE(?)`,
       [Number(auth.clinicId), therapist.id, recentThreeMonthsStart, nextMonth],
    ) as { scheduled: number | null; rescheduled: number | null; inProgress: number | null; cancelled: number | null; finished: number | null };
    const attendanceCountRow = await db.first(
      `SELECT COUNT(*) AS count FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id
       WHERE p.clinica_id=? AND a.terapeuta_id=? AND DATE(a.dt_atend)>=DATE(?) AND DATE(a.dt_atend)<DATE(?)`,
      [Number(auth.clinicId), therapist.id, yearStart, nextYear],
    ) as { count: number };
    const topTherapies = await db.query(
      `SELECT t.id AS therapyId,t.nome AS therapyName,COUNT(*) AS appointments FROM AGENDA a
       JOIN PACIENTE p ON p.id=a.paciente_id JOIN TERAPIA t ON t.id=a.terapia_id
       WHERE p.clinica_id=? AND a.terapeuta_id=? AND DATE(a.dt_inicio)>=DATE(?) AND DATE(a.dt_inicio)<DATE(?)
         AND a.status NOT IN (4,5) GROUP BY t.id,t.nome ORDER BY appointments DESC,t.nome LIMIT 5`,
      [Number(auth.clinicId), therapist.id, yearStart, nextYear],
    ) as Array<{ therapyId: number; therapyName: string; appointments: number }>;
    therapistStats = {
      period,
      scheduled: recentThreeMonths.scheduled ?? 0,
      rescheduled: recentThreeMonths.rescheduled ?? 0,
      inProgress: recentThreeMonths.inProgress ?? 0,
      cancelled: recentThreeMonths.cancelled ?? 0,
      finished: recentThreeMonths.finished ?? 0,
      monthlyAverage: Number((attendanceCountRow.count / month).toFixed(1)),
      averageMonths: month,
      topTherapies: topTherapies.map((item) => ({ ...item, therapyId: String(item.therapyId) })),
    };
  }
  const recentPatients = auth.role === "THERAPIST" && therapist
    ? await db.query(
      `SELECT p.id AS id,u.nome AS fullName,a.id AS encounterId,a.dt_atend AS attendedAt,
        a.terapia_id AS therapyId,t.nome AS therapyName FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id
       JOIN USUARIO u ON u.id=p.usuario_id JOIN TERAPIA t ON t.id=a.terapia_id
       JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id AND uc.clinica_id=p.clinica_id
         AND uc.perfil_id=4 AND uc.status=1
       WHERE p.clinica_id=? AND a.terapeuta_id=?
         AND a.id=(SELECT a2.id FROM ATENDIMENTO a2 WHERE a2.paciente_id=p.id ORDER BY a2.dt_atend DESC LIMIT 1)
       ORDER BY a.dt_atend DESC LIMIT 6`,
      [Number(auth.clinicId), therapist.id],
    )
    : [];
  const todayCount = appointments.filter((row) => row.status === 3).length;
  response.json({
    counts: { patients: auth.role === "PATIENT" ? 1 : patientCountRow.count, appointmentsToday: todayCount },
    therapistStats,
    appointmentsForDate: appointments.map((row) => ({ ...row, status: statusLabel(row.status) })),
    selectedDate: String(request.query.date ?? new Date().toISOString()).slice(0, 10),
    lastEncounter: lastEncounter
      ? { ...lastEncounter, id: String(lastEncounter.id), appointmentId: lastEncounter.appointmentId === null ? null : String(lastEncounter.appointmentId), therapyId: String(lastEncounter.therapyId) }
      : null,
    patientAttendances: patientAttendances.map((item) => ({
      ...item,
      encounterId: String(item.encounterId),
      appointmentId: item.appointmentId === null ? null : String(item.appointmentId),
      therapyId: String(item.therapyId),
    })),
    patientAttendanceCount: Number(patientAttendanceCount.count),
    patientTherapies: patientTherapies.map((item) => ({ ...item, therapyId: String(item.therapyId) })),
    nextPatientAppointment: nextPatientAppointment
      ? { ...nextPatientAppointment, id: String(nextPatientAppointment.id) }
      : null,
    adminOverview,
    recentPatients: recentPatients.map((row: any) => ({ ...row, id: String(row.id), encounterId: String(row.encounterId), therapyId: String(row.therapyId) })),
  });
});

clinicRouter.get("/dashboard/therapies/:therapyId/protocols", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const therapyId = z.coerce.number().positive().parse(request.params.therapyId);
  const protocols = await db.query(
    `SELECT p.id,p.nome AS name,p.Sintomas AS description,p.objetivo AS objective FROM PROTOCOLO p
     JOIN TERAPEUTA tr ON tr.id=p.terapeuta_id
     JOIN USUARIO_CLINICA uc ON uc.usuario_id=tr.usuario_id AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1
     WHERE p.id IN (SELECT protocolo_id FROM PROTOCOLO_ETAPA WHERE terapia_id=?) ORDER BY p.nome`,
    [Number(auth.clinicId), therapyId],
  );
  const therapy = await db.first("SELECT id,nome AS name FROM TERAPIA WHERE id=?", [therapyId]);
  response.json({ therapy, protocols });
});

clinicRouter.get("/dashboard/encounters/:encounterId/protocols", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const encounterId = z.coerce.number().positive().parse(request.params.encounterId);
  const attendance = await db.first(
    `SELECT a.terapia_id AS therapyId,a.terapeuta_id AS therapistId,a.paciente_id AS patientId
     FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id WHERE a.id=? AND p.clinica_id=?`,
    [encounterId, Number(auth.clinicId)],
  ) as { therapyId: number; therapistId: number; patientId: number } | undefined;
  if (!attendance) {
    response.json({ protocols: [] });
    return;
  }
  if (auth.role === "PATIENT") {
    const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?", [Number(auth.userId), Number(auth.clinicId)]) as { id: number } | undefined;
    if (attendance.patientId !== patient?.id) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "Acesso negado." } });
      return;
    }
  }
  if (auth.role === "THERAPIST") {
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (attendance.therapistId !== therapist?.id) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "Acesso negado." } });
      return;
    }
  }
  const protocols = await db.query(
    `SELECT p.id,p.nome AS name FROM PROTOCOLO p JOIN TERAPEUTA tr ON tr.id=p.terapeuta_id
     JOIN USUARIO_CLINICA uc ON uc.usuario_id=tr.usuario_id AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1
     WHERE p.terapeuta_id=? AND p.id IN (SELECT protocolo_id FROM PROTOCOLO_ETAPA WHERE terapia_id=?) ORDER BY p.nome`,
    [Number(auth.clinicId), attendance.therapistId, attendance.therapyId],
  );
  response.json({ protocols });
});

clinicRouter.get("/catalog", requireAuth, async (_request, response) => {
  const specialties = await db.query("SELECT CAST(id AS CHAR) AS id,nome AS name,descricao AS description FROM ESPECIALIDADE WHERE status=1 ORDER BY nome");
  const therapies = await db.query(
    `SELECT CAST(t.id AS CHAR) AS id,t.nome AS name,t.descricao AS description,t.duracao_min AS durationMinutes,
       CAST(t.especialidade_id AS CHAR) AS specialtyId,s.nome AS specialtyName
     FROM TERAPIA t JOIN ESPECIALIDADE s ON s.id=t.especialidade_id WHERE t.status=1 ORDER BY t.nome`,
  );
  response.json({ specialties, therapies });
});

clinicRouter.get("/therapist-profile", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const therapist = await db.first(
      `SELECT t.id,u.nome AS fullName,u.email,u.telefone AS phone,t.cpf,t.registro_prof AS professionalRegistration,t.formacao AS formation,
        u.foto_caminho AS photoPath
       FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id WHERE t.usuario_id=?`,
      [Number(auth.userId)],
    ) as Record<string, any> | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Cadastro de terapeuta não encontrado.");
    const specialtyStatusAvailable = await hasTherapistSpecialtyStatusColumn();
    const specialtyStatusExpression = specialtyStatusAvailable ? "te.status" : "1";
    const specialties = await db.query(
      `SELECT CAST(e.id AS CHAR) AS id,e.nome AS name,CASE WHEN ${specialtyStatusExpression}=1 THEN 1 ELSE 0 END AS active
       FROM TERAPEUTA_ESPECIALIDADE te JOIN ESPECIALIDADE e ON e.id=te.especialidade_id
       WHERE te.terapeuta_id=? AND te.clinica_id=? ORDER BY e.nome`,
      [therapist.id, Number(auth.clinicId)],
    );
    const { photoPath, ...profile } = therapist;
    response.json({
      therapist: {
        ...profile,
        id: String(therapist.id),
        photoUrl: photoPath ? `/api/v1/therapists/${therapist.id}/photo` : null,
      },
      specialties,
    });
  } catch (error) {
    next(error);
  }
});

clinicRouter.patch("/therapist-profile/specialties/:specialtyId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    if (!await hasTherapistSpecialtyStatusColumn()) {
      throw new HttpError(503, "SPECIALTY_STATUS_MIGRATION_REQUIRED", "A migração de status das especialidades ainda não foi aplicada ao banco.");
    }
    const specialtyId = z.coerce.number().int().positive().parse(request.params.specialtyId);
    const { active } = z.object({ active: z.boolean() }).parse(request.body);
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Cadastro de terapeuta não encontrado.");
    const link = await db.first(
      "SELECT 1 FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND especialidade_id=? AND clinica_id=?",
      [therapist.id, specialtyId, Number(auth.clinicId)],
    );
    if (!link) throw new HttpError(404, "SPECIALTY_NOT_ASSIGNED", "Especialidade não vinculada a este terapeuta.");
    await db.execute(
      "UPDATE TERAPEUTA_ESPECIALIDADE SET status=? WHERE terapeuta_id=? AND especialidade_id=? AND clinica_id=?",
      [active ? 1 : 2, therapist.id, specialtyId, Number(auth.clinicId)],
    );
    response.json({ id: String(specialtyId), active });
  } catch (error) {
    next(error);
  }
});

clinicRouter.put("/therapist-profile", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const input = z.object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().email().max(254),
      phone: z.string().max(30).optional(),
      cpf: z.string().max(14).optional(),
      professionalRegistration: z.string().max(100).optional(),
      formation: z.string().max(500).optional(),
      specialtyIds: z.array(z.coerce.number().positive()).default([]),
    }).parse(request.body);
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Cadastro de terapeuta não encontrado.");
    await db.transaction(async (transaction) => {
      await transaction.execute("UPDATE USUARIO SET nome=?,email=?,telefone=?,dt_atualizacao=? WHERE id=?",
        [input.fullName, input.email.trim().toLowerCase(), input.phone || null, new Date(), Number(auth.userId)]);
      await transaction.execute("UPDATE TERAPEUTA SET cpf=?,registro_prof=?,formacao=? WHERE id=?",
        [input.cpf?.replace(/\D/g, "") || null, input.professionalRegistration || null, input.formation || null, therapist.id]);
      const specialtyIds = [...new Set(input.specialtyIds)];
      for (const id of specialtyIds) {
        if (!await transaction.first(
          `SELECT 1 FROM ESPECIALIDADE e WHERE e.id=? AND (e.status=1 OR EXISTS (
            SELECT 1 FROM TERAPEUTA_ESPECIALIDADE te
            WHERE te.terapeuta_id=? AND te.especialidade_id=e.id AND te.clinica_id=?
          ))`,
          [id, therapist.id, Number(auth.clinicId)],
        )) {
          throw new HttpError(400, "SPECIALTY_NOT_FOUND", "Uma especialidade selecionada não está disponível.");
        }
      }
      if (specialtyIds.length > 0) {
        const placeholders = specialtyIds.map(() => "?").join(",");
        await transaction.execute(
          `DELETE FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND clinica_id=? AND especialidade_id NOT IN (${placeholders})`,
          [therapist.id, Number(auth.clinicId), ...specialtyIds],
        );
      } else {
        await transaction.execute("DELETE FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND clinica_id=?",
          [therapist.id, Number(auth.clinicId)]);
      }
      for (const id of specialtyIds) {
        await transaction.execute("INSERT IGNORE INTO TERAPEUTA_ESPECIALIDADE(terapeuta_id,especialidade_id,clinica_id) VALUES(?,?,?)",
          [therapist.id, id, Number(auth.clinicId)]);
      }
    });
    response.json({ updated: true });
  } catch (error) {
    next(error);
  }
});

clinicRouter.put("/therapist-profile/photo", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({ dataUrl: z.string().max(7_000_000) }).parse(request.body);
    const auth = getAuth(request);
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Cadastro de terapeuta não encontrado.");

    const photoPath = await saveUserPhoto(Number(auth.userId), input.dataUrl);
    await db.execute(
      "UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
      [photoPath, new Date(), Number(auth.userId)],
    );
    response.json({ photoUrl: `/api/v1/therapists/${therapist.id}/photo` });
  } catch (error) {
    next(error);
  }
});

clinicRouter.post("/specialties", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({ name: z.string().trim().min(2).max(100), description: z.string().max(1000).optional() }).parse(request.body);
    const result = await db.execute("INSERT INTO ESPECIALIDADE(nome,descricao,status) VALUES(?,?,1)", [input.name, input.description ?? null]);
    response.status(201).json({ id: String(result.insertId), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.put("/specialties/:specialtyId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.specialtyId);
    const input = z.object({ name: z.string().trim().min(2).max(100), description: z.string().max(1000).optional() }).parse(request.body);
    const result = await db.execute("UPDATE ESPECIALIDADE SET nome=?,descricao=? WHERE id=? AND status=1",
      [input.name, input.description?.trim() || null, id]);
    if (!result.affectedRows) throw new HttpError(404, "SPECIALTY_NOT_FOUND", "Especialidade não encontrada ou inativa.");
    response.json({ id: String(id), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.post("/therapies", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({
      specialtyId: z.coerce.number().positive(),
      name: z.string().trim().min(2).max(100),
      description: z.string().max(1000).optional(),
      durationMinutes: z.number().int().min(1).max(480),
    }).parse(request.body);
    const result = await db.execute("INSERT INTO TERAPIA(especialidade_id,nome,descricao,duracao_min,status) VALUES(?,?,?,?,1)",
      [input.specialtyId, input.name, input.description ?? null, input.durationMinutes]);
    response.status(201).json({ id: String(result.insertId), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.put("/therapies/:therapyId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.therapyId);
    const input = z.object({
      specialtyId: z.coerce.number().positive(),
      name: z.string().trim().min(2).max(100),
      description: z.string().max(1000).optional(),
      durationMinutes: z.number().int().min(1).max(480),
    }).parse(request.body);
    if (!await db.first("SELECT 1 FROM ESPECIALIDADE WHERE id=? AND status=1", [input.specialtyId])) {
      throw new HttpError(400, "SPECIALTY_NOT_FOUND", "Especialidade selecionada não encontrada ou inativa.");
    }
    const result = await db.execute(
      "UPDATE TERAPIA SET especialidade_id=?,nome=?,descricao=?,duracao_min=? WHERE id=? AND status=1",
      [input.specialtyId, input.name, input.description?.trim() || null, input.durationMinutes, id],
    );
    if (!result.affectedRows) throw new HttpError(404, "THERAPY_NOT_FOUND", "Terapia não encontrada ou inativa.");
    response.json({ id: String(id), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.get("/therapists", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const specialtyStatusAvailable = await hasTherapistSpecialtyStatusColumn();
  const specialtyStatusExpression = specialtyStatusAvailable ? "te.status" : "1";
  const activeSpecialtyFilter = specialtyStatusAvailable ? "AND te.status=1" : "";
  const userPhoneColumn = await db.first(
    "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='USUARIO' AND COLUMN_NAME='telefone'",
  ) as { count: number };
  const therapistPhoneExpression = Number(userPhoneColumn.count) > 0 ? "u.telefone" : "NULL";
  const therapists = await db.query(
    `SELECT CAST(tr.id AS CHAR) AS id,u.nome AS fullName,u.email,${therapistPhoneExpression} AS phone,tr.registro_prof AS professionalRegistration,
       u.foto_caminho AS photoPath
     FROM TERAPEUTA tr JOIN USUARIO u ON u.id=tr.usuario_id JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id
     WHERE uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1 ORDER BY u.nome`,
    [Number(auth.clinicId)],
  ) as Array<{ id: string; fullName: string; email: string; phone: string | null; professionalRegistration: string | null; photoPath: string | null }>;
  const therapyLinks = await db.query(
    `SELECT DISTINCT CAST(te.terapeuta_id AS CHAR) AS therapistId,CAST(t.id AS CHAR) AS therapyId
     FROM TERAPEUTA_ESPECIALIDADE te
     JOIN ESPECIALIDADE e ON e.id=te.especialidade_id AND e.status=1
     JOIN TERAPIA t ON t.especialidade_id=e.id AND t.status=1
     WHERE te.clinica_id=? ${activeSpecialtyFilter}`,
    [Number(auth.clinicId)],
  ) as Array<{ therapistId: string; therapyId: string }>;
  const specialtyLinks = await db.query(
    `SELECT CAST(te.terapeuta_id AS CHAR) AS therapistId,CAST(e.id AS CHAR) AS id,e.nome AS name,${specialtyStatusExpression} AS status
     FROM TERAPEUTA_ESPECIALIDADE te JOIN ESPECIALIDADE e ON e.id=te.especialidade_id
     WHERE te.clinica_id=?`,
    [Number(auth.clinicId)],
  ) as Array<{ therapistId: string; id: string; name: string; status: number }>;
  const therapyIdsByTherapist = new Map<string, string[]>();
  const specialtiesByTherapist = new Map<string, Array<{ id: string; name: string; active: boolean }>>();
  for (const link of therapyLinks) {
    const therapyIds = therapyIdsByTherapist.get(link.therapistId) ?? [];
    therapyIds.push(link.therapyId);
    therapyIdsByTherapist.set(link.therapistId, therapyIds);
  }
  for (const link of specialtyLinks) {
    const specialties = specialtiesByTherapist.get(link.therapistId) ?? [];
    specialties.push({ id: link.id, name: link.name, active: Number(link.status) === 1 });
    specialtiesByTherapist.set(link.therapistId, specialties);
  }
  response.json({
    specialtyStatusAvailable,
    therapists: therapists.map((therapist) => ({
      id: therapist.id,
      fullName: therapist.fullName,
      email: therapist.email,
      phone: therapist.phone,
      professionalRegistration: therapist.professionalRegistration,
      photoUrl: therapist.photoPath ? `/api/v1/therapists/${therapist.id}/photo` : null,
      therapyIds: therapyIdsByTherapist.get(therapist.id) ?? [],
      specialties: specialtiesByTherapist.get(therapist.id) ?? [],
    })),
  });
});

clinicRouter.get("/therapists/:id/photo", requireAuth, async (request, response, next) => {
  try {
    const therapistId = z.coerce.number().int().positive().parse(request.params.id);
    const auth = getAuth(request);
    const therapist = await db.first(
      `SELECT u.id AS userId,u.foto_caminho AS photoPath
       FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id
       JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id
       WHERE t.id=? AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
      [therapistId, Number(auth.clinicId)],
    ) as { userId: number; photoPath: string | null } | undefined;
    if (!therapist?.photoPath) throw new HttpError(404, "PHOTO_NOT_FOUND", "Foto do terapeuta não encontrada.");

    const photo = await readUserPhoto(therapist.photoPath, therapist.userId);
    response.setHeader("Content-Type", photo.contentType);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(photo.buffer);
  } catch (error) {
    next(error);
  }
});

clinicRouter.post("/therapists", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response, next) => {
  try {
    const input = z.object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().email(),
      password: z.string().min(1).max(128),
      phone: z.string().max(30).optional(),
      professionalRegistration: z.string().optional(),
      formation: z.string().optional(),
      specialtyIds: z.array(z.coerce.number()).default([]),
    }).parse(request.body);
    const auth = getAuth(request);
    const account = await createClinicAccount({
      clinicId: auth.clinicId,
      email: input.email,
      fullName: input.fullName,
      phone: input.phone,
      password: input.password,
      role: "THERAPIST",
    }, async (transaction, _link, userId) => {
      const therapist = await transaction.execute("INSERT INTO TERAPEUTA(usuario_id,registro_prof,formacao) VALUES(?,?,?)",
        [Number(userId), input.professionalRegistration ?? null, input.formation ?? null]);
      for (const specialtyId of input.specialtyIds) {
        await transaction.execute("INSERT IGNORE INTO TERAPEUTA_ESPECIALIDADE(terapeuta_id,especialidade_id,clinica_id) VALUES(?,?,?)",
          [therapist.insertId, specialtyId, Number(auth.clinicId)]);
      }
    });
    response.status(201).json({ id: account.userId, fullName: input.fullName, email: input.email });
  } catch (error) {
    next(error);
  }
});

clinicRouter.get("/availability", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const ownTherapist = auth.role === "THERAPIST"
    ? await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined
    : undefined;
  const therapistId = ownTherapist?.id ?? (request.query.therapistId ? Number(request.query.therapistId) : null);
  const availability = await db.query(
    `SELECT d.id,t.id AS therapistId,u.nome AS therapistName,d.dia_semana AS weekday,
      d.hr_ini AS startsAt,d.hr_fim AS endsAt
     FROM TERAPEUTA_DISPONIBILIDADE d JOIN TERAPEUTA t ON t.usuario_id=d.usuario_id
     JOIN USUARIO u ON u.id=t.usuario_id WHERE d.clinica_id=? AND (? IS NULL OR t.id=?)
     ORDER BY d.usuario_id,d.dia_semana,d.hr_ini`,
    [Number(auth.clinicId), therapistId, therapistId],
  );
  response.json({ availability });
});

clinicRouter.post("/availability", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({
      therapistId: z.coerce.number().positive(),
      weekday: z.number().int().min(0).max(6),
      startsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      endsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }).refine((value) => value.startsAt < value.endsAt).parse(request.body);
    const auth = getAuth(request);
    const therapist = await db.first(
      `SELECT t.usuario_id FROM TERAPEUTA t JOIN USUARIO_CLINICA uc ON uc.usuario_id=t.usuario_id
       WHERE t.id=? AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
      [input.therapistId, Number(auth.clinicId)],
    ) as { usuario_id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado.");
    if (auth.role === "THERAPIST" && Number(auth.userId) !== therapist.usuario_id) throw new HttpError(403, "FORBIDDEN", "Você só pode alterar sua disponibilidade.");
    const result = await db.execute(
      "INSERT INTO TERAPEUTA_DISPONIBILIDADE(usuario_id,clinica_id,dia_semana,hr_ini,hr_fim) VALUES(?,?,?,?,?)",
      [therapist.usuario_id, Number(auth.clinicId), input.weekday, input.startsAt, input.endsAt],
    );
    response.status(201).json({ id: String(result.insertId), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.put("/availability/:availabilityId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.availabilityId);
    const input = z.object({
      therapistId: z.coerce.number().positive(),
      weekday: z.number().int().min(0).max(6),
      startsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      endsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }).refine((value) => value.startsAt < value.endsAt).parse(request.body);
    const auth = getAuth(request);
    const therapist = await db.first(
      `SELECT t.usuario_id FROM TERAPEUTA t JOIN USUARIO_CLINICA uc ON uc.usuario_id=t.usuario_id
       WHERE t.id=? AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1`,
      [input.therapistId, Number(auth.clinicId)],
    ) as { usuario_id: number } | undefined;
    if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado.");
    if (auth.role === "THERAPIST" && Number(auth.userId) !== therapist.usuario_id) throw new HttpError(403, "FORBIDDEN", "Você só pode alterar sua disponibilidade.");
    const result = await db.execute(
      "UPDATE TERAPEUTA_DISPONIBILIDADE SET dia_semana=?,hr_ini=?,hr_fim=? WHERE id=? AND clinica_id=? AND usuario_id=?",
      [input.weekday, input.startsAt, input.endsAt, id, Number(auth.clinicId), therapist.usuario_id],
    );
    if (!result.affectedRows) throw new HttpError(404, "AVAILABILITY_NOT_FOUND", "Horário de disponibilidade não encontrado.");
    response.json({ id: String(id), ...input });
  } catch (error) {
    next(error);
  }
});

clinicRouter.delete("/availability/:availabilityId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const id = z.coerce.number().int().positive().parse(request.params.availabilityId);
    const auth = getAuth(request);
    const therapist = auth.role === "THERAPIST"
      ? await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined
      : undefined;
    const result = therapist
      ? await db.execute("DELETE FROM TERAPEUTA_DISPONIBILIDADE WHERE id=? AND clinica_id=? AND usuario_id=?",
        [id, Number(auth.clinicId), Number(auth.userId)])
      : await db.execute("DELETE FROM TERAPEUTA_DISPONIBILIDADE WHERE id=? AND clinica_id=?",
        [id, Number(auth.clinicId)]);
    if (!result.affectedRows) throw new HttpError(404, "AVAILABILITY_NOT_FOUND", "Horário de disponibilidade não encontrado.");
    response.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});
