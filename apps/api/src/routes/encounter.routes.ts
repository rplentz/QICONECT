import { Router } from "express";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { db } from "../db/database.js";
import { getAuth, requireAuth, requireRole } from "../middleware/auth.js";
import { HttpError } from "../utils/http-error.js";

export const encounterRouter = Router();
const uploadRoot = fileURLToPath(new URL("../../../../data/uploads/", import.meta.url));
const statusName = (id: number) => ({ 1: "ACTIVE", 2: "INACTIVE", 3: "CONFIRMED", 4: "CANCELLED", 5: "RESCHEDULED", 6: "WAITING", 7: "IN_PROGRESS", 8: "PAID", 9: "FINALIZED" } as Record<number, string>)[id] ?? "WAITING";
type Row = Record<string, any>;

async function appointment(id: number, clinicId: number): Promise<Row> {
  const row = await db.first(
    `SELECT a.id,a.paciente_id AS patientId,a.terapeuta_id AS therapistId,a.terapia_id AS therapyId,
      a.dt_inicio AS startsAt,a.dt_fim AS endsAt,a.status,t.nome AS therapyName,pu.nome AS patientName,tu.nome AS therapistName
     FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id JOIN USUARIO pu ON pu.id=p.usuario_id
     JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id
     JOIN TERAPIA t ON t.id=a.terapia_id WHERE a.id=? AND p.clinica_id=?`,
    [id, clinicId],
  ) as Row | undefined;
  if (!row) throw new HttpError(404, "ENCOUNTER_NOT_FOUND", "Atendimento não encontrado nesta clínica.");
  return row;
}

async function guard(row: Row, auth: ReturnType<typeof getAuth>): Promise<void> {
  if (auth.role === "PATIENT") {
    const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (Number(patient?.id) !== Number(row.patientId)) throw new HttpError(403, "FORBIDDEN", "Você só pode consultar seu próprio atendimento.");
  }
  if (auth.role === "THERAPIST") {
    const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined;
    if (Number(therapist?.id) !== Number(row.therapistId)) throw new HttpError(403, "FORBIDDEN", "Você só pode consultar seus atendimentos.");
  }
}

async function getAttendance(row: Row): Promise<Row | undefined> {
  return await db.first(
    "SELECT * FROM ATENDIMENTO WHERE paciente_id=? AND terapeuta_id=? AND terapia_id=? AND dt_atend=? ORDER BY id DESC LIMIT 1",
    [row.patientId, row.therapistId, row.therapyId, row.startsAt],
  ) as Row | undefined;
}

encounterRouter.use("/encounters/:appointmentId", requireAuth, async (request, response, next) => {
  if (request.method === "GET" || request.method === "HEAD" || request.path.endsWith("/start") || request.path.endsWith("/finalize")) {
    next();
    return;
  }
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance || Number(attendance.status) !== 7) throw new HttpError(409, "ATTENDANCE_FINALIZED", "Este atendimento não aceita novos registros.");
    next();
  } catch (error) {
    next(error);
  }
});

async function protocolOptions(therapyId: number, clinicId: number): Promise<Row[]> {
  const rows = await db.query(
    `SELECT p.id,p.nome AS name,p.Sintomas AS description,p.objetivo AS objective,st.id AS stepId,
      st.sequencia AS sequence,st.dt_inicio AS startsAt,st.dt_fim AS endsAt,st.descricao AS stepDescription,st.obs AS notes
     FROM PROTOCOLO p JOIN PROTOCOLO_ETAPA st ON st.protocolo_id=p.id
     JOIN TERAPEUTA t ON t.id=p.terapeuta_id
     JOIN USUARIO_CLINICA uc ON uc.usuario_id=t.usuario_id AND uc.clinica_id=? AND uc.perfil_id=3 AND uc.status=1
     WHERE st.terapia_id=? ORDER BY p.id,st.sequencia`,
    [clinicId, therapyId],
  ) as Row[];
  const map = new Map<number, Row>();
  for (const row of rows) {
    let item = map.get(Number(row.id));
    if (!item) {
      item = { id: String(row.id), name: row.name, description: row.description, objective: row.objective, steps: [] };
      map.set(Number(row.id), item);
    }
    item.steps.push({ id: String(row.stepId), sequence: row.sequence, startsAt: row.startsAt, endsAt: row.endsAt, description: row.stepDescription, notes: row.notes });
  }
  return [...map.values()];
}

