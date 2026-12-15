import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.js";
import { getAuth, requireAuth, requireRole } from "../middleware/auth.js";
import { createClinicAccount } from "../services/accounts.js";
import { saveUserPhoto } from "../services/user-photos.js";
import { HttpError } from "../utils/http-error.js";

export const registrationRouter = Router();
const resources = ["clinic", "user", "patient", "therapist", "specialty", "therapy", "protocol", "diagnosis", "evolution", "agenda", "encounter", "chart"] as const;
type Resource = typeof resources[number];
const roleIds: Record<string, number> = { CLINIC_ADMIN: 1, COMPANY: 2, THERAPIST: 3, PATIENT: 4 };
const text = (body: any, key: string, fallback = "") => String(body?.[key] ?? fallback).trim();
const num = (body: any, key: string) => Number(body?.[key]);
const activeStatus = (active: boolean) => active ? 1 : 2;

async function rows(resource: Resource, clinicId: number): Promise<Array<Record<string, any>>> {
  const sql: Record<Resource, string> = {
    clinic: `SELECT id,nome AS name,cnpj,email,telefone AS phone,endereco AS address,
      CASE WHEN status=1 THEN 1 ELSE 0 END AS active FROM CLINICA WHERE id=${clinicId}`,
    user: `SELECT u.id,u.nome AS fullName,u.email,COALESCE(NULLIF(u.telefone,''),pa.telefone) AS phone,
      COALESCE(p.nome,CASE COALESCE(uc.perfil_id,u.perfil)
        WHEN 1 THEN 'Administrador' WHEN 2 THEN 'Empresa' WHEN 3 THEN 'Terapeuta' WHEN 4 THEN 'Paciente' END) AS profileName,
      COALESCE(uc.perfil_id,u.perfil) AS profileId,
      CASE WHEN COALESCE(uc.status,1)=1 THEN 1 ELSE 0 END AS active
      FROM USUARIO u
      LEFT JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id AND uc.clinica_id=${clinicId}
      LEFT JOIN PERFIL p ON p.id=uc.perfil_id
      LEFT JOIN PACIENTE pa ON pa.usuario_id=u.id AND pa.clinica_id=${clinicId}
      LEFT JOIN TERAPEUTA t ON t.usuario_id=u.id
      WHERE uc.id IS NOT NULL OR pa.id IS NOT NULL OR (t.id IS NOT NULL AND uc.clinica_id=${clinicId})`,
    patient: `SELECT p.id,u.nome AS fullName,u.email,u.telefone AS phone,p.cpf,p.dt_nasc AS birthDate,
      p.sexo AS sex,p.endereco AS address,CASE WHEN uc.status=1 THEN 1 ELSE 0 END AS active
      FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id JOIN USUARIO_CLINICA uc
      ON uc.usuario_id=u.id AND uc.clinica_id=p.clinica_id AND uc.perfil_id=4 WHERE p.clinica_id=${clinicId}`,
    therapist: `SELECT t.id,u.nome AS fullName,u.email,u.telefone AS phone,t.cpf,t.registro_prof AS professionalRegistration,
      t.formacao AS formation,CASE WHEN uc.status=1 THEN 1 ELSE 0 END AS active,
      GROUP_CONCAT(DISTINCT e.nome) AS specialties,GROUP_CONCAT(DISTINCT te.especialidade_id) AS specialtyIds
      FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id
      LEFT JOIN TERAPEUTA_ESPECIALIDADE te ON te.terapeuta_id=t.id AND te.clinica_id=uc.clinica_id
      LEFT JOIN ESPECIALIDADE e ON e.id=te.especialidade_id
      WHERE uc.clinica_id=${clinicId} AND uc.perfil_id=3 GROUP BY t.id`,
    specialty: "SELECT id,nome AS name,descricao AS description,CASE WHEN status=1 THEN 1 ELSE 0 END AS active FROM ESPECIALIDADE",
    therapy: `SELECT t.id,t.especialidade_id AS specialtyId,t.nome AS name,t.descricao AS description,
      t.duracao_min AS durationMinutes,CASE WHEN t.status=1 THEN 1 ELSE 0 END AS active,s.nome AS specialtyName
      FROM TERAPIA t JOIN ESPECIALIDADE s ON s.id=t.especialidade_id`,
    protocol: `SELECT p.id,p.nome AS name,p.Sintomas AS symptoms,p.objetivo AS objective,p.terapeuta_id AS therapistId,
      p.diagnostico_id AS diagnosisId,t.nome AS therapistName,d.descricao AS diagnosisDescription
      FROM PROTOCOLO p LEFT JOIN TERAPEUTA tr ON tr.id=p.terapeuta_id
      LEFT JOIN USUARIO t ON t.id=tr.usuario_id LEFT JOIN DIAGNOSTICO d ON d.id=p.diagnostico_id`,
    diagnosis: `SELECT d.id,d.paciente_id AS patientId,d.terapeuta_id AS therapistId,d.descricao AS description,
      d.dt_diagnostico AS diagnosedAt,p.nome AS patientName,u.nome AS therapistName
      FROM DIAGNOSTICO d JOIN PACIENTE pa ON pa.id=d.paciente_id JOIN USUARIO p ON p.id=pa.usuario_id
      JOIN TERAPEUTA t ON t.id=d.terapeuta_id JOIN USUARIO u ON u.id=t.usuario_id WHERE pa.clinica_id=${clinicId}`,
    evolution: `SELECT e.id,e.diagnostico_protocolo_id AS diagnosisProtocolId,e.descricao AS description,
      e.dt_evolucao AS evolvedAt,e.status,d.descricao AS diagnosisDescription,pr.nome AS protocolName
      FROM EVOLUCAO e JOIN DIAGNOSTICO_PROTOCOLO dp ON dp.id=e.diagnostico_protocolo_id
      JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id JOIN PACIENTE pa ON pa.id=d.paciente_id
      JOIN PROTOCOLO_ETAPA pe ON pe.id=dp.protocolo_etapa_id JOIN PROTOCOLO pr ON pr.id=pe.protocolo_id
      WHERE pa.clinica_id=${clinicId}`,
    agenda: `SELECT a.id,a.paciente_id AS patientId,a.terapeuta_id AS therapistId,a.terapia_id AS therapyId,
      a.dt_inicio AS startsAt,a.dt_fim AS endsAt,a.status,p.nome AS patientName,tu.nome AS therapistName,t.nome AS therapyName
      FROM AGENDA a JOIN PACIENTE pa ON pa.id=a.paciente_id JOIN USUARIO p ON p.id=pa.usuario_id
      JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id
      JOIN TERAPIA t ON t.id=a.terapia_id WHERE pa.clinica_id=${clinicId}`,
    encounter: `SELECT a.id,a.paciente_id AS patientId,a.terapeuta_id AS therapistId,a.terapia_id AS therapyId,
      (SELECT ag.id FROM AGENDA ag WHERE ag.paciente_id=a.paciente_id AND ag.terapeuta_id=a.terapeuta_id
        AND ag.terapia_id=a.terapia_id AND ag.dt_inicio=a.dt_atend ORDER BY ag.id DESC LIMIT 1) AS appointmentId,
      a.dt_atend AS attendedAt,a.status,p.nome AS patientName,tu.nome AS therapistName,t.nome AS therapyName
      FROM ATENDIMENTO a JOIN PACIENTE pa ON pa.id=a.paciente_id JOIN USUARIO p ON p.id=pa.usuario_id
      JOIN TERAPEUTA tr ON tr.id=a.terapeuta_id JOIN USUARIO tu ON tu.id=tr.usuario_id
      JOIN TERAPIA t ON t.id=a.terapia_id WHERE pa.clinica_id=${clinicId}`,
    chart: `SELECT c.id,c.paciente_id AS patientId,c.atendimento_id AS encounterId,c.status,p.nome AS patientName
      FROM PRONTUARIO c JOIN PACIENTE pa ON pa.id=c.paciente_id JOIN USUARIO p ON p.id=pa.usuario_id
      WHERE pa.clinica_id=${clinicId}`,
  };
  return await db.query(sql[resource]) as Array<Record<string, any>>;
}

