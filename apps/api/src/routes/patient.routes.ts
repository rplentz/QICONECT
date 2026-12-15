import { Router } from "express";
import { z } from "zod";
import { db } from "../db/database.js";
import { getAuth, requireAuth, requireRole } from "../middleware/auth.js";
import { createClinicAccount } from "../services/accounts.js";
import { readUserPhoto, saveUserPhoto } from "../services/user-photos.js";
import { HttpError } from "../utils/http-error.js";

export const patientRouter = Router();
const patientSelect = `SELECT p.id AS id,u.nome AS fullName,u.email,p.telefone AS phone,p.dt_nasc AS birthDate,p.cpf,
  p.endereco AS address,p.sexo AS sex,p.Signo AS zodiacSign,u.foto_caminho AS photoPath,
  (SELECT MAX(a.dt_inicio) FROM AGENDA a WHERE a.paciente_id=p.id AND a.status<>4) AS lastAppointmentAt
  FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id JOIN USUARIO_CLINICA uc ON uc.usuario_id=u.id AND uc.clinica_id=p.clinica_id AND uc.perfil_id=4 AND uc.status=1`;

interface PatientRow extends Record<string, unknown> {
  id: number;
  photoPath: string | null;
}

function mapPatient(row: PatientRow, includePhotoUrl: boolean) {
  const { photoPath, ...patient } = row;
  return {
    ...patient,
    id: String(row.id),
    ...(includePhotoUrl ? { photoUrl: photoPath ? `/api/v1/patients/${row.id}/photo?updatedAt=${Date.now()}` : null } : {}),
  };
}

patientRouter.get("/patients", requireAuth, async (request, response) => {
  const auth = getAuth(request);
  const search = z.string().trim().max(100).optional().parse(request.query.search);
  const filterSelf = auth.role === "PATIENT" ? " AND p.usuario_id=?" : "";
  const therapistFilter = auth.role === "THERAPIST" ? ` AND (
    EXISTS (SELECT 1 FROM AGENDA ag WHERE ag.paciente_id=p.id AND ag.status<>4 AND ag.terapeuta_id=?)
    OR EXISTS (SELECT 1 FROM ATENDIMENTO at WHERE at.paciente_id=p.id)
  )` : "";
  const therapist = auth.role === "THERAPIST"
    ? await db.first("SELECT id FROM TERAPEUTA WHERE usuario_id=?", [Number(auth.userId)]) as { id: number } | undefined
    : undefined;
  const params = [
    Number(auth.clinicId),
    ...(auth.role === "PATIENT" ? [Number(auth.userId)] : []),
    ...(auth.role === "THERAPIST" ? [therapist?.id ?? null] : []),
    search ?? null,
    search ? `%${search}%` : null,
    search ? `%${search}%` : null,
    search ? `%${search}%` : null,
    search ? `%${search}%` : null,
  ];
  const rows = await db.query(`${patientSelect} WHERE p.clinica_id=?${filterSelf}${therapistFilter}
    AND (? IS NULL OR u.nome LIKE ? OR u.email LIKE ? OR p.telefone LIKE ? OR p.cpf LIKE ?) ORDER BY u.nome LIMIT 200`, params) as PatientRow[];
  response.json({ patients: rows.map((row) => ({ ...mapPatient(row, true), photoUrl: row.photoPath ? auth.role === "PATIENT" ? `/api/v1/patients/me/photo?updatedAt=${Date.now()}` : `/api/v1/patients/${row.id}/photo?updatedAt=${Date.now()}` : null })) });
});

patientRouter.get("/patients/:patientId/photo", requireAuth, (request, _response, next) => {
  if (request.params.patientId === "me") { next("route"); return; }
  requireRole("THERAPIST")(request, _response, next);
}, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const patientId = z.coerce.number().int().positive().parse(request.params.patientId);
    const patient = await db.first(`SELECT p.usuario_id AS userId,u.foto_caminho AS photoPath FROM PACIENTE p
      JOIN USUARIO u ON u.id=p.usuario_id WHERE p.id=? AND p.clinica_id=?`, [patientId, Number(auth.clinicId)]) as { userId: number; photoPath: string | null } | undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    if (!patient.photoPath) throw new HttpError(404, "PHOTO_NOT_FOUND", "Foto do paciente não encontrada.");
    const photo = await readUserPhoto(patient.photoPath, Number(patient.userId));
    response.setHeader("Content-Type", photo.contentType); response.setHeader("Cache-Control", "private, no-store"); response.setHeader("X-Content-Type-Options", "nosniff"); response.send(photo.buffer);
  } catch (error) { next(error); }
});

patientRouter.put("/patients/:patientId/photo", requireAuth, (request, _response, next) => {
  if (request.params.patientId === "me") { next("route"); return; }
  requireRole("THERAPIST")(request, _response, next);
}, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const patientId = z.coerce.number().int().positive().parse(request.params.patientId);
    const input = z.object({ dataUrl: z.string().max(7_000_000) }).parse(request.body);
    const patient = await db.first(`SELECT p.usuario_id AS userId FROM PACIENTE p WHERE p.id=? AND p.clinica_id=?`, [patientId, Number(auth.clinicId)]) as { userId: number } | undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    const userId = Number(patient.userId);
    const photoPath = await saveUserPhoto(userId, input.dataUrl);
    await db.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?", [photoPath, new Date(), userId]);
    response.json({ photoUrl: `/api/v1/patients/${patientId}/photo?updatedAt=${Date.now()}` });
  } catch (error) { next(error); }
});