async function details(row: Row, clinicId: number): Promise<Row> {
  const attendance = await getAttendance(row);
  if (attendance && Number(attendance.status) === 7 && !attendance.dt_inicio_real) {
    const firstClinicalEntry = await db.first("SELECT MIN(dt_registro) AS registeredAt FROM ANAMNESE WHERE atendimento_id=?",
      [attendance.id]) as { registeredAt: string | null };
    attendance.dt_inicio_real = firstClinicalEntry.registeredAt || new Date().toISOString();
    await db.execute("UPDATE ATENDIMENTO SET dt_inicio_real=? WHERE id=? AND dt_inicio_real IS NULL",
      [attendance.dt_inicio_real, attendance.id]);
  }
  const base = {
    id: String(row.id), patientId: String(row.patientId), therapistId: String(row.therapistId), therapyId: String(row.therapyId),
    startsAt: row.startsAt, endsAt: row.endsAt, appointmentStatus: statusName(row.status),
    therapyName: row.therapyName, patientName: row.patientName, therapistName: row.therapistName,
  };
  const questions = await db.query("SELECT id,descricao AS description FROM PERGUNTAS ORDER BY id") as Array<{ id: number; description: string }>;
  if (!attendance) {
    return {
      appointment: base, attendance: null, questions, anamneses: [], diagnoses: [], protocolCatalog: [], protocols: [],
      protocolOptions: await protocolOptions(row.therapyId, clinicId), evolutions: [], attachments: [],
    };
  }

  const anamneses = await db.query(
    "SELECT id,descricao AS description,dt_registro AS registeredAt FROM ANAMNESE WHERE atendimento_id=? ORDER BY id",
    [attendance.id],
  ) as Row[];
  const diagnoses = await db.query(
    "SELECT id,descricao AS description,dt_diagnostico AS diagnosedAt FROM DIAGNOSTICO WHERE paciente_id=? AND terapeuta_id=? ORDER BY dt_diagnostico IS NULL,dt_diagnostico DESC,id DESC",
    [row.patientId, row.therapistId],
  ) as Row[];
  await db.execute(
    `INSERT INTO DIAGNOSTICO_PROTOCOLO(diagnostico_id,protocolo_etapa_id,dt_diagnostico,status)
     SELECT d.id,st.id,UTC_TIMESTAMP(6),
       CASE WHEN st.sequencia=(SELECT MIN(firstStage.sequencia) FROM PROTOCOLO_ETAPA firstStage
         WHERE firstStage.protocolo_id=p.id AND firstStage.terapia_id=?) THEN 7 ELSE 6 END
     FROM PROTOCOLO p JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id
     JOIN PROTOCOLO_ETAPA st ON st.protocolo_id=p.id AND st.terapia_id=?
     WHERE d.paciente_id=? AND d.terapeuta_id=? AND p.terapeuta_id=?
       AND NOT EXISTS(SELECT 1 FROM DIAGNOSTICO_PROTOCOLO existing
         WHERE existing.diagnostico_id=d.id AND existing.protocolo_etapa_id=st.id)`,
    [row.therapyId, row.therapyId, row.patientId, row.therapistId, row.therapistId],
  );
  const catalogRows = await db.query(
    `SELECT p.id,p.nome AS name,p.Sintomas AS symptoms,p.objetivo AS objective,d.id AS diagnosisId,
      d.descricao AS diagnosisDescription,d.dt_diagnostico AS diagnosedAt,st.id AS stepId,
      st.sequencia AS sequence,st.dt_inicio AS startsAt,st.dt_fim AS endsAt,st.descricao AS stepDescription,st.obs AS notes
     FROM PROTOCOLO p JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id
     LEFT JOIN PROTOCOLO_ETAPA st ON st.protocolo_id=p.id AND st.terapia_id=?
     WHERE d.paciente_id=? AND d.terapeuta_id=?
     ORDER BY d.dt_diagnostico IS NULL,d.dt_diagnostico DESC,d.id DESC,p.id DESC,st.sequencia`,
    [row.therapyId, row.patientId, row.therapistId],
  ) as Row[];
  const catalogMap = new Map<number, Row>();
  for (const entry of catalogRows) {
    let item = catalogMap.get(Number(entry.id));
    if (!item) {
      item = {
        id: String(entry.id), name: entry.name, symptoms: entry.symptoms, objective: entry.objective,
        diagnosisId: String(entry.diagnosisId), diagnosisDescription: entry.diagnosisDescription,
        diagnosedAt: entry.diagnosedAt, steps: [],
      };
      catalogMap.set(Number(entry.id), item);
    }
    if (entry.stepId !== null) {
      item.steps.push({
        id: String(entry.stepId), sequence: entry.sequence, startsAt: entry.startsAt, endsAt: entry.endsAt,
        description: entry.stepDescription, notes: entry.notes,
      });
    }
  }
  const protocols = await db.query(
    `SELECT dp.id AS diagnosisProtocolId,d.id AS diagnosisId,d.descricao AS diagnosisDescription,
      d.dt_diagnostico AS diagnosedAt,p.id AS protocolId,p.nome AS protocolName,st.id AS stepId,
      st.sequencia AS sequence,st.descricao AS stepDescription,st.dt_inicio AS startsAt,st.dt_fim AS endsAt,
      st.obs AS stepNotes,dp.dt_diagnostico AS startedAt,dp.status
     FROM DIAGNOSTICO_PROTOCOLO dp JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id
     JOIN PROTOCOLO_ETAPA st ON st.id=dp.protocolo_etapa_id JOIN PROTOCOLO p ON p.id=st.protocolo_id
     WHERE d.paciente_id=? AND d.terapeuta_id=?
     ORDER BY d.dt_diagnostico IS NULL,d.dt_diagnostico DESC,d.id DESC,p.nome,st.dt_inicio IS NULL,st.dt_inicio DESC,st.sequencia DESC`,
    [row.patientId, row.therapistId],
  ) as Row[];
  const evolutions = await db.query(
    `SELECT e.id,e.diagnostico_protocolo_id AS diagnosisProtocolId,e.descricao AS description,
      e.dt_evolucao AS evolvedAt,e.status,d.descricao AS diagnosisDescription,p.nome AS protocolName,
      st.sequencia AS sequence,st.descricao AS stepDescription
     FROM EVOLUCAO e JOIN DIAGNOSTICO_PROTOCOLO dp ON dp.id=e.diagnostico_protocolo_id
     JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id JOIN PROTOCOLO_ETAPA st ON st.id=dp.protocolo_etapa_id
     JOIN PROTOCOLO p ON p.id=st.protocolo_id WHERE d.paciente_id=? AND d.terapeuta_id=? ORDER BY e.dt_evolucao DESC`,
    [row.patientId, row.therapistId],
  ) as Row[];
  const feedbackRows = await db.query(
    `SELECT f.id,f.protocolo_etapa_id AS stepId,f.dt_feedback AS feedbackAt,
      f.percepcao_melhora AS improvementPerception,f.sugestao AS suggestion,
      f.avaliacao_melhora AS improvementRating FROM FEEDBACK f
     JOIN PROTOCOLO_ETAPA st ON st.id=f.protocolo_etapa_id JOIN PROTOCOLO p ON p.id=st.protocolo_id
     JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id WHERE d.paciente_id=? AND d.terapeuta_id=? ORDER BY f.id DESC`,
    [row.patientId, row.therapistId],
  ) as Row[];
  const feedbackByStep = new Map<string, Row>();
  for (const feedback of feedbackRows) {
    const key = String(feedback.stepId);
    if (!feedbackByStep.has(key)) feedbackByStep.set(key, { ...feedback, id: String(feedback.id) });
  }
  const attachments = await db.query(
    "SELECT id,arquivo,descricao,dt_atualizacao FROM ANEXO WHERE atendimento_id=? ORDER BY id",
    [attendance.id],
  ) as Array<{ id: number; arquivo: string; descricao: string | null; dt_atualizacao: Date | null }>;
  const chart = await db.first("SELECT id FROM PRONTUARIO WHERE atendimento_id=?", [attendance.id]) as { id: number } | undefined;
  const answerLists = await Promise.all(anamneses.map((anamnese) => db.query(
    `SELECT ap.pergunta_id AS questionId,q.descricao AS question,ap.Resposta AS answer
     FROM ANAMNESE_PERGUNTAS ap JOIN PERGUNTAS q ON q.id=ap.pergunta_id WHERE ap.anamnese_id=?`,
    [anamnese.id],
  ) as Promise<Row[]>));
  const statusMap = (id: number) => ({ 1: "ACTIVE", 2: "INACTIVE", 3: "CONFIRMED", 4: "CANCELLED", 5: "RESCHEDULED", 6: "WAITING", 7: "IN_PROGRESS", 8: "PAID", 9: "FINALIZED" } as Record<number, string>)[id] ?? "WAITING";
  return {
    appointment: base,
    attendance: {
      id: String(attendance.id), chartId: String(chart?.id ?? ""), attendedAt: attendance.dt_atend,
      status: statusName(Number(attendance.status)), notes: null,
      startedAt: attendance.dt_inicio_real ?? attendance.dt_atend,
      examRequested: Number(attendance.exames_solicitados ?? 0) === 1,
    },
    questions,
    anamneses: anamneses.map((anamnese, index) => ({
      id: String(anamnese.id), type: "Anamnese", description: anamnese.description ?? "",
      registeredAt: anamnese.registeredAt,
      answers: answerLists[index].map((answer) => ({ ...answer, questionId: String(answer.questionId), answer: answer.answer ?? "" })),
    })),
    diagnoses: diagnoses.map((diagnosis) => ({ ...diagnosis, id: String(diagnosis.id) })),
    protocolCatalog: [...catalogMap.values()],
    protocolOptions: await protocolOptions(row.therapyId, clinicId),
    protocols: protocols.map((protocol) => ({
      ...protocol, diagnosisProtocolId: String(protocol.diagnosisProtocolId), diagnosisId: String(protocol.diagnosisId),
      protocolId: String(protocol.protocolId), stepId: String(protocol.stepId), status: statusMap(protocol.status),
      feedback: feedbackByStep.get(String(protocol.stepId)) ?? null,
    })),
    evolutions: evolutions.map((evolution) => ({
      ...evolution, id: String(evolution.id), diagnosisProtocolId: String(evolution.diagnosisProtocolId),
      status: statusMap(evolution.status), authorName: row.therapistName,
    })),
    attachments: attachments.map((attachment) => {
      const meta = JSON.parse(attachment.arquivo) as { originalFilename: string; contentType: string; sizeBytes: number; type: "EXAM" | "TONGUE_PHOTO" };
      return {
        id: String(attachment.id), ...meta, description: attachment.descricao, uploadedAt: attachment.dt_atualizacao,
        url: `/api/v1/encounters/attachments/${attachment.id}/download`,
      };
    }),
  };
}