registrationRouter.get("/registrations/options", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response) => {
  const clinicId = Number(getAuth(request).clinicId);
  const options = (sql: string) => db.query(sql) as Promise<Array<{ value: number; label: string }>>;
  const list = (table: string, label: string, where = "") => options(`SELECT id AS value,${label} AS label FROM ${table} ${where} ORDER BY label`);
  const [patients, therapists, specialties, therapies, diagnoses, charts, attendancesWithoutChart, appointments, diagnosisProtocols, statuses] = await Promise.all([
    list("PACIENTE", "(SELECT nome FROM USUARIO WHERE id=usuario_id)", `WHERE clinica_id=${clinicId}`),
    options(`SELECT t.id AS value,u.nome AS label FROM TERAPEUTA t JOIN USUARIO u ON u.id=t.usuario_id
      JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id WHERE uc.clinica_id=${clinicId} AND uc.perfil_id=3 AND uc.status=1 ORDER BY u.nome`),
    list("ESPECIALIDADE", "nome"),
    list("TERAPIA", "nome"),
    options(`SELECT d.id AS value,d.descricao AS label FROM DIAGNOSTICO d
      JOIN PACIENTE p ON p.id=d.paciente_id WHERE p.clinica_id=${clinicId} ORDER BY d.descricao`),
    list("PRONTUARIO", "CONCAT('Prontuário ',id)", `WHERE paciente_id IN (SELECT id FROM PACIENTE WHERE clinica_id=${clinicId})`),
    options(`SELECT a.id AS value,CONCAT('Atendimento ',a.id,' — ',u.nome,' — ',a.dt_atend) AS label
      FROM ATENDIMENTO a JOIN PACIENTE p ON p.id=a.paciente_id JOIN USUARIO u ON u.id=p.usuario_id
      WHERE p.clinica_id=${clinicId} AND a.id NOT IN (SELECT atendimento_id FROM PRONTUARIO) ORDER BY a.dt_atend DESC`),
    options(`SELECT id AS value,CONCAT('Agendamento ',id) AS label FROM AGENDA
      WHERE status=3 AND paciente_id IN (SELECT id FROM PACIENTE WHERE clinica_id=${clinicId})`),
    options(`SELECT dp.id AS value,CONCAT('Diagnóstico / etapa ',dp.id) AS label FROM DIAGNOSTICO_PROTOCOLO dp
      JOIN DIAGNOSTICO d ON d.id=dp.diagnostico_id JOIN PACIENTE p ON p.id=d.paciente_id WHERE p.clinica_id=${clinicId}`),
    list("STATUS", "nome"),
  ]);
  response.json({
    options: {
      profiles: [{ value: "CLINIC_ADMIN", label: "Administrador" }, { value: "THERAPIST", label: "Terapeuta" }, { value: "PATIENT", label: "Paciente" }],
      patients, therapists, specialties, therapies, diagnoses, charts, attendancesWithoutChart, appointments, diagnosisProtocols, statuses,
    },
  });
});

