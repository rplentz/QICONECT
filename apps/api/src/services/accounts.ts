import { db, type SqlExecutor } from "../db/database.js";

type AccountRole = "CLINIC_ADMIN" | "THERAPIST" | "PATIENT";
interface AccountInput { clinicId: string; email: string; fullName: string; phone?: string; password: string; role: AccountRole }
const profileId: Record<AccountRole, number> = { CLINIC_ADMIN: 1, THERAPIST: 3, PATIENT: 4 };

export async function createClinicAccount(
  input: AccountInput,
  provisionClinicLink?: (transaction: SqlExecutor, userClinicId: string, userId: string) => Promise<void>,
): Promise<{ userId: string; userClinicId: string }> {
  return db.transaction(async (transaction) => {
    const now = new Date();
    const result = await transaction.execute(
      "INSERT INTO USUARIO(nome,email,telefone,senha,perfil,dt_registro,dt_atualizacao) VALUES(?,?,?,?,?,?,?)",
      [input.fullName.trim(), input.email.trim().toLowerCase(), input.phone?.trim() || null, input.password, profileId[input.role], now, now],
    );
    const userId = String(result.insertId);
    const clinicLink = await transaction.execute(
      "INSERT INTO USUARIO_CLINICA(usuario_id,perfil_id,clinica_id,status) VALUES(?,?,?,1)",
      [Number(userId), profileId[input.role], Number(input.clinicId)],
    );
    const userClinicId = String(clinicLink.insertId);
    await provisionClinicLink?.(transaction, userClinicId, userId);
    return { userId, userClinicId };
  });
}