encounterRouter.get("/encounters", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const params: Array<string | number> = [Number(auth.clinicId)];
  let sql = `SELECT a.id,a.paciente_id AS patientId,a.terapeuta_id AS therapistId,a.terapia_id AS therapyId,
    a.dt_inicio AS startsAt,a.dt_fim AS endsAt,a.status,t.nome AS therapyName,pu.nome AS patientName,tu.nome AS therapistName
    FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id JOIN USUARIO pu ON pu.id=p.usuario_id
    JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id
    JOIN TERAPIA t ON t.id=a.terapia_id WHERE p.clinica_id=?`;
  if (auth.role === "PATIENT") {
    sql += " AND p.usuario_id=?";
    params.push(Number(auth.userId));
  }
  if (auth.role === "THERAPIST") {
    sql += " AND tr.usuario_id=?";
    params.push(Number(auth.userId));
  }
  sql += " ORDER BY a.dt_inicio DESC LIMIT 200";
  const rows = await db.query(sql, params) as Row[];
  const encounters = await Promise.all(rows.map(async (row) => {
    const attendance = await getAttendance(row);
    return {
      appointmentId: String(row.id), encounterId: attendance ? String(attendance.id) : null,
      attendanceStatus: attendance ? statusName(Number(attendance.status)) : null,
      patientId: String(row.patientId), therapistId: String(row.therapistId), therapyId: String(row.therapyId),
      startsAt: row.startsAt, endsAt: row.endsAt, appointmentStatus: statusName(row.status),
      therapyName: row.therapyName, patientName: row.patientName, therapistName: row.therapistName,
    };
  }));
  response.json({ encounters });
});