registrationRouter.get("/registrations/archived-clinics", requireAuth, requireRole("CLINIC_ADMIN"), async (_request, response) => {
  const clinics = await db.query("SELECT id,nome AS name FROM CLINICA WHERE status=2");
  response.json({ clinics });
});

registrationRouter.post("/registrations/clinic/:id/restore", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response) => {
  await db.execute("UPDATE CLINICA SET status=1 WHERE id=?", [Number(request.params.id)]);
  response.json({ restored: true });
});

registrationRouter.get("/registrations/protocol-steps", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response) => {
  const id = z.coerce.number().parse(request.query.protocolId);
  const steps = await db.query(
    "SELECT id,sequencia AS sequence,terapia_id AS therapyId,dt_inicio AS startsAt,dt_fim AS endsAt,descricao,obs AS notes FROM PROTOCOLO_ETAPA WHERE protocolo_id=? ORDER BY sequencia",
    [id],
  );
  response.json({ steps });
});

registrationRouter.post("/registrations/protocol-steps", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response, next) => {
  try {
    const body = request.body;
    const result = await db.execute(
      "INSERT INTO PROTOCOLO_ETAPA(protocolo_id,sequencia,terapia_id,dt_inicio,dt_fim,descricao,obs) VALUES(?,?,?,?,?,?,?)",
      [num(body, "protocolId"), num(body, "sequence"), num(body, "therapyId"),
        text(body, "startsAt") ? new Date(text(body, "startsAt")) : null,
        text(body, "endsAt") ? new Date(text(body, "endsAt")) : null,
        text(body, "description") || null, text(body, "notes") || null],
    );
    response.status(201).json({ id: String(result.insertId) });
  } catch (error) {
    next(error);
  }
});