patientRouter.get("/patients/me/photo", requireAuth, requireRole("PATIENT"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const userId = Number(auth.userId);
    const patient = await db.first(
      `SELECT u.foto_caminho AS photoPath FROM PACIENTE p JOIN USUARIO u ON u.id=p.usuario_id
       WHERE p.usuario_id=? AND p.clinica_id=?`,
      [userId, Number(auth.clinicId)],
    ) as { photoPath: string | null } | undefined;
    if (!patient?.photoPath) throw new HttpError(404, "PHOTO_NOT_FOUND", "Foto do paciente não encontrada.");
    const photo = await readUserPhoto(patient.photoPath, userId);
    response.setHeader("Content-Type", photo.contentType);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(photo.buffer);
  } catch (error) {
    next(error);
  }
});

patientRouter.put("/patients/me/photo", requireAuth, requireRole("PATIENT"), async (request, response, next) => {
  try {
    const input = z.object({ dataUrl: z.string().max(7_000_000) }).parse(request.body);
    const auth = getAuth(request);
    const userId = Number(auth.userId);
    const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?",
      [userId, Number(auth.clinicId)]) as { id: number } | undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    const photoPath = await saveUserPhoto(userId, input.dataUrl);
    await db.execute("UPDATE USUARIO SET foto_caminho=?,dt_atualizacao=? WHERE id=?",
      [photoPath, new Date(), userId]);
    const savedPhoto = await db.first(
      "SELECT foto_caminho AS photoPath FROM USUARIO WHERE id=?",
      [userId],
    ) as { photoPath: string | null } | undefined;
    if (savedPhoto?.photoPath !== photoPath) {
      throw new HttpError(500, "PHOTO_SAVE_FAILED", "Não foi possível confirmar o salvamento da foto.");
    }
    await readUserPhoto(savedPhoto.photoPath, userId);
    response.json({ photoUrl: `/api/v1/patients/me/photo?updatedAt=${Date.now()}` });
  } catch (error) {
    next(error);
  }
});

patientRouter.post("/patients", requireAuth, requireRole("THERAPIST"), async (request, response, next) => {
  try {
    const input = z.object({ fullName: z.string().trim().min(2).max(120), email: z.string().email().max(254),
      phone: z.string().max(30).optional(), password: z.string().min(1).max(128), birthDate: z.string().optional(),
      cpf: z.string().trim().max(14).optional(), sex: z.string().optional(), address: z.string().optional() }).parse(request.body);
    const created = await createClinicAccount({ clinicId: getAuth(request).clinicId, email: input.email, fullName: input.fullName,
      phone: input.phone, password: input.password, role: "PATIENT" }, async (transaction, _linkId, userId) => {
      await transaction.execute("INSERT INTO PACIENTE(usuario_id,clinica_id,cpf,dt_nasc,telefone,sexo,endereco) VALUES(?,?,?,?,?,?,?)",
        [Number(userId), Number(getAuth(request).clinicId), input.cpf?.replace(/\D/g, "") ?? null,
          input.birthDate ?? null, input.phone ?? null, input.sex ?? null, input.address ?? null]);
    });
    const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=?", [Number(created.userId)]) as { id: number };
    response.status(201).json({ id: String(patient.id), fullName: input.fullName, email: input.email, birthDate: input.birthDate ?? null });
  } catch (error) { next(error); }
});

// The workbook has no profile-update-request table, so the patient profile is updated directly.
patientRouter.post("/patients/update-requests", requireAuth, requireRole("PATIENT"), async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const input = z.object({ fullName: z.string().trim().max(120).optional(), email: z.string().email().max(254).optional(),
      phone: z.string().max(30).optional(), birthDate: z.string().optional(), cpf: z.string().max(14).optional() }).parse(request.body);
    const userId = Number(auth.userId);
    const patient = await db.first("SELECT id FROM PACIENTE WHERE usuario_id=? AND clinica_id=?", [userId, Number(auth.clinicId)]) as { id: number } | undefined;
    if (!patient) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    if (input.fullName !== undefined || input.email !== undefined || input.phone !== undefined) {
      await db.execute("UPDATE USUARIO SET nome=COALESCE(?,nome),email=COALESCE(?,email),telefone=COALESCE(?,telefone),dt_atualizacao=? WHERE id=?",
        [input.fullName ?? null, input.email?.trim().toLowerCase() ?? null, input.phone ?? null, new Date(), userId]);
    }
    await db.execute("UPDATE PACIENTE SET telefone=COALESCE(?,telefone),dt_nasc=COALESCE(?,dt_nasc),cpf=COALESCE(?,cpf) WHERE id=?",
      [input.phone ?? null, input.birthDate ?? null, input.cpf?.replace(/\D/g, "") ?? null, patient.id]);
    response.json({ id: String(patient.id), status: "UPDATED" });
  } catch (error) { next(error); }
});

patientRouter.get("/patients/:patientId", requireAuth, async (request, response, next) => {
  try {
    const auth = getAuth(request);
    const id = z.coerce.number().int().positive().parse(request.params.patientId);
    const row = await db.first(`${patientSelect} WHERE p.id=? AND p.clinica_id=?`, [id, Number(auth.clinicId)]) as PatientRow | undefined;
    if (!row) throw new HttpError(404, "PATIENT_NOT_FOUND", "Paciente não encontrado nesta clínica.");
    if (auth.role === "PATIENT") {
      const owner = await db.first("SELECT usuario_id FROM PACIENTE WHERE id=?", [id]) as { usuario_id: number } | undefined;
      if (Number(auth.userId) !== Number(owner?.usuario_id)) {
        throw new HttpError(403, "FORBIDDEN", "Você só pode consultar seu próprio cadastro.");
      }
    }
    response.json({ patient: mapPatient(row, auth.role === "PATIENT") });
  } catch (error) { next(error); }
});