encounterRouter.get("/encounters/:appointmentId", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    response.json(await details(row, Number(auth.clinicId)));
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/questions", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({ description: z.string().trim().min(3).max(500) }).parse(request.body);
    const result = await db.execute("INSERT INTO PERGUNTAS(descricao) VALUES(?)", [input.description]);
    response.status(201).json({ question: { id: String(result.insertId), description: input.description } });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/attachments", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "Inicie o atendimento antes de anexar arquivos.");
    if (auth.role === "PATIENT" && Number(attendance.exames_solicitados ?? 0) !== 1) {
      throw new HttpError(403, "EXAMS_NOT_REQUESTED", "A terapeuta ainda não solicitou exames ou fotos para este atendimento.");
    }
    const input = z.object({
      type: z.enum(["EXAM", "TONGUE_PHOTO"]), originalFilename: z.string().min(1).max(240),
      contentType: z.enum(["application/pdf", "image/jpeg", "image/png"]), contentBase64: z.string().min(1),
      description: z.string().max(1000).optional(),
    }).parse(request.body);
    const bytes = Buffer.from(input.contentBase64, "base64");
    if (bytes.length > 10 * 1024 * 1024) throw new HttpError(413, "FILE_TOO_LARGE", "O limite por arquivo é 10 MB.");
    const chart = await db.first("SELECT id FROM PRONTUARIO WHERE atendimento_id=?", [attendance.id]) as { id: number } | undefined;
    if (!chart) throw new HttpError(409, "CHART_NOT_FOUND", "Prontuário do atendimento não encontrado.");
    const key = `${auth.clinicId}/${attendance.id}/${randomUUID()}`;
    const fullPath = resolve(uploadRoot, key);
    if (!fullPath.startsWith(uploadRoot)) throw new HttpError(400, "INVALID_FILE_PATH", "Caminho de arquivo inválido.");
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, bytes, { flag: "wx" });
    const meta = JSON.stringify({ storageKey: key, originalFilename: input.originalFilename, contentType: input.contentType, sizeBytes: bytes.length, type: input.type });
    const uploadedAt = new Date();
    const result = await db.execute(
      "INSERT INTO ANEXO(prontuario_id,atendimento_id,arquivo,descricao,dt_atualizacao) VALUES(?,?,?,?,?)",
      [chart.id, attendance.id, meta, input.description ?? null, uploadedAt],
    );
    response.status(201).json({
      attachment: {
        id: String(result.insertId), type: input.type, originalFilename: input.originalFilename,
        contentType: input.contentType, sizeBytes: bytes.length, description: input.description ?? null,
        uploadedAt: uploadedAt.toISOString(), url: `/api/v1/encounters/attachments/${result.insertId}/download`,
      },
    });
  } catch (error) {
    next(error);
  }
});

