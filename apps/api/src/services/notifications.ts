import { db } from "../db/database.js";

export function queueCancellationNotice(clinicId: string, therapist: { email: string; phone: string | null }, appointmentId: string): Promise<void> {
  return queueNotice(clinicId, [therapist], "APPOINTMENT_CANCELLED", appointmentId);
}
export function queueAppointmentNotice(
  clinicId: string,
  recipients: Array<{ email: string; phone: string | null }>,
  event: "APPOINTMENT_CONFIRMED" | "APPOINTMENT_RESCHEDULED",
  appointmentId: string,
): Promise<void> { return queueNotice(clinicId, recipients, event, appointmentId); }

async function queueNotice(clinicId: string, recipients: Array<{ email: string; phone: string | null }>, event: string, appointmentId: string): Promise<void> {
  const details = JSON.stringify({ appointmentId, delivery: "Configure um provedor para habilitar o envio." });
  let userPhoneColumn: boolean | undefined;
  for (const recipient of recipients) {
    for (const [channel, target] of [["EMAIL", recipient.email], ["WHATSAPP", recipient.phone ?? ""]] as const) {
      let user: { id: number } | undefined;
      if (channel === "EMAIL") {
        user = await db.first("SELECT id FROM USUARIO WHERE LOWER(email)=LOWER(?) LIMIT 1", [target]) as { id: number } | undefined;
      } else if (target) {
        if (userPhoneColumn === undefined) {
          const column = await db.first(
            "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='USUARIO' AND COLUMN_NAME='telefone'",
          ) as { count: number };
          userPhoneColumn = Number(column.count) > 0;
        }
        if (userPhoneColumn) {
          user = await db.first("SELECT id FROM USUARIO WHERE telefone=? LIMIT 1", [target]) as { id: number } | undefined;
        }
      }
      await db.execute(
        `INSERT INTO notifications(clinic_id,user_id,recipient,channel,event,status,details,created_at)
         VALUES(?,?,?,?,?,'NOT_CONFIGURED',?,?)`,
        [Number(clinicId), user?.id ?? null, target, channel, event, details, new Date().toISOString()],
      );
    }
  }
}
