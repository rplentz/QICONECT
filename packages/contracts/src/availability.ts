export interface AvailabilityWindow {
  therapistId: string;
  weekday: number;
  startsAt: string;
  endsAt: string;
}

export interface BusyAppointment {
  startsAt: string;
  endsAt: string;
  status: string;
}

export interface PatientSlot {
  startsAt: string;
  time: string;
}

export function getPatientSlotIntervalMinutes(durationMinutes: number): number {
  return Math.max(60, durationMinutes);
}

function timeToMinutes(value: string): number {
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
}

function localDateTimeToInstant(dateKey: string, minutes: number, timeZone: string): Date | null {
  const [year, month, day] = dateKey.split("-").map(Number);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let timestamp = target;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(timestamp))
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]),
    );
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const difference = target - represented;
    if (difference === 0) return new Date(timestamp);
    timestamp += difference;
  }

  return null;
}

export function getDateKeyInTimeZone(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addCalendarDays(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function getDateKeysInMonth(monthKey: string): string[] {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthKey);
  if (!match) throw new RangeError("Month must use the YYYY-MM format.");
  const [year, month] = [Number(match[1]), Number(match[2])];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: daysInMonth }, (_, index) => `${monthKey}-${String(index + 1).padStart(2, "0")}`);
}

export function formatDateKey(dateKey: string, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    timeZone,
  }).format(new Date(`${dateKey}T12:00:00.000Z`)).replace(".", "");
}

export function getPatientSlotsForDate(
  dateKey: string,
  therapistId: string,
  availability: AvailabilityWindow[],
  durationMinutes: number,
  appointments: BusyAppointment[],
  timeZone: string,
  now: Date = new Date(),
): PatientSlot[] {
  const weekday = new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();
  const slots = new Map<string, PatientSlot>();
  const slotIntervalMinutes = getPatientSlotIntervalMinutes(durationMinutes);

  for (const window of availability) {
    if (String(window.therapistId) !== therapistId || window.weekday !== weekday) continue;
    const startMinutes = timeToMinutes(window.startsAt);
    const endMinutes = timeToMinutes(window.endsAt);

    for (let minutes = startMinutes; minutes + durationMinutes <= endMinutes; minutes += slotIntervalMinutes) {
      const start = localDateTimeToInstant(dateKey, minutes, timeZone);
      if (!start || start <= now) continue;
      const end = new Date(start.getTime() + durationMinutes * 60_000);
      const hasConflict = appointments.some((appointment) => {
        if (appointment.status === "CANCELLED") return false;
        const appointmentStart = new Date(appointment.startsAt).getTime();
        const appointmentEnd = new Date(appointment.endsAt).getTime();
        return start.getTime() < appointmentEnd && end.getTime() > appointmentStart;
      });
      if (hasConflict) continue;

      const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
      const minute = String(minutes % 60).padStart(2, "0");
      const time = `${hours}:${minute}`;
      slots.set(time, { startsAt: start.toISOString(), time });
    }
  }

  return [...slots.values()].sort((left, right) => left.time.localeCompare(right.time));
}
