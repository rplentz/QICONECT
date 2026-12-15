import { useEffect, useState } from "react";
import { ApiError, apiRequest, type Session } from "../../lib/api.js";

interface DashboardData {
  counts: { patients: number; appointmentsToday: number };
  therapistStats: {
    period: string;
    scheduled: number;
    rescheduled: number;
    inProgress: number;
    cancelled: number;
    finished: number;
    monthlyAverage: number;
    averageMonths: number;
    topTherapies: Array<{ therapyId: string; therapyName: string; appointments: number }>;
  } | null;
  lastEncounter: LastEncounter | null;
  patientAttendances: PatientAttendance[];
  patientAttendanceCount: number;
  patientTherapies: Array<{ therapyId: string; therapyName: string; lastAttendedAt: string }>;
  nextPatientAppointment: { id: string; startsAt: string; therapyName: string } | null;
  adminOverview: {
    activeTherapists: number;
    distinctTherapies: number;
    diagnosisCount: number;
    monthlyAttendances: Array<{ month: string; label: string; appointments: number }>;
    therapists: Array<{ id: string; fullName: string; email: string; phone: string | null; photoUrl: string | null }>;
    patients: Array<{ id: string; fullName: string; email: string; phone: string | null; photoUrl: string | null }>;
  } | null;
  recentPatients: TherapistRecentPatient[];
}

interface LastEncounter {
  id: string;
  appointmentId: string | null;
  attendedAt: string;
  therapyId: string;
  therapyName: string;
}

interface PatientAttendance {
  encounterId: string;
  appointmentId: string | null;
  attendedAt: string;
  therapyId: string;
  therapyName: string;
}

interface TherapistRecentPatient {
  id: string;
  fullName: string;
  encounterId: string;
  attendedAt: string;
  therapyId: string;
  therapyName: string;
}

function formatEncounterDate(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "medium",
    timeZone: timezone,
  }).format(new Date(value));
}

interface DashboardPageProps {
  session: Session;
  onOpenPatientEncounters: (patientId: string) => void;
  onOpenEncounter: (appointmentId: string) => void;
  onOpenRegistration: (resource: "therapist" | "patient") => void;
}

function clinicDate(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function formatAppointmentDate(value: string, timezone: string): { day: string; month: string; full: string } {
  const date = new Date(value);
  return {
    day: new Intl.DateTimeFormat("pt-BR", { day: "2-digit", timeZone: timezone }).format(date),
    month: new Intl.DateTimeFormat("pt-BR", { month: "short", timeZone: timezone }).format(date).replace(".", ""),
    full: new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "full",
      timeStyle: "short",
      timeZone: timezone,
    }).format(date),
  };
}

function errorMessage(reason: unknown): string {
  return reason instanceof ApiError || reason instanceof Error
    ? reason.message
    : "Não foi possível carregar as informações da agenda.";
}