registrationRouter.get("/registrations/:resource", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response, next) => {
  try {
    const resource = z.enum(resources).parse(request.params.resource);
    response.json({ records: await rows(resource, Number(getAuth(request).clinicId)) });
  } catch (error) {
    next(error);
  }
});

registrationRouter.post("/registrations/:resource", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response, next) => {
  try {
    const resource = z.enum(resources).parse(request.params.resource);
    const body = request.body;
    const clinicId = Number(getAuth(request).clinicId);
    const photoDataUrl = ["therapist", "user", "patient"].includes(resource) && body.photoDataUrl !== undefined
      ? z.string().max(7_000_000).parse(body.photoDataUrl)
      : undefined;
    let id: number | bigint;
    if (resource === "clinic") {
      const now = new Date();
      const result = await db.execute(
        "INSERT INTO CLINICA(nome,cnpj,email,telefone,endereco,status,dt_registro,dt_atualizacao) VALUES(?,?,?,?,?,1,?,?)",
        [text(body, "name"), text(body, "cnpj") || null, text(body, "email") || null,
          text(body, "phone") || null, text(body, "address") || null, now, now],
      );
      id = result.insertId;
      await db.execute("INSERT INTO USUARIO_CLINICA(usuario_id,perfil_id,clinica_id,status) VALUES(?,1,?,1)",
        [Number(getAuth(request).userId), Number(id)]);
    } else if (["user", "patient", "therapist"].includes(resource)) {
      const role = resource === "user"
        ? (roleIds[text(body, "role")] === 3 ? "THERAPIST" : roleIds[text(body, "role")] === 4 ? "PATIENT" : "CLINIC_ADMIN")
        : resource.toUpperCase() as "PATIENT" | "THERAPIST";
      const account = await createClinicAccount({
        clinicId: String(clinicId),
        email: text(body, "email"),
        fullName: text(body, "fullName"),
        phone: text(body, "phone") || undefined,
        password: text(body, "password"),
        role: role as "CLINIC_ADMIN" | "THERAPIST" | "PATIENT",
      }, async (transaction, _link, userId) => {
        if (role === "PATIENT") {
          await transaction.execute(
            "INSERT INTO PACIENTE(usuario_id,clinica_id,cpf,dt_nasc,telefone,sexo,endereco,Signo) VALUES(?,?,?,?,?,?,?,?)",
            [Number(userId), clinicId, text(body, "cpf") || null, text(body, "birthDate") || null,
              text(body, "phone") || null, text(body, "sex") || null, text(body, "address") || null,
              text(body, "zodiacSign") || null],
          );
        }
        if (role === "THERAPIST") {
          const therapist = await transaction.execute(
            "INSERT INTO TERAPEUTA(usuario_id,cpf,registro_prof,formacao) VALUES(?,?,?,?)",
            [Number(userId), text(body, "cpf") || null, text(body, "professionalRegistration") || null, text(body, "formation") || null],
          );
          for (const specialtyId of (Array.isArray(body.specialtyIds) ? body.specialtyIds : [])) {
            await transaction.execute("INSERT IGNORE INTO TERAPEUTA_ESPECIALIDADE(terapeuta_id,especialidade_id,clinica_id) VALUES(?,?,?)",
              [therapist.insertId, Number(specialtyId), clinicId]);
          }
        }
        if (photoDataUrl) {
          const photoPath = await saveUserPhoto(Number(userId), photoDataUrl);
          await transaction.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
            [photoPath, new Date(), Number(userId)]);
        }
      });
      if (resource === "patient") {
        const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=?", [Number(account.userId)]) as { id: number };
        id = patient.id;
      } else if (resource === "therapist") {
        const therapist = await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(account.userId)]) as { id: number };
        id = therapist.id;
      } else {
        id = Number(account.userId);
      }
    } else if (resource === "specialty") {
      const result = await db.execute("INSERT INTO ESPECIALIDADE(nome,descricao,status) VALUES(?,?,?)",
        [text(body, "name"), text(body, "description") || null, activeStatus(body.active !== false)]);
      id = result.insertId;
    } else if (resource === "therapy") {
      const result = await db.execute("INSERT INTO TERAPIA(especialidade_id,nome,descricao,duracao_min,status) VALUES(?,?,?,?,?)",
        [num(body, "specialtyId"), text(body, "name"), text(body, "description") || null,
          num(body, "durationMinutes"), activeStatus(body.active !== false)]);
      id = result.insertId;
    } else if (resource === "protocol") {
      const result = await db.execute("INSERT INTO PROTOCOLO(terapeuta_id,diagnostico_id,nome,Sintomas,objetivo) VALUES(?,?,?,?,?)",
        [num(body, "therapistId") || null, num(body, "diagnosisId") || null, text(body, "name"),
          text(body, "symptoms") || null, text(body, "objective") || null]);
      id = result.insertId;
    } else if (resource === "diagnosis") {
      const result = await db.execute("INSERT INTO DIAGNOSTICO(terapeuta_id,paciente_id,descricao,dt_diagnostico) VALUES(?,?,?,?)",
        [num(body, "therapistId"), num(body, "patientId"), text(body, "description"),
          text(body, "diagnosedAt") || new Date().toISOString()]);
      id = result.insertId;
    } else if (resource === "evolution") {
      const result = await db.execute("INSERT INTO EVOLUCAO(diagnostico_protocolo_id,descricao,dt_evolucao,status) VALUES(?,?,?,?)",
        [num(body, "diagnosisProtocolId"), text(body, "description"),
          text(body, "evolvedAt") ? new Date(text(body, "evolvedAt")) : new Date(), num(body, "status") || 7]);
      id = result.insertId;
    } else if (resource === "encounter") {
      const appointment = await db.first(
        `SELECT a.paciente_id AS patientId,a.terapeuta_id AS therapistId,a.terapia_id AS therapyId,
          a.dt_inicio AS startsAt FROM AGENDA a JOIN PACIENTE p ON p.id=a.paciente_id
         WHERE a.id=? AND p.clinica_id=? AND a.status=3`,
        [num(body, "appointmentId"), clinicId],
      ) as { patientId: number; therapistId: number; therapyId: number; startsAt: Date } | undefined;
      if (!appointment) throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "No confirmed appointment found in this clinic.");
      const attendanceId = await db.transaction(async (transaction) => {
        const result = await transaction.execute(
          "INSERT INTO ATENDIMENTO(paciente_id,terapeuta_id,terapia_id,dt_atend,status,dt_inicio_real) VALUES(?,?,?,?,7,?)",
          [appointment.patientId, appointment.therapistId, appointment.therapyId, appointment.startsAt, new Date().toISOString()],
        );
        await transaction.execute("INSERT INTO PRONTUARIO(paciente_id,atendimento_id,status) VALUES(?,?,1)",
          [appointment.patientId, result.insertId]);
        await transaction.execute("UPDATE AGENDA SET status=7 WHERE id=?", [num(body, "appointmentId")]);
        return result.insertId;
      });
      id = attendanceId;
    } else if (resource === "chart") {
      const attendance = await db.first(
        `SELECT a.id,a.paciente_id AS patientId FROM ATENDIMENTO a
         JOIN PACIENTE p ON p.id=a.paciente_id WHERE a.id=? AND p.clinica_id=?`,
        [num(body, "attendanceId"), clinicId],
      ) as { id: number; patientId: number } | undefined;
      if (!attendance) throw new HttpError(404, "ATTENDANCE_NOT_FOUND", "Attendance not found in this clinic.");
      const result = await db.execute("INSERT INTO PRONTUARIO(paciente_id,atendimento_id,status) VALUES(?,?,?)",
        [attendance.patientId, attendance.id, num(body, "status") || 1]);
      id = result.insertId;
    } else {
      throw new HttpError(400, "UNSUPPORTED_RESOURCE", "Use a tela de Agenda para criar agendamentos.");
    }
    response.status(201).json({ id: String(id) });
  } catch (error) {
    next(error);
  }
});

