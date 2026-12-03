import { RescheduleDialog } from "./RescheduleDialog.js";
import { MaskedInput } from "../../lib/masked-input.js";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, type Appointment, type Patient, type Session, type Therapist, type Therapy } from "../../lib/api.js";
import { formatDateKey, getDateKeyInTimeZone, getDateKeysInMonth } from "@qiconect/contracts";

interface AppointmentsPageProps {
  session: Session;
  onOpenEncounter: (appointmentId: string) => void;
  adminMode?: boolean;
}

interface SelectedPatientSlot {
  therapistId: string;
  therapistName: string;
  therapyId: string;
  therapyName: string;
  startsAt: string;
}

interface AvailablePatientSlot {
  therapistId: string;
  startsAt: string;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function getTimeShift(value: string, timeZone: string) {
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(value)));
  return hour < 12 ? "Manhã" : hour < 18 ? "Tarde" : "Noite";
}

export function AppointmentsPage({ session, onOpenEncounter, adminMode = false }: AppointmentsPageProps) {
  const todayKey = getDateKeyInTimeZone(new Date(), session.activeClinic.timezone);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [therapists, setTherapists] = useState<Therapist[]>([]);
  const [therapies, setTherapies] = useState<Therapy[]>([]);
  const [availableSlots, setAvailableSlots] = useState<AvailablePatientSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [form, setForm] = useState({ therapistId: "", therapyId: "", patientId: "", startsAt: "" });
  const [calendarMonth, setCalendarMonth] = useState(todayKey.slice(0, 7));
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<SelectedPatientSlot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rescheduling, setRescheduling] = useState<Appointment | null>(null);
  const [busy, setBusy] = useState(false);
  const canBookForPatient = session.activeClinic.role !== "PATIENT";
  const patientView = session.activeClinic.role === "PATIENT";
  const bookingView = patientView || adminMode;

  async function load() {
    const [appointmentResult, therapistResult, catalogResult, patientResult] = await Promise.all([
      apiRequest<{ appointments: Appointment[] }>("/appointments"),
      apiRequest<{ therapists: Therapist[] }>("/therapists"),
      apiRequest<{ therapies: Therapy[] }>("/catalog"),
      canBookForPatient ? apiRequest<{ patients: Patient[] }>("/patients") : Promise.resolve({ patients: [] }),
    ]);
    setAppointments(appointmentResult.appointments);
    setTherapists(therapistResult.therapists);
    setTherapies(catalogResult.therapies);
    setPatients(patientResult.patients);
  }

  useEffect(() => {
    load().catch((reason: Error) => setError(reason.message));
  }, []);

  useEffect(() => {
    if (!bookingView || !form.therapistId || !form.therapyId || (adminMode && !form.patientId)) {
      setAvailableSlots([]);
      setSlotsLoading(false);
      return;
    }

    let active = true;
    setSlotsLoading(true);
    setAvailableSlots([]);
    const query = new URLSearchParams({
      therapistId: form.therapistId,
      therapyId: form.therapyId,
      month: calendarMonth,
    });
    if (adminMode) query.set("patientId", form.patientId);
    apiRequest<{ slots: AvailablePatientSlot[] }>(
      `/appointments/available-slots?${query.toString()}`,
    )
      .then((result) => {
        if (active) setAvailableSlots(result.slots);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Não foi possível consultar os horários.");
      })
      .finally(() => {
        if (active) setSlotsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [bookingView, adminMode, form.patientId, form.therapistId, form.therapyId, calendarMonth, appointments]);

  async function createBooking(values: typeof form) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest("/appointments", {
        method: "POST",
        body: JSON.stringify({
          ...values,
          patientId: values.patientId || undefined,
          startsAt: new Date(values.startsAt).toISOString(),
        }),
      });
      setNotice("Atendimento agendado.");
      setSelectedSlot(null);
      setForm((current) => ({ ...current, startsAt: "" }));
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível agendar.");
    } finally {
      setBusy(false);
    }
  }

  async function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await createBooking(form);
  }

  async function cancel(appointment: Appointment) {
    const reason = canBookForPatient ? window.prompt("Informe o motivo do cancelamento:") : undefined;
    if (canBookForPatient && !reason) return;
    if (!window.confirm("Deseja cancelar este atendimento?")) return;
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ status: string; notifications: string }>(`/appointments/${appointment.id}/cancel`, {
        method: "POST",
        body: JSON.stringify(reason ? { reason } : {}),
      });
      setNotice(
        result.notifications === "NOT_CONFIGURED"
          ? "Atendimento cancelado. E-mail/WhatsApp foram registrados, mas o envio exige configurar os provedores."
          : "Atendimento cancelado e notificações enviadas.",
      );
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível cancelar.");
    }
  }

  async function reschedule(appointment: Appointment, startsAt: string) {
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ notifications: string }>(`/appointments/${appointment.id}/reschedule`, {
        method: "POST",
        body: JSON.stringify({ startsAt }),
      });
      setNotice(
        result.notifications === "NOT_CONFIGURED"
          ? "Atendimento remarcado. As notificações foram registradas, mas o envio exige configurar os provedores."
          : "Atendimento remarcado e notificações enviadas.",
      );
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível remarcar.");
    }
  }

  async function markInProgress(appointment: Appointment) {
    if (!window.confirm("Deseja iniciar este atendimento?")) return;
    setError("");
    setNotice("");
    try {
      await apiRequest(`/appointments/${appointment.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: "IN_PROGRESS" }),
      });
      setNotice("Atendimento iniciado.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível atualizar o status.");
    }
  }

  const upcoming = appointments.filter((appointment) => appointment.status === "CONFIRMED");
  const rescheduled = appointments.filter((appointment) => appointment.status === "RESCHEDULED");
  const cancelled = appointments.filter((appointment) => appointment.status === "CANCELLED");
  const inProgress = appointments.filter((appointment) => appointment.status === "IN_PROGRESS");
  const isTherapist = session.activeClinic.role === "THERAPIST";
  const calendarDateKeys = getDateKeysInMonth(calendarMonth);
  const firstWeekday = new Date(`${calendarDateKeys[0]}T12:00:00.000Z`).getUTCDay();
  const monthLabel = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${calendarMonth}-01T12:00:00.000Z`));

  function moveCalendarMonth(offset: number) {
    const [year, month] = calendarMonth.split("-").map(Number);
    const target = new Date(Date.UTC(year, month - 1 + offset, 1));
    const targetMonth = target.toISOString().slice(0, 7);
    if (targetMonth < todayKey.slice(0, 7)) return;
    setCalendarMonth(targetMonth);
    setSelectedDateKey(null);
    setSelectedSlot(null);
  }

  function patientTherapistCard(therapist: Therapist) {
    const therapistTherapies = therapies.filter((therapy) => therapist.therapyIds?.includes(String(therapy.id)));
    const selectedTherapyForTherapist = form.therapistId === therapist.id
      ? therapies.find((therapy) => String(therapy.id) === form.therapyId)
      : undefined;
    const days = selectedTherapyForTherapist
      ? calendarDateKeys.map((dateKey) => ({
          dateKey,
          slots: availableSlots
            .filter((slot) => String(slot.therapistId) === therapist.id
              && getDateKeyInTimeZone(new Date(slot.startsAt), session.activeClinic.timezone) === dateKey)
            .map((slot) => ({
              ...slot,
              time: new Intl.DateTimeFormat("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: session.activeClinic.timezone,
              }).format(new Date(slot.startsAt)),
              shift: getTimeShift(slot.startsAt, session.activeClinic.timezone),
            })),
        }))
      : [];
    const selectedDay = days.find((day) => day.dateKey === selectedDateKey);
    const initials = therapist.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

    return (
      <article className="patient-therapist-card" key={therapist.id}>
        <div className="patient-therapist-profile">
          <div className="patient-therapist-summary">
            <div className="patient-provider-avatar">
              {therapist.photoUrl && (
                <img
                  src={therapist.photoUrl}
                  alt={`Foto de ${therapist.fullName}`}
                  onError={(event) => { event.currentTarget.hidden = true; }}
                />
              )}
              <span aria-hidden="true">{initials}</span>
            </div>
            <div className="patient-provider-copy">
              <span className="patient-profile-badge">Terapeuta da clínica</span>
              <h3>{therapist.fullName}</h3>
              <p>{therapist.professionalRegistration ? `Registro profissional ${therapist.professionalRegistration}` : "Terapeuta da clínica"}</p>
              <span className="patient-inperson-label"><span aria-hidden="true">⌂</span> Atendimento presencial</span>
            </div>
          </div>
          <div className="patient-therapy-picker">
            <label htmlFor={`patient-therapy-${therapist.id}`}>Terapia</label>
            <select
              id={`patient-therapy-${therapist.id}`}
              value={form.therapistId === therapist.id ? form.therapyId : ""}
              disabled={therapistTherapies.length === 0}
              onChange={(event) => {
                const therapyId = event.target.value;
                setForm((current) => ({
                  ...current,
                  therapistId: therapyId ? therapist.id : "",
                  therapyId,
                }));
                setAvailableSlots([]);
                setSelectedSlot(null);
                setSelectedDateKey(null);
                setError("");
                setNotice("");
              }}
            >
              <option value="">{therapistTherapies.length ? "Selecione uma terapia" : "Nenhuma terapia vinculada"}</option>
              {therapistTherapies.map((therapy) => (
                <option key={therapy.id} value={String(therapy.id)}>
                  {therapy.name} · {therapy.durationMinutes} min
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="patient-therapist-availability">
          {adminMode && !form.patientId ? (
            <p className="patient-slot-instruction">Selecione um paciente para consultar os horários disponíveis.</p>
          ) : selectedTherapyForTherapist && slotsLoading ? (
            <p className="patient-no-slots">Consultando horários livres...</p>
          ) : selectedTherapyForTherapist ? (
            <div className="patient-month-calendar">
              <div className="patient-calendar-heading">
                <div><strong>Disponibilidade</strong><span>{selectedTherapyForTherapist.name}</span></div>
                <div className="patient-calendar-month-controls">
                  <button
                    type="button"
                    aria-label="Mês anterior"
                    disabled={calendarMonth <= todayKey.slice(0, 7)}
                    onClick={() => moveCalendarMonth(-1)}
                  >‹</button>
                  <strong>{monthLabel}</strong>
                  <button type="button" aria-label="Próximo mês" onClick={() => moveCalendarMonth(1)}>›</button>
                </div>
              </div>
              <div className="patient-calendar-grid" role="grid" aria-label={`Disponibilidade em ${monthLabel}`}>
                {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((weekday) => (
                  <span className="patient-calendar-weekday" role="columnheader" key={weekday}>{weekday}</span>
                ))}
                {Array.from({ length: firstWeekday }, (_, index) => (
                  <span className="patient-calendar-empty" aria-hidden="true" key={`empty-${index}`} />
                ))}
                {days.map((day) => {
                  const shifts = [...new Set(day.slots.map((slot) => slot.shift))];
                  const selected = selectedDateKey === day.dateKey;
                  return (
                    <button
                      type="button"
                      className={`patient-calendar-day ${day.slots.length ? "patient-calendar-day-available" : ""} ${selected ? "patient-calendar-day-selected" : ""}`}
                      key={day.dateKey}
                      disabled={day.slots.length === 0}
                      aria-pressed={selected}
                      aria-label={`${formatDateKey(day.dateKey, "UTC")}${shifts.length ? `, turnos: ${shifts.join(", ")}` : ", sem horários"}`}
                      onClick={() => {
                        setSelectedDateKey(day.dateKey);
                        setSelectedSlot(null);
                      }}
                    >
                      <strong>{Number(day.dateKey.slice(-2))}</strong>
                      <small>{shifts.length ? shifts.join(" · ") : "—"}</small>
                    </button>
                  );
                })}
              </div>
              {days.every((day) => day.slots.length === 0) && (
                <p className="patient-slot-instruction">Não há horários livres neste mês para esta terapia.</p>
              )}
              {selectedDay && selectedDay.slots.length > 0 && (
                <div className="patient-selected-day-slots">
                  <strong>Horários de {formatDateKey(selectedDay.dateKey, "UTC")}</strong>
                  {(["Manhã", "Tarde", "Noite"] as const).map((shift) => {
                    const shiftSlots = selectedDay.slots.filter((slot) => slot.shift === shift);
                    return shiftSlots.length > 0 ? (
                      <div className="patient-shift-slots" key={shift}>
                        <span>{shift}</span>
                        <div>
                          {shiftSlots.map((slot) => {
                            const isSelected = selectedSlot?.startsAt === slot.startsAt
                              && selectedSlot.therapistId === therapist.id
                              && selectedSlot.therapyId === selectedTherapyForTherapist.id;
                            return (
                              <button
                                type="button"
                                className={`patient-slot-button ${isSelected ? "patient-slot-selected" : ""}`}
                                key={slot.startsAt}
                                aria-pressed={isSelected}
                                onClick={() => {
                                  setSelectedSlot({
                                    therapistId: therapist.id,
                                    therapistName: therapist.fullName,
                                    therapyId: selectedTherapyForTherapist.id,
                                    therapyName: selectedTherapyForTherapist.name,
                                    startsAt: slot.startsAt,
                                  });
                                  setError("");
                                  setNotice("");
                                }}
                              >
                                {slot.time}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null;
                  })}
                </div>
              )}
            </div>
          ) : therapistTherapies.length > 0 ? (
            <p className="patient-slot-instruction">Selecione uma terapia para consultar a disponibilidade presencial.</p>
          ) : (
            <p className="patient-slot-instruction">Este terapeuta ainda não tem terapias vinculadas.</p>
          )}
        </div>
      </article>
    );
  }

  function appointmentList(items: Appointment[], emptyMessage: string, showActions = false) {
    return items.length === 0 ? <p className="empty-state">{emptyMessage}</p> : (
      <div className="appointment-list">
        {items.map((appointment) => (
          <article className="appointment-row" key={appointment.id}>
            <div className="appointment-date"><strong>{new Intl.DateTimeFormat("pt-BR", { day: "2-digit" }).format(new Date(appointment.startsAt))}</strong><span>{new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(new Date(appointment.startsAt)).replace(".", "")}</span></div>
            <div className="appointment-main"><strong>{session.activeClinic.role === "PATIENT" && appointment.status === "IN_PROGRESS" ? <button type="button" className="patient-attendance-link" onClick={() => onOpenEncounter(appointment.id)}>{appointment.therapyName}</button> : appointment.therapyName}</strong><span className="muted">{session.activeClinic.role === "PATIENT" ? appointment.therapistName : appointment.patientName}</span></div>
            <span className="appointment-time">{formatDate(appointment.startsAt)}</span>
            <span className={`status-pill status-${appointment.status.toLowerCase()}`}>{({ CONFIRMED: "Confirmado", CANCELLED: "Cancelado", RESCHEDULED: "Remarcado", WAITING: "Aguardando", IN_PROGRESS: "Em atendimento", PAID: "Pago", ACTIVE: "Ativo", INACTIVE: "Inativo" } as Record<string, string>)[appointment.status]}</span>
            {showActions && isTherapist && appointment.status === "CONFIRMED" && (
              new Date(appointment.endsAt).getTime() <= Date.now()
                ? <button type="button" className="button button-secondary button-not-performed" disabled>Atendimento não Realizado</button>
                : <button type="button" className="button button-success" onClick={() => void markInProgress(appointment)}>Iniciar atendimento</button>
            )}
            {showActions && <button className="button button-secondary" onClick={() => setRescheduling(appointment)}>Remarcar</button>}
            {showActions && <button className="button button-danger" onClick={() => void cancel(appointment)}>Cancelar</button>}
          </article>
        ))}
      </div>
    );
  }

  return (
    <div className="page-content">
      {rescheduling && <RescheduleDialog currentStart={rescheduling.startsAt} onCancel={() => setRescheduling(null)} onConfirm={(startsAt) => {
        setRescheduling(null);
        void reschedule(rescheduling, startsAt);
      }} />}
      <div className="page-heading">
        <div>
          <p className="eyebrow">{adminMode ? "Administração da clínica" : patientView ? "Agendamento presencial" : "Organização de horários"}</p>
          <h1>{adminMode ? "Cadastro de Agenda" : patientView ? "Encontre seu terapeuta" : "Agenda"}</h1>
          <p className="muted">{adminMode ? "Escolha o paciente, o terapeuta, a terapia e um horário ainda disponível." : patientView ? "Escolha uma terapia e selecione um horário disponível." : "Agendamentos da clínica selecionada."}</p>
        </div>
      </div>
      {error && <p className="alert alert-error">{error}</p>}
      {notice && <p className="alert alert-success">{notice}</p>}
      {bookingView ? (
        <section className="panel patient-booking-panel">
          <div className={`patient-booking-toolbar ${adminMode ? "patient-booking-admin-toolbar" : ""}`}>
            <div>
              <h2>{adminMode ? "Novo agendamento" : "Agende seu atendimento"}</h2>
              <p className="muted">{adminMode ? "Os horários ocupados não estarão disponíveis para seleção." : "Escolha um terapeuta e uma terapia para consultar os horários presenciais."}</p>
            </div>
            {adminMode && (
              <label>
                Paciente
                <select
                  required
                  value={form.patientId}
                  disabled={patients.length === 0}
                  onChange={(event) => {
                    setForm((current) => ({ ...current, patientId: event.target.value }));
                    setSelectedDateKey(null);
                    setSelectedSlot(null);
                    setError("");
                    setNotice("");
                  }}
                >
                  <option value="">{patients.length ? "Selecione um paciente" : "Nenhum paciente disponível"}</option>
                  {patients.map((patient) => <option key={patient.id} value={patient.id}>{patient.fullName}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="patient-therapist-list">
            {therapies.length === 0 && <p className="empty-state">Nenhuma terapia disponível no momento.</p>}
            {therapies.length > 0 && therapists.length === 0 && <p className="empty-state">Nenhum terapeuta disponível no momento.</p>}
            {therapists.map(patientTherapistCard)}
          </div>
          {selectedSlot && (
            <div className="patient-selected-slot" role="status">
              <div>
                <strong>Horário selecionado</strong>
                <span>{selectedSlot.therapistName} · {selectedSlot.therapyName}</span>
                <span>{new Intl.DateTimeFormat("pt-BR", { dateStyle: "full", timeStyle: "short", timeZone: session.activeClinic.timezone }).format(new Date(selectedSlot.startsAt))}</span>
              </div>
              <button
                type="button"
                className="button button-primary"
                disabled={busy}
                onClick={() => void createBooking({
                  therapistId: selectedSlot.therapistId,
                  therapyId: selectedSlot.therapyId,
                  patientId: canBookForPatient ? form.patientId : "",
                  startsAt: selectedSlot.startsAt,
                })}
              >
                {busy ? "Confirmando..." : "Confirmar agendamento"}
              </button>
            </div>
          )}
        </section>
      ) : (
      <form className="panel form-panel" onSubmit={book}>
        <div className="panel-heading"><div><h2>Novo agendamento</h2><p className="muted">Horários são confirmados após validação da disponibilidade.</p></div><span className="soft-badge">Fuso: {session.activeClinic.timezone}</span></div>
        <div className="form-grid">
          <label>Paciente<select required value={form.patientId} onChange={(event) => setForm({ ...form, patientId: event.target.value })}>
            <option value="">Selecione</option>{patients.map((patient) => <option key={patient.id} value={patient.id}>{patient.fullName}</option>)}
          </select></label>
          <label>Terapeuta<select required value={form.therapistId} onChange={(event) => setForm({ ...form, therapistId: event.target.value })}>
            <option value="">Selecione</option>{therapists.map((therapist) => <option key={therapist.id} value={therapist.id}>{therapist.fullName}</option>)}
          </select></label>
          <label>Terapia<select required value={form.therapyId} onChange={(event) => setForm({ ...form, therapyId: event.target.value })}>
            <option value="">Selecione</option>{therapies.map((therapy) => <option key={therapy.id} value={therapy.id}>{therapy.name} · {therapy.durationMinutes} min</option>)}
          </select></label>
          <label>Data e horário<MaskedInput mask="datetime-local" required min={new Date().toISOString().slice(0, 16)} value={form.startsAt} onValueChange={(value) => setForm({ ...form, startsAt: value })} /></label>
        </div>
        <button className="button button-primary" disabled={busy}>{busy ? "Confirmando..." : "Confirmar agendamento"}</button>
      </form>
      )}
      <section className="panel">
        <div className="panel-heading"><div><h2>{patientView ? "Meus atendimentos confirmados" : "Atendimentos confirmados"}</h2><p className="muted">Cancelamentos pelo paciente exigem pelo menos quatro horas de antecedência.</p></div><span className="soft-badge">{upcoming.length} confirmados</span></div>
        {appointmentList(upcoming, "Nenhum atendimento confirmado.", true)}
      </section>
      <section className="panel appointment-history-panel">
        <div className="panel-heading"><div><h2>Em atendimento</h2><p className="muted">Sessões iniciadas pela equipe clínica.</p></div><span className="soft-badge">{inProgress.length}</span></div>
        {appointmentList(inProgress, "Nenhum atendimento em andamento.")}
      </section>
      <section className="panel appointment-history-panel">
        <div className="panel-heading"><div><h2>Atendimentos remarcados</h2><p className="muted">Histórico de horários que foram alterados.</p></div><span className="soft-badge">{rescheduled.length} remarcados</span></div>
        {appointmentList(rescheduled, "Nenhum atendimento remarcado.")}
      </section>
      <section className="panel appointment-history-panel">
        <div className="panel-heading"><div><h2>Atendimentos cancelados</h2><p className="muted">Histórico de atendimentos cancelados.</p></div><span className="soft-badge">{cancelled.length} cancelados</span></div>
        {appointmentList(cancelled, "Nenhum atendimento cancelado.")}
      </section>
    </div>
  );
}