export function DashboardPage({ session, onOpenPatientEncounters, onOpenEncounter, onOpenRegistration }: DashboardPageProps) {
  const [data, setData] = useState<DashboardData>();
  const [loadingAppointments, setLoadingAppointments] = useState(true);
  const [error, setError] = useState("");
  const isPatient = session.activeClinic.role === "PATIENT";
  const isTherapist = session.activeClinic.role === "THERAPIST";
  const isAdmin = session.activeClinic.role === "CLINIC_ADMIN";

  useEffect(() => {
    let active = true;
    setLoadingAppointments(true);
    setError("");
    apiRequest<DashboardData>(`/dashboard?date=${encodeURIComponent(clinicDate(session.activeClinic.timezone))}`)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoadingAppointments(false);
      });
    return () => { active = false; };
  }, [session.activeClinic.id, session.activeClinic.timezone]);

  const lastEncounter = data?.lastEncounter;

  return (
    <div className={`page-content dashboard-page${isAdmin ? " dashboard-page-admin" : ""}`}>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Visão geral</p>
          <h1>Olá, {session.user.fullName.split(" ")[0]}</h1>
          <p className="muted">Acompanhe a rotina da {session.activeClinic.name}.</p>
        </div>
      </div>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <div className={`stat-grid ${isPatient ? "dashboard-patient-summary-grid" : ""} ${isAdmin ? "dashboard-admin-summary-grid" : ""}`}>
        <article className="stat-card">
          <span className="stat-icon">◷</span>
          <span className="stat-label">{isPatient ? "Atendimentos realizados" : "Atendimentos de hoje"}</span>
          <strong>{isPatient ? data?.patientAttendanceCount ?? "—" : data?.counts.appointmentsToday ?? "—"}</strong>
          {!isAdmin && <span className="stat-footnote">{isPatient ? "Total de atendimentos" : "Na clínica selecionada"}</span>}
        </article>
        {isAdmin ? <article className="stat-card dashboard-admin-monthly-summary">
          <span className="stat-icon">◷</span>
          <span className="stat-label">Atendimentos nos últimos 3 meses</span>
          <div className="dashboard-month-counts">{data?.adminOverview?.monthlyAttendances.map((item) => <div key={item.month}><span>{item.label}</span><strong>{item.appointments}</strong></div>)}</div>
        </article> : <article className={`stat-card ${isTherapist ? "dashboard-patients-card" : ""}`}>
          <span className="stat-icon">{isPatient ? "◷" : "♡"}</span>
          <span className="stat-label">{isPatient ? "Último Atendimento" : "Pacientes ativos"}</span>
          {isPatient ? (
            lastEncounter ? (
              <>
                <button
                  type="button"
                  className="dashboard-last-encounter-link"
                  onClick={() => lastEncounter.appointmentId && onOpenEncounter(lastEncounter.appointmentId)}
                  disabled={!lastEncounter.appointmentId}
                >
                  {formatEncounterDate(lastEncounter.attendedAt, session.activeClinic.timezone)}
                </button>
                <span className="stat-footnote">{lastEncounter.therapyName}</span>
              </>
            ) : (
              <span className="stat-footnote">Nenhum atendimento registrado</span>
            )
          ) : isTherapist ? (
            data?.recentPatients.length ? (
              <div className="dashboard-recent-patients">
                {data.recentPatients.map((patient) => (
                  <button
                    key={patient.id}
                    type="button"
                    className="dashboard-recent-patient-link"
                    onClick={() => onOpenPatientEncounters(patient.id)}
                  >
                    {patient.fullName}
                  </button>
                ))}
              </div>
            ) : (
              <span className="stat-footnote">Nenhum paciente com atendimento recente</span>
            )
          ) : <strong>{data?.counts.patients ?? "—"}</strong>}
        </article>}
        {isPatient && <article className="stat-card dashboard-patient-next-card">
          <span className="stat-icon">◷</span>
          <span className="stat-label">Próximo agendamento</span>
          {data?.nextPatientAppointment ? <>
            <button type="button" className="dashboard-last-encounter-link" onClick={() => onOpenEncounter(data.nextPatientAppointment!.id)}>
              {formatAppointmentDate(data.nextPatientAppointment.startsAt, session.activeClinic.timezone).full}
            </button>
            <span className="stat-footnote">{data.nextPatientAppointment.therapyName}</span>
          </> : <span className="stat-footnote">Nenhum agendamento futuro</span>}
        </article>}
      </div>
      {isAdmin && data?.adminOverview && <section className="dashboard-admin-overview">
        <div className="dashboard-admin-metrics">
          <article className="dashboard-metric-card"><span>Terapeutas ativos</span><strong>{data.adminOverview.activeTherapists}</strong></article>
          <article className="dashboard-metric-card"><span>Terapias disponíveis</span><strong>{data.adminOverview.distinctTherapies}</strong></article>
          <article className="dashboard-metric-card"><span>Diagnósticos realizados</span><strong>{data.adminOverview.diagnosisCount}</strong></article>
          <article className="dashboard-metric-card"><span>Pacientes ativos</span><strong>{data.counts.patients}</strong></article>
        </div>
      </section>}
      {isPatient && <section className="panel dashboard-patient-therapies">
        <div className="panel-heading"><div><h2>Terapias realizadas</h2><p className="muted">Terapias registradas nos seus atendimentos.</p></div><span className="soft-badge">{data?.patientTherapies.length ?? 0} terapias</span></div>
        {!data && loadingAppointments ? <p className="empty-state">Carregando terapias...</p> : !data || data.patientTherapies.length === 0 ? <p className="empty-state">Nenhuma terapia realizada.</p> : <div className="dashboard-patient-therapy-list">{data.patientTherapies.map((therapy) => <span className="dashboard-patient-therapy-chip" key={therapy.therapyId}>{therapy.therapyName}</span>)}</div>}
      </section>}
      {isPatient && (
        <section className="panel dashboard-patient-attendances">
          <div className="panel-heading">
            <div>
              <h2>Histórico de atendimentos</h2>
              <p className="muted">Terapias e datas dos seus atendimentos, do mais recente ao mais antigo.</p>
            </div>
            {data && <span className="soft-badge">{data.patientAttendances.length} atendimentos</span>}
          </div>
          {!data && loadingAppointments ? (
            <p className="empty-state">Carregando atendimentos...</p>
          ) : !data ? null : data.patientAttendances.length === 0 ? (
            <p className="empty-state">Nenhum atendimento registrado.</p>
          ) : (
            <div className="dashboard-patient-attendance-list">
              {data.patientAttendances.map((attendance) => {
                const date = formatEncounterDate(attendance.attendedAt, session.activeClinic.timezone);
                const appointmentId = attendance.appointmentId;
                return (
                  <article className="dashboard-patient-attendance-row" key={attendance.encounterId}>
                    {appointmentId ? (
                      <button
                        type="button"
                        className="dashboard-patient-attendance-date"
                        aria-label={`Acessar atendimento de ${attendance.therapyName} em ${date}`}
                        onClick={() => onOpenEncounter(appointmentId)}
                      >
                        {date}
                      </button>
                    ) : (
                      <span className="dashboard-patient-attendance-date dashboard-patient-attendance-date-unavailable">
                        {date}
                      </span>
                    )}
                    {appointmentId ? (
                      <button
                        type="button"
                        className="dashboard-patient-attendance-therapy dashboard-patient-attendance-therapy-link"
                        onClick={() => onOpenEncounter(appointmentId)}
                      >
                        {attendance.therapyName}
                      </button>
                    ) : (
                      <span className="dashboard-patient-attendance-therapy">{attendance.therapyName}</span>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
      {isTherapist && data?.therapistStats && <section className="dashboard-therapist-insights">
        <div className="panel-heading dashboard-insights-heading"><div><h2>Indicadores de atendimentos</h2><p className="muted">Resumo dos últimos três meses e demanda de terapias no ano.</p></div><span className="soft-badge">{data.therapistStats.period}</span></div>
        <div className="dashboard-metric-grid">
          <article className="dashboard-metric-card"><span>Atendimentos agendados</span><strong>{data.therapistStats.scheduled}</strong><small>Últimos três meses</small></article>
          <article className="dashboard-metric-card"><span>Atendimentos remarcados</span><strong>{data.therapistStats.rescheduled}</strong><small>Últimos três meses</small></article>
          <article className="dashboard-metric-card"><span>Em atendimento</span><strong>{data.therapistStats.inProgress}</strong><small>Últimos três meses</small></article>
          <article className="dashboard-metric-card"><span>Cancelados</span><strong>{data.therapistStats.cancelled}</strong><small>Últimos três meses</small></article>
          <article className="dashboard-metric-card"><span>Finalizados</span><strong>{data.therapistStats.finished}</strong><small>Últimos três meses</small></article>
        </div>
        <div className="dashboard-insights-detail-grid">
          <article className="dashboard-insight-panel"><span className="eyebrow">MÉDIA MENSAL</span><strong className="dashboard-average-value">{data.therapistStats.monthlyAverage}</strong><p className="muted">Atendimentos iniciados por mês, em média, neste ano ({data.therapistStats.averageMonths} {data.therapistStats.averageMonths === 1 ? "mês" : "meses"}).</p></article>
          <article className="dashboard-insight-panel"><div className="panel-heading"><div><h3>Terapias mais solicitadas</h3><p className="muted">Agendamentos não cancelados no ano</p></div></div>
            {data.therapistStats.topTherapies.length === 0 ? <p className="empty-state">Nenhum agendamento neste ano.</p> : <ol className="dashboard-therapy-ranking">{data.therapistStats.topTherapies.map((therapy,index) => <li key={therapy.therapyId}><span className="dashboard-ranking-position">{index + 1}</span><span className="dashboard-ranking-name">{therapy.therapyName}<i><b style={{ width: `${Math.max(8, therapy.appointments / data.therapistStats!.topTherapies[0].appointments * 100)}%` }} /></i></span><strong>{therapy.appointments}</strong></li>)}</ol>}
          </article>
        </div>
      </section>}
      {isAdmin && data?.adminOverview && <section className="dashboard-admin-directories">
        <section className="panel">
          <div className="panel-heading"><div><h2>Terapeutas ativos</h2><p className="muted">Contatos e cadastros dos terapeutas da clínica.</p></div><span className="soft-badge">{data.adminOverview.therapists.length}</span></div>
          {data.adminOverview.therapists.length === 0 ? <p className="empty-state">Nenhum terapeuta ativo.</p> : <div className="dashboard-directory-list">{data.adminOverview.therapists.map((therapist) => <article className="dashboard-directory-row" key={therapist.id}>
            <span className="dashboard-directory-avatar"><span>{therapist.fullName.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()}</span>{therapist.photoUrl && <img src={therapist.photoUrl} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span>
            <div className="dashboard-directory-contact"><button type="button" className="dashboard-directory-link" onClick={() => onOpenRegistration("therapist")}>{therapist.fullName}</button><span>{therapist.phone ?? "Telefone não cadastrado"}</span><a href={`mailto:${therapist.email}`}>{therapist.email}</a></div>
          </article>)}</div>}
        </section>
        <section className="panel">
          <div className="panel-heading"><div><h2>Pacientes ativos</h2><p className="muted">Contatos e cadastros dos pacientes da clínica.</p></div><span className="soft-badge">{data.adminOverview.patients.length}</span></div>
          {data.adminOverview.patients.length === 0 ? <p className="empty-state">Nenhum paciente ativo.</p> : <div className="dashboard-directory-list">{data.adminOverview.patients.map((patient) => <article className="dashboard-directory-row" key={patient.id}>
            <span className="dashboard-directory-avatar"><span>{patient.fullName.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()}</span>{patient.photoUrl && <img src={patient.photoUrl} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span>
            <div className="dashboard-directory-contact"><button type="button" className="dashboard-directory-link" onClick={() => onOpenRegistration("patient")}>{patient.fullName}</button><span>{patient.phone ?? "Telefone não cadastrado"}</span><a href={`mailto:${patient.email}`}>{patient.email}</a></div>
          </article>)}</div>}
        </section>
      </section>}
      <div className="notice-card">
        <span className="notice-icon">✦</span>
        <div>
          <strong>Seus dados, com cuidado</strong>
          <p>As informações são exibidas de acordo com seu vínculo e perfil nesta clínica.</p>
        </div>
      </div>
    </div>
  );
}