registrationRouter.patch("/registrations/:resource/:id", requireAuth, requireRole("CLINIC_ADMIN"), async (request, response, next) => {
  try {
    const resource = z.enum(resources).parse(request.params.resource);
    const id = z.coerce.number().positive().parse(request.params.id);
    const body = request.body;
    const photoDataUrl = ["therapist", "user", "patient"].includes(resource) && body.photoDataUrl !== undefined
      ? z.string().max(7_000_000).parse(body.photoDataUrl)
      : undefined;
    const active = body.active !== false;
    const clinicId = Number(getAuth(request).clinicId);
    if (resource === "clinic") {
      await db.execute("UPDATE CLINICA SET nome=?,cnpj=?,email=?,telefone=?,endereco=?,status=?,dt_atualizacao=? WHERE id=?",
        [text(body, "name"), text(body, "cnpj") || null, text(body, "email") || null,
          text(body, "phone") || null, text(body, "address") || null, activeStatus(active), new Date(), id]);
    } else if (resource === "user") {
      if (!await db.first("SELECT 1 FROM USUARIO_CLINICA WHERE usuario_id=? AND clinica_id=?", [id, clinicId])) {
        throw new HttpError(404, "USER_NOT_FOUND", "Usuário não encontrado nesta clínica.");
      }
      await db.transaction(async (transaction) => {
        await transaction.execute("UPDATE USUARIO SET nome=?,email=?,telefone=?,senha=COALESCE(?,senha),dt_atualizacao=? WHERE id=?",
          [text(body, "fullName"), text(body, "email"), text(body, "phone") || null, text(body, "password") || null, new Date(), id]);
        await transaction.execute("UPDATE USUARIO_CLINICA SET perfil_id=?,status=? WHERE usuario_id=? AND clinica_id=?",
          [roleIds[text(body, "role")] ?? 1, activeStatus(active), id, clinicId]);
        if (photoDataUrl) {
          const photoPath = await saveUserPhoto(id, photoDataUrl);
          await transaction.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
            [photoPath, new Date(), id]);
        }
      });
    } else if (resource === "specialty") {
      await db.execute("UPDATE ESPECIALIDADE SET nome=?,descricao=?,status=? WHERE id=?",
        [text(body, "name"), text(body, "description") || null, activeStatus(active), id]);
    } else if (resource === "therapy") {
      await db.execute("UPDATE TERAPIA SET especialidade_id=?,nome=?,descricao=?,duracao_min=?,status=? WHERE id=?",
        [num(body, "specialtyId"), text(body, "name"), text(body, "description") || null,
          num(body, "durationMinutes"), activeStatus(active), id]);
    } else if (resource === "patient") {
      const patient = await db.first("SELECT usuario_id FROM PACIENTE WHERE id=? AND clinica_id=?", [id, clinicId]) as { usuario_id: number } | undefined;
      if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
      await db.execute("UPDATE PACIENTE SET cpf=?,dt_nasc=?,telefone=?,sexo=?,endereco=? WHERE id=?",
        [text(body, "cpf") || null, text(body, "birthDate") || null, text(body, "phone") || null,
          text(body, "sex") || null, text(body, "address") || null, id]);
      await db.execute("UPDATE USUARIO SET nome=?,email=?,telefone=?,dt_atualizacao=? WHERE id=?",
        [text(body, "fullName"), text(body, "email"), text(body, "phone") || null, new Date(), patient.usuario_id]);
      if (photoDataUrl) {
        const photoPath = await saveUserPhoto(patient.usuario_id, photoDataUrl);
        await db.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
          [photoPath, new Date(), patient.usuario_id]);
      }
      if (typeof body.active === "boolean") {
        await db.execute("UPDATE USUARIO_CLINICA SET status=? WHERE usuario_id=? AND clinica_id=? AND perfil_id=4",
          [activeStatus(body.active), patient.usuario_id, clinicId]);
      }
    } else if (resource === "therapist") {
      const therapist = await db.first(
        `SELECT t.usuario_id FROM TERAPEUTA t JOIN USUARIO_CLINICA uc
         ON uc.usuario_id=t.usuario_id AND uc.perfil_id=3 WHERE t.id=? AND uc.clinica_id=?`,
        [id, clinicId],
      ) as { usuario_id: number } | undefined;
      if (!therapist) throw new HttpError(404, "THERAPIST_NOT_FOUND", "Terapeuta não encontrado nesta clínica.");
      await db.transaction(async (transaction) => {
        await transaction.execute("UPDATE TERAPEUTA SET cpf=?,registro_prof=?,formacao=? WHERE id=?",
          [text(body, "cpf") || null, text(body, "professionalRegistration") || null, text(body, "formation") || null, id]);
        await transaction.execute("UPDATE USUARIO SET nome=?,email=?,telefone=?,dt_atualizacao=? WHERE id=?",
          [text(body, "fullName"), text(body, "email"), text(body, "phone") || null, new Date(), therapist.usuario_id]);
        const specialtyIds = [...new Set(z.array(z.coerce.number().int().positive()).parse(
          Array.isArray(body.specialtyIds) ? body.specialtyIds : [],
        ))];
        if (specialtyIds.length > 0) {
          const placeholders = specialtyIds.map(() => "?").join(",");
          await transaction.execute(
            `DELETE FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND clinica_id=? AND especialidade_id NOT IN (${placeholders})`,
            [id, clinicId, ...specialtyIds],
          );
        } else {
          await transaction.execute("DELETE FROM TERAPEUTA_ESPECIALIDADE WHERE terapeuta_id=? AND clinica_id=?", [id, clinicId]);
        }
        for (const specialtyId of specialtyIds) {
          await transaction.execute("INSERT IGNORE INTO TERAPEUTA_ESPECIALIDADE(terapeuta_id,especialidade_id,clinica_id) VALUES(?,?,?)",
            [id, specialtyId, clinicId]);
        }
        if (photoDataUrl) {
          const photoPath = await saveUserPhoto(therapist.usuario_id, photoDataUrl);
          await transaction.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
            [photoPath, new Date(), therapist.usuario_id]);
        }
        if (typeof body.active === "boolean") {
          await transaction.execute("UPDATE USUARIO_CLINICA SET status=? WHERE usuario_id=? AND clinica_id=? AND perfil_id=3",
            [activeStatus(body.active), therapist.usuario_id, clinicId]);
        }
      });
    } else {
      throw new HttpError(400, "UNSUPPORTED_UPDATE", "Edição não disponível para este registro.");
    }
    response.json({ id: String(id), updated: true });
  } catch (error) {
    next(error);
  }
});