encounterRouter.get("/encounters/attachments/:id/download", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const id = z.coerce.number().positive().parse(request.params.id);
    const row = await db.first(
      `SELECT a.arquivo,a.atendimento_id AS attendanceId,a.prontuario_id AS chartId,p.clinica_id AS clinicId,
        p.id AS patientId,t.id AS therapistId FROM ANEXO a JOIN ATENDIMENTO x ON x.id=a.atendimento_id
       JOIN PACIENTE p ON p.id=x.paciente_id JOIN TERAPEUTA t ON t.id=x.terapeuta_id WHERE a.id=?`,
      [id],
    ) as Row | undefined;
    if (!row || Number(row.clinicId) !== Number(auth.clinicId)) throw new HttpError(404, "ATTACHMENT_NOT_FOUND", "Arquivo não encontrado.");
    await guard({ patientId: row.patientId, therapistId: row.therapistId }, auth);
    const metadata = JSON.parse(row.arquivo) as { originalFilename: string; contentType: string };
    const metaRaw = JSON.parse(row.arquivo) as Record<string, string>;
    const fileKey = metaRaw.storageKey;
    if (!fileKey) throw new HttpError(404, "FILE_NOT_FOUND", "O arquivo não está mais disponível.");
    const filePath = resolve(uploadRoot, fileKey);
    if (!filePath.startsWith(uploadRoot)) throw new HttpError(400, "INVALID_FILE_PATH", "Caminho de arquivo inválido.");
    const content = await readFile(filePath);
    response.setHeader("Content-Type", metadata.contentType);
    response.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(metadata.originalFilename)}`);
    response.send(content);
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/start", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    let attendance = await getAttendance(row);
    if (!attendance) {
      await db.transaction(async (transaction) => {
        const result = await transaction.execute(
          "INSERT INTO ATENDIMENTO(paciente_id,terapeuta_id,terapia_id,dt_atend,status,dt_inicio_real) VALUES(?,?,?,?,7,?)",
          [row.patientId, row.therapistId, row.therapyId, row.startsAt, new Date().toISOString()],
        );
        await transaction.execute("INSERT INTO PRONTUARIO(paciente_id,atendimento_id,status) VALUES(?,?,1)", [row.patientId, result.insertId]);
        await transaction.execute("UPDATE AGENDA SET status=7 WHERE id=?", [row.id]);
      });
      attendance = await getAttendance(row);
    } else if (Number(attendance.status) === 1) {
      await db.transaction(async (transaction) => {
        await transaction.execute("UPDATE ATENDIMENTO SET status=7,dt_inicio_real=COALESCE(dt_inicio_real,?) WHERE id=? AND status=1",
          [new Date().toISOString(), attendance!.id]);
        await transaction.execute("UPDATE AGENDA SET status=7 WHERE id=?", [row.id]);
      });
      attendance = await getAttendance(row);
    } else if (Number(attendance.status) !== 7) {
      throw new HttpError(409, "ATTENDANCE_NOT_STARTABLE", "Este atendimento não está em um status que permita iniciá-lo.");
    }
    response.json({ attendance, created: true });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/finalize", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "Inicie o atendimento antes de finalizá-lo.");
    if (Number(attendance.status) === 9) {
      response.json({ status: "FINALIZED" });
      return;
    }
    if (Number(attendance.status) !== 7) throw new HttpError(409, "ATTENDANCE_NOT_ACTIVE", "Somente atendimentos em andamento podem ser finalizados.");
    await db.execute("UPDATE ATENDIMENTO SET status=9 WHERE id=? AND status=7", [attendance.id]);
    response.json({ status: "FINALIZED" });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/exam-request", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(z.coerce.number().positive().parse(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "Inicie o atendimento antes de solicitar arquivos.");
    await db.execute("UPDATE ATENDIMENTO SET exames_solicitados=1 WHERE id=?", [attendance.id]);
    response.json({ requested: true });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/anamneses", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "Inicie o atendimento primeiro.");
    const input = z.object({
      type: z.string().optional(), description: z.string().min(1),
      selectedQuestionIds: z.array(z.coerce.number()), answers: z.record(z.string(), z.string()),
    }).parse(request.body);
    const id = await db.transaction(async (transaction) => {
      const result = await transaction.execute("INSERT INTO ANAMNESE(atendimento_id,descricao,dt_registro) VALUES(?,?,?)",
        [attendance.id, input.type ? `${input.type}: ${input.description}` : input.description, new Date().toISOString()]);
      for (const questionId of input.selectedQuestionIds) {
        await transaction.execute("INSERT INTO ANAMNESE_PERGUNTAS(anamnese_id,pergunta_id,Resposta) VALUES(?,?,?)",
          [result.insertId, questionId, input.answers[String(questionId)] ?? ""]);
      }
      return result.insertId;
    });
    response.status(201).json({ id: String(id) });
  } catch (error) {
    next(error);
  }
});

encounterRouter.patch("/encounters/:appointmentId/anamneses/:anamnesisId", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "Inicie o atendimento primeiro.");
    const input = z.object({
      type: z.string().optional(), description: z.string().min(1),
      selectedQuestionIds: z.array(z.coerce.number()), answers: z.record(z.string(), z.string()),
    }).parse(request.body);
    const id = z.coerce.number().parse(request.params.anamnesisId);
    await db.transaction(async (transaction) => {
      await transaction.execute("UPDATE ANAMNESE SET descricao=? WHERE id=? AND atendimento_id=?",
        [input.type ? `${input.type}: ${input.description}` : input.description, id, attendance.id]);
      await transaction.execute("DELETE FROM ANAMNESE_PERGUNTAS WHERE anamnese_id=?", [id]);
      for (const questionId of input.selectedQuestionIds) {
        await transaction.execute("INSERT INTO ANAMNESE_PERGUNTAS(anamnese_id,pergunta_id,Resposta) VALUES(?,?,?)",
          [id, questionId, input.answers[String(questionId)] ?? ""]);
      }
    });
    response.json({ id: String(id) });
  } catch (error) {
    next(error);
  }
});

encounterRouter.patch("/encounters/:appointmentId/anamneses/:anamnesisId/answers", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    if (auth.role !== "PATIENT") throw new HttpError(403, "FORBIDDEN", "Somente o paciente pode enviar respostas por esta rota.");
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const attendance = await getAttendance(row);
    if (!attendance) throw new HttpError(409, "ATTENDANCE_NOT_STARTED", "O atendimento ainda não foi iniciado.");
    const id = z.coerce.number().positive().parse(request.params.anamnesisId);
    if (!await db.first("SELECT 1 FROM ANAMNESE WHERE id=? AND atendimento_id=?", [id, attendance.id])) {
      throw new HttpError(404, "ANAMNESIS_NOT_FOUND", "Anamnese não encontrada neste atendimento.");
    }
    const input = z.object({ answers: z.record(z.string(), z.string().max(4000)) }).parse(request.body);
    await db.transaction(async (transaction) => {
      for (const [questionId, answer] of Object.entries(input.answers)) {
        const question = z.coerce.number().positive().parse(questionId);
        const result = await transaction.execute("UPDATE ANAMNESE_PERGUNTAS SET Resposta=? WHERE anamnese_id=? AND pergunta_id=?",
          [answer.trim(), id, question]);
        if (!result.affectedRows) throw new HttpError(400, "QUESTION_NOT_ASSIGNED", "Uma pergunta não pertence a esta anamnese.");
      }
    });
    response.json({ id: String(id), saved: true });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/diagnoses", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const input = z.object({ description: z.string().min(1), diagnosedAt: z.string() }).parse(request.body);
    const result = await db.execute("INSERT INTO DIAGNOSTICO(terapeuta_id,paciente_id,descricao,dt_diagnostico) VALUES(?,?,?,?)",
      [row.therapistId, row.patientId, input.description, input.diagnosedAt]);
    response.status(201).json({ id: String(result.insertId), description: input.description, diagnosedAt: input.diagnosedAt });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/protocols", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const input = z.object({ diagnosisId: z.coerce.number().positive(), protocolId: z.coerce.number().positive() }).parse(request.body);
    if (!await db.first("SELECT id FROM DIAGNOSTICO WHERE id=? AND paciente_id=? AND terapeuta_id=?",
      [input.diagnosisId, row.patientId, row.therapistId])) {
      throw new HttpError(404, "DIAGNOSIS_NOT_FOUND", "Diagnóstico não encontrado para este atendimento.");
    }
    if (!await db.first("SELECT id FROM PROTOCOLO WHERE id=? AND terapeuta_id=? AND diagnostico_id=?",
      [input.protocolId, row.therapistId, input.diagnosisId])) {
      throw new HttpError(404, "PROTOCOL_NOT_FOUND", "O protocolo não está vinculado ao diagnóstico selecionado.");
    }
    const steps = await db.query("SELECT id,sequencia FROM PROTOCOLO_ETAPA WHERE protocolo_id=? AND terapia_id=? ORDER BY sequencia",
      [input.protocolId, row.therapyId]) as Array<{ id: number; sequencia: number }>;
    if (!steps.length) throw new HttpError(409, "PROTOCOL_WITHOUT_STEPS", "Adicione etapas para esta terapia antes de vincular o protocolo.");
    await db.transaction(async (transaction) => {
      for (const step of steps) {
        const exists = await transaction.first("SELECT 1 FROM DIAGNOSTICO_PROTOCOLO WHERE diagnostico_id=? AND protocolo_etapa_id=?",
          [input.diagnosisId, step.id]);
        if (!exists) {
          await transaction.execute("INSERT INTO DIAGNOSTICO_PROTOCOLO(diagnostico_id,protocolo_etapa_id,dt_diagnostico,status) VALUES(?,?,?,?)",
            [input.diagnosisId, step.id, new Date(), step.sequencia === steps[0].sequencia ? 7 : 6]);
        }
      }
    });
    response.status(201).json({ protocolId: String(input.protocolId), linkedSteps: steps.length });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/protocol-catalog", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const input = z.object({
      diagnosisId: z.coerce.number().positive(), name: z.string().trim().min(2).max(150),
      symptoms: z.string().trim().min(2).max(4000), objective: z.string().trim().min(2).max(4000),
    }).parse(request.body);
    if (!await db.first("SELECT id FROM DIAGNOSTICO WHERE id=? AND paciente_id=? AND terapeuta_id=?",
      [input.diagnosisId, row.patientId, row.therapistId])) {
      throw new HttpError(404, "DIAGNOSIS_NOT_FOUND", "Diagnóstico não encontrado para este paciente e terapeuta.");
    }
    const result = await db.execute(
      "INSERT INTO PROTOCOLO(terapeuta_id,diagnostico_id,nome,Sintomas,objetivo) VALUES(?,?,?,?,?)",
      [row.therapistId, input.diagnosisId, input.name, input.symptoms, input.objective],
    );
    response.status(201).json({ protocolId: String(result.insertId), name: input.name });
  } catch (error) {
    next(error);
  }
});

encounterRouter.get("/encounters/:appointmentId/protocol-catalog/unassigned", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const protocols = await db.query(
      "SELECT id,nome AS name,Sintomas AS symptoms,objetivo AS objective FROM PROTOCOLO WHERE terapeuta_id=? AND diagnostico_id IS NULL ORDER BY id DESC",
      [row.therapistId],
    ) as Row[];
    response.json({ protocols: protocols.map((protocol) => ({ ...protocol, id: String(protocol.id) })) });
  } catch (error) {
    next(error);
  }
});

encounterRouter.patch("/encounters/:appointmentId/protocol-catalog/:protocolId/diagnosis", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const protocolId = z.coerce.number().positive().parse(request.params.protocolId);
    const input = z.object({ diagnosisId: z.coerce.number().positive() }).parse(request.body);
    if (!await db.first("SELECT id FROM DIAGNOSTICO WHERE id=? AND paciente_id=? AND terapeuta_id=?",
      [input.diagnosisId, row.patientId, row.therapistId])) {
      throw new HttpError(404, "DIAGNOSIS_NOT_FOUND", "Diagnóstico não encontrado para este paciente e terapeuta.");
    }
    const result = await db.execute(
      "UPDATE PROTOCOLO SET diagnostico_id=? WHERE id=? AND terapeuta_id=? AND diagnostico_id IS NULL",
      [input.diagnosisId, protocolId, row.therapistId],
    );
    if (!result.affectedRows) throw new HttpError(404, "PROTOCOL_NOT_FOUND", "Protocolo sem diagnóstico não encontrado.");
    response.json({ protocolId: String(protocolId), diagnosisId: String(input.diagnosisId) });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/protocol-catalog/:protocolId/steps", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const protocolId = z.coerce.number().int().positive().parse(request.params.protocolId);
    const input = z.object({
      description: z.string().trim().min(2).max(1000), startsAt: z.string().optional(),
      endsAt: z.string().optional(), notes: z.string().max(2000).optional(),
    }).refine((value) => !value.startsAt || !value.endsAt || value.startsAt <= value.endsAt).parse(request.body);
    if (!await db.first(
      `SELECT p.id FROM PROTOCOLO p JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id
       WHERE p.id=? AND p.terapeuta_id=? AND d.paciente_id=? AND d.terapeuta_id=?`,
      [protocolId, row.therapistId, row.patientId, row.therapistId],
    )) throw new HttpError(404, "PROTOCOL_NOT_FOUND", "Protocolo não encontrado para este terapeuta.");
    const sequenceRow = await db.first("SELECT COALESCE(MAX(sequencia),0)+1 AS sequence FROM PROTOCOLO_ETAPA WHERE protocolo_id=?",
      [protocolId]) as { sequence: number };
    const result = await db.execute(
      "INSERT INTO PROTOCOLO_ETAPA(protocolo_id,sequencia,terapia_id,dt_inicio,dt_fim,descricao,obs) VALUES(?,?,?,?,?,?,?)",
      [protocolId, sequenceRow.sequence, row.therapyId,
        input.startsAt ? new Date(input.startsAt) : null, input.endsAt ? new Date(input.endsAt) : null,
        input.description, input.notes?.trim() || null],
    );
    response.status(201).json({ id: String(result.insertId), sequence: sequenceRow.sequence, protocolId: String(protocolId) });
  } catch (error) {
    next(error);
  }
});

encounterRouter.patch("/encounters/:appointmentId/protocol-stages/:diagnosisProtocolId", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const statuses: Record<string, number> = { ACTIVE: 1, INACTIVE: 2, CONFIRMED: 3, CANCELLED: 4, RESCHEDULED: 5, WAITING: 6, IN_PROGRESS: 7, PAID: 8, FINALIZED: 9 };
    const input = z.object({ status: z.enum(["ACTIVE", "INACTIVE", "CONFIRMED", "CANCELLED", "RESCHEDULED", "WAITING", "IN_PROGRESS", "PAID", "FINALIZED"]), notes: z.string().optional() }).parse(request.body);
    const id = z.coerce.number().parse(request.params.diagnosisProtocolId);
    await db.transaction(async (transaction) => {
      const result = await transaction.execute("UPDATE DIAGNOSTICO_PROTOCOLO SET status=? WHERE id=?", [statuses[input.status], id]);
      if (!result.affectedRows) throw new HttpError(404, "PROTOCOL_STAGE_NOT_FOUND", "Etapa do protocolo não encontrada.");
      if (input.status === "FINALIZED") await transaction.execute("UPDATE EVOLUCAO SET status=9 WHERE diagnostico_protocolo_id=?", [id]);
    });
    response.json({ id: String(id), status: input.status });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/evolutions", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const input = z.object({
      diagnosisProtocolId: z.coerce.number().positive(), description: z.string().trim().min(2).max(4000),
      evolvedAt: z.string().optional(),
      status: z.enum(["ACTIVE", "INACTIVE", "CONFIRMED", "CANCELLED", "RESCHEDULED", "WAITING", "IN_PROGRESS", "PAID"]).optional(),
    }).parse(request.body);
    const evolvedAt = input.evolvedAt ?? new Date().toISOString();
    const selectedDate = new Date(evolvedAt);
    if (Number.isNaN(selectedDate.getTime())) throw new HttpError(400, "INVALID_EVOLUTION_DATE", "Informe uma data válida para a evolução.");
    const selectedDay = selectedDate.toISOString().slice(0, 10);
    const stage = await db.first(
      `SELECT dp.id,dp.diagnostico_id AS diagnosisId,p.id AS protocolId,st.sequencia AS sequence,
        st.dt_inicio AS startsAt,d.paciente_id AS patientId,d.terapeuta_id AS therapistId
       FROM DIAGNOSTICO_PROTOCOLO dp JOIN PROTOCOLO_ETAPA st ON st.id=dp.protocolo_etapa_id
       JOIN PROTOCOLO p ON p.id=st.protocolo_id JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id
       WHERE dp.id=? AND d.paciente_id=? AND d.terapeuta_id=?`,
      [input.diagnosisProtocolId, row.patientId, row.therapistId],
    ) as { id: number; diagnosisId: number; protocolId: number; sequence: number; startsAt: Date | null; patientId: number; therapistId: number } | undefined;
    if (!stage) throw new HttpError(404, "PROTOCOL_STAGE_NOT_FOUND", "Etapa não encontrada para este paciente e diagnóstico.");
    const missingPrevious = await db.first(
      `SELECT st.sequencia FROM DIAGNOSTICO_PROTOCOLO prev JOIN PROTOCOLO_ETAPA st ON st.id=prev.protocolo_etapa_id
       WHERE prev.diagnostico_id=? AND st.protocolo_id=? AND st.sequencia<?
       AND NOT EXISTS(SELECT 1 FROM EVOLUCAO ev WHERE ev.diagnostico_protocolo_id=prev.id)
       ORDER BY st.sequencia LIMIT 1`,
      [stage.diagnosisId, stage.protocolId, stage.sequence],
    ) as { sequencia: number } | undefined;
    if (missingPrevious) throw new HttpError(409, "PREVIOUS_STAGE_NOT_EVOLVED", `Registre primeiro uma evolução para a etapa ${missingPrevious.sequencia}.`);
    const previousDate = await db.first(
      `SELECT MAX(DATE(ev.dt_evolucao)) AS lastDate FROM DIAGNOSTICO_PROTOCOLO prev
       JOIN PROTOCOLO_ETAPA st ON st.id=prev.protocolo_etapa_id
       JOIN EVOLUCAO ev ON ev.diagnostico_protocolo_id=prev.id
       WHERE prev.diagnostico_id=? AND st.protocolo_id=? AND st.sequencia<?`,
      [stage.diagnosisId, stage.protocolId, stage.sequence],
    ) as { lastDate: string | null };
    const startsAtDay = stage.startsAt ? stage.startsAt.toISOString().slice(0, 10) : null;
    const earliestDate = [startsAtDay, previousDate.lastDate].filter((value): value is string => Boolean(value)).sort().at(-1);
    if (earliestDate && selectedDay < earliestDate) {
      throw new HttpError(409, "EVOLUTION_OUT_OF_ORDER", `A data da evolução deve ser igual ou posterior a ${earliestDate}, respeitando a cronologia das etapas.`);
    }
    const statusIds: Record<string, number> = { ACTIVE: 1, INACTIVE: 2, CONFIRMED: 3, CANCELLED: 4, RESCHEDULED: 5, WAITING: 6, IN_PROGRESS: 7, PAID: 8 };
    const result = await db.execute("INSERT INTO EVOLUCAO(diagnostico_protocolo_id,descricao,dt_evolucao,status) VALUES(?,?,?,?)",
      [input.diagnosisProtocolId, input.description, selectedDate, statusIds[input.status ?? "IN_PROGRESS"]]);
    response.status(201).json({ id: String(result.insertId), ...input, evolvedAt });
  } catch (error) {
    next(error);
  }
});

encounterRouter.post("/encounters/:appointmentId/protocol-stages/:diagnosisProtocolId/feedback", requireAuth, requireRole("PATIENT"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const row = await appointment(Number(request.params.appointmentId), Number(auth.clinicId));
    await guard(row, auth);
    const input = z.object({
      feedbackAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
        .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value),
      improvementPerception: z.string().trim().min(1).max(2000),
      suggestion: z.string().trim().max(2000),
      improvementRating: z.number().int().min(1).max(5),
    }).parse(request.body);
    const diagnosisProtocolId = z.coerce.number().positive().parse(request.params.diagnosisProtocolId);
    const stage = await db.first(
      `SELECT st.id FROM DIAGNOSTICO_PROTOCOLO dp JOIN PROTOCOLO_ETAPA st ON st.id=dp.protocolo_etapa_id
       JOIN PROTOCOLO p ON p.id=st.protocolo_id JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id
       WHERE dp.id=? AND d.paciente_id=? AND d.terapeuta_id=? AND p.terapeuta_id=?
         AND EXISTS(SELECT 1 FROM EVOLUCAO e WHERE e.diagnostico_protocolo_id=dp.id)`,
      [diagnosisProtocolId, row.patientId, row.therapistId, row.therapistId],
    ) as { id: number } | undefined;
    if (!stage) throw new HttpError(404, "PROTOCOL_STAGE_NOT_FOUND", "Etapa não encontrada para este atendimento.");
    const existing = await db.first(
      `SELECT f.id FROM FEEDBACK f JOIN PROTOCOLO_ETAPA st ON st.id=f.protocolo_etapa_id
       JOIN PROTOCOLO p ON p.id=st.protocolo_id JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id
       WHERE f.protocolo_etapa_id=? AND d.paciente_id=? AND d.terapeuta_id=? ORDER BY f.id DESC LIMIT 1`,
      [stage.id, row.patientId, row.therapistId],
    ) as { id: number } | undefined;
    let feedbackId: number;
    if (existing) {
      await db.execute("UPDATE FEEDBACK SET dt_feedback=?,percepcao_melhora=?,sugestao=?,avaliacao_melhora=? WHERE id=?",
        [input.feedbackAt, input.improvementPerception, input.suggestion || null, input.improvementRating, existing.id]);
      feedbackId = existing.id;
    } else {
      const result = await db.execute(
        "INSERT INTO FEEDBACK(protocolo_etapa_id,dt_feedback,percepcao_melhora,sugestao,avaliacao_melhora) VALUES(?,?,?,?,?)",
        [stage.id, input.feedbackAt, input.improvementPerception, input.suggestion || null, input.improvementRating],
      );
      feedbackId = result.insertId;
    }
    response.status(existing ? 200 : 201).json({ id: String(feedbackId), ...input });
  } catch (error) {
    next(error);
  }
});
