import { digitsOnly, formatCpf, formatPhone, MaskedInput } from "../../lib/masked-input.js";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, type EncounterSummary, type Patient, type Session } from "../../lib/api.js";

interface PatientsPageProps {
  session: Session;
  selectedPatientId?: string;
  onSelectPatient: (patientId: string) => void;
  onClearSelection: () => void;
  onOpenEncounters: (patientId: string) => void;
  onOpenEncounter: (appointmentId: string) => void;
  onPhotoSaved?: (photoUrl: string) => void;
  title?: string;
}

const emptyForm = { fullName: "", email: "", phone: "", password: "", birthDate: "", cpf: "" };
const emptyUpdateForm = { fullName: "", email: "", phone: "", birthDate: "", cpf: "" };

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("Não foi possível ler a foto selecionada."));
    reader.onerror = () => reject(reader.error ?? new Error("Não foi possível ler a foto selecionada."));
    reader.readAsDataURL(file);
  });
}

function displayPhone(value: string | null | undefined) {
  return value ? formatPhone(value) : "—";
}

function formatBirthDate(value: string | null | undefined) {
  const datePart = value?.slice(0, 10);
  if (!datePart) return "—";
  const date = new Date(`${datePart}T12:00:00`);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR").format(date);
}

export function PatientsPage({ session, selectedPatientId, onSelectPatient, onClearSelection, onOpenEncounters, onOpenEncounter, onPhotoSaved, title }: PatientsPageProps) {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [patientEncounters, setPatientEncounters] = useState<EncounterSummary[]>([]);
  const [encountersLoading, setEncountersLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [showForm, setShowForm] = useState(false);
  const [updateForm, setUpdateForm] = useState(emptyUpdateForm);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [photoLoadError, setPhotoLoadError] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const canManage = session.activeClinic.role !== "PATIENT";
  const selectedPatient = patients.find((patient) => patient.id === selectedPatientId);

  useEffect(() => {
    if (!photoFile) {
      setPhotoPreview(null);
      return;
    }
    const previewUrl = URL.createObjectURL(photoFile);
    setPhotoPreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [photoFile]);

  useEffect(() => {
    setPhotoFile(null);
    setPhotoLoadError(false);
  }, [selectedPatientId]);

  async function loadPatients(searchTerm = search) {
    const query = searchTerm ? `?search=${encodeURIComponent(searchTerm)}` : "";
    const result = await apiRequest<{ patients: Patient[] }>(`/patients${query}`);
    setPatients(result.patients.map((patient) => ({ ...patient, id: String(patient.id) })));
  }

  useEffect(() => {
    loadPatients().catch((reason: Error) => setError(reason.message));
  }, []);

  useEffect(() => {
    if (!selectedPatientId || !canManage) { setPatientEncounters([]); return; }
    let active = true; setEncountersLoading(true);
    apiRequest<{ encounters: EncounterSummary[] }>("/encounters")
      .then(({ encounters }) => { if (active) setPatientEncounters(encounters.filter((item) => String(item.patientId) === String(selectedPatientId))); })
      .catch((reason: Error) => { if (active) setError(reason.message); })
      .finally(() => { if (active) setEncountersLoading(false); });
    return () => { active = false; };
  }, [selectedPatientId, canManage]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    try {
      const created = await apiRequest<{ id: string }>("/patients", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          phone: digitsOnly(form.phone) || undefined,
          birthDate: form.birthDate || undefined,
          cpf: digitsOnly(form.cpf) || undefined,
        }),
      });
      if (photoFile) {
        const dataUrl = await readFileAsDataUrl(photoFile);
        await apiRequest(`/patients/${created.id}/photo`, { method: "PUT", body: JSON.stringify({ dataUrl }) });
      }
      setForm(emptyForm);
      setPhotoFile(null);
      setShowForm(false);
      setSuccess("Cadastro de paciente criado.");
      await loadPatients();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível cadastrar o paciente.");
    }
  }

  async function submitUpdateRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    try {
      await apiRequest("/patients/update-requests", {
        method: "POST",
        body: JSON.stringify({
          fullName: updateForm.fullName || undefined,
          email: updateForm.email || undefined,
          phone: digitsOnly(updateForm.phone) || undefined,
          birthDate: updateForm.birthDate || undefined,
          cpf: digitsOnly(updateForm.cpf) || undefined,
        }),
      });
      setUpdateForm(emptyUpdateForm);
      setSuccess("Cadastro atualizado.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível enviar a solicitação.");
    }
  }

  async function savePatientPhoto() {
    if (!photoFile) return;
    setPhotoSaving(true);
    setError("");
    setSuccess("");
    try {
      const dataUrl = await readFileAsDataUrl(photoFile);
      const photoPath = canManage && selectedPatient ? `/patients/${selectedPatient.id}/photo` : "/patients/me/photo";
      const result = await apiRequest<{ photoUrl: string }>(photoPath, {
        method: "PUT",
        body: JSON.stringify({ dataUrl }),
      });
      setPhotoLoadError(false);
      setPatients((current) => current.map((patient, index) =>
        canManage && selectedPatient ? patient.id === selectedPatient.id ? { ...patient, photoUrl: result.photoUrl } : patient : index === 0 ? { ...patient, photoUrl: result.photoUrl } : patient,
      ));
      if (!canManage) onPhotoSaved?.(result.photoUrl);
      setPhotoFile(null);
      setSuccess("Foto do cadastro atualizada.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível salvar a foto.");
    } finally {
      setPhotoSaving(false);
    }
  }

  return (
    <div className="page-content">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Relacionamento clínico</p>
          <h1>{title ?? (canManage ? "Pacientes" : "Meu cadastro")}</h1>
          <p className="muted">Dados pessoais e vínculos na clínica selecionada.</p>
        </div>
        {canManage && (
          <button className="button button-primary" onClick={() => setShowForm(!showForm)}>
            {showForm ? "Fechar cadastro" : "+ Novo paciente"}
          </button>
        )}
      </div>
      {error && <p className="alert alert-error">{error}</p>}
      {success && <p className="alert alert-success">{success}</p>}
      {selectedPatient && (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Ficha do paciente</p>
              <h2>{selectedPatient.fullName}</h2>
            </div>
            <button className="button button-quiet" onClick={onClearSelection}>Voltar à lista</button>
          </div>
          {canManage && <section className="therapist-photo-editor">
            <div className="therapist-photo-preview"><span aria-hidden="true">{selectedPatient.fullName.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()}</span>{(photoPreview ?? selectedPatient.photoUrl) && <img src={photoPreview ?? selectedPatient.photoUrl ?? ""} alt={`Foto de ${selectedPatient.fullName}`} onError={() => setPhotoLoadError(true)} />}</div>
            <div><strong>Foto do paciente</strong><p className="muted">PNG, JPEG ou WebP; máximo de 5 MB.</p>{photoLoadError && <p className="field-hint">Não foi possível carregar a foto salva.</p>}
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0] ?? null; event.currentTarget.value = ""; setPhotoLoadError(false); if (file && file.size > 5 * 1024 * 1024) { setPhotoFile(null); setError("A foto deve ter no máximo 5 MB."); return; } if (file && !["image/png", "image/jpeg", "image/webp"].includes(file.type)) { setPhotoFile(null); setError("Selecione uma imagem PNG, JPEG ou WebP."); return; } setPhotoFile(file); }} />
              {photoFile && <small>{photoFile.name}</small>}<button type="button" className="button button-secondary" disabled={!photoFile || photoSaving} onClick={() => void savePatientPhoto()}>{photoSaving ? "Enviando foto..." : "Salvar foto"}</button>
            </div>
          </section>}
          <div className="form-grid">
            <div><span className="field-hint">E-mail</span><p>{selectedPatient.email}</p></div>
            <div><span className="field-hint">Telefone</span><p>{displayPhone(selectedPatient.phone)}</p></div>
            <div><span className="field-hint">CPF</span><p>{selectedPatient.cpf ? formatCpf(selectedPatient.cpf) : "—"}</p></div>
            <div><span className="field-hint">Nascimento</span><p>{formatBirthDate(selectedPatient.birthDate)}</p></div>
            <div><span className="field-hint">Último atendimento</span><p>{selectedPatient.lastAppointmentAt ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(selectedPatient.lastAppointmentAt)) : "Nenhum atendimento"}</p></div>
          </div>
          {canManage && <button className="button button-secondary" onClick={() => onOpenEncounters(selectedPatient.id)}>Ver atendimentos</button>}
        </section>
      )}
      {canManage && selectedPatient && <section className="panel patient-encounters-panel" id="patient-encounters">
        <div className="panel-heading"><div><h2>Atendimentos de {selectedPatient.fullName}</h2><p className="muted">Histórico e próximos atendimentos deste paciente.</p></div><span className="soft-badge">{patientEncounters.length} {patientEncounters.length === 1 ? "atendimento" : "atendimentos"}</span></div>
        {encountersLoading ? <p className="empty-state">Carregando atendimentos...</p> : patientEncounters.length === 0 ? <p className="empty-state">Nenhum atendimento encontrado para este paciente.</p> : <div className="patient-encounter-list">{patientEncounters.map((item) => <article className="patient-encounter-row" key={item.appointmentId}>
          <div className="appointment-date"><strong>{new Intl.DateTimeFormat("pt-BR", { day: "2-digit" }).format(new Date(item.startsAt))}</strong><span>{new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(new Date(item.startsAt)).replace(".", "")}</span></div>
          <div className="patient-encounter-main"><strong><button type="button" className="patient-attendance-link" onClick={() => onOpenEncounter(item.appointmentId)}>{item.therapyName}</button></strong><span>{new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.startsAt))}</span><small>Terapeuta: {item.therapistName}</small></div>
          <span className={`status-pill status-${item.appointmentStatus.toLowerCase()}`}>{item.appointmentStatus === "IN_PROGRESS" ? "Em atendimento" : item.appointmentStatus === "CONFIRMED" ? "Confirmado" : item.appointmentStatus === "CANCELLED" ? "Cancelado" : item.appointmentStatus === "RESCHEDULED" ? "Remarcado" : item.appointmentStatus}</span>
          <button type="button" className="button button-secondary" onClick={() => onOpenEncounter(item.appointmentId)}>Acessar atendimento</button>
        </article>)}</div>}
      </section>}
      {!canManage ? (
        <section className="panel profile-update-panel">
          <div className="panel-heading">
            <div>
              <h2>Atualização cadastral</h2>
              <p className="muted">Confira seus dados e informe ao terapeuta o que precisa ser alterado.</p>
            </div>
          </div>
          <form onSubmit={submitUpdateRequest}>
            <p className="field-hint">Os dados atuais são somente leitura. Preencha apenas os campos que deseja solicitar.</p>
            {!patients[0] && <p className="field-hint">Nome e e-mail exibidos abaixo vêm da sua conta; os demais dados atuais não estão disponíveis.</p>}
            <section className="therapist-photo-editor">
              <div className="therapist-photo-preview">
                <span aria-hidden="true">{(patients[0]?.fullName ?? session.user.fullName).split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()}</span>
                {(photoPreview ?? patients[0]?.photoUrl) && (
                  <img
                    src={photoPreview ?? patients[0]?.photoUrl ?? ""}
                    alt={`Foto de ${patients[0]?.fullName ?? session.user.fullName}`}
                    onLoad={() => setPhotoLoadError(false)}
                    onError={() => setPhotoLoadError(true)}
                  />
                )}
              </div>
              <div>
                <strong>Foto do perfil</strong>
                <p className="muted">PNG, JPEG ou WebP; máximo de 5 MB.</p>
                {!photoPreview && !patients[0]?.photoUrl && <p className="field-hint">Nenhuma foto está salva neste cadastro. Selecione e salve uma imagem.</p>}
                {photoLoadError && <p className="field-hint">Não foi possível carregar a foto salva. Selecione uma nova imagem para substituí-la.</p>}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.currentTarget.value = "";
                    setError("");
                    setPhotoLoadError(false);
                    if (file && file.size > 5 * 1024 * 1024) {
                      setPhotoFile(null);
                      setError("A foto deve ter no máximo 5 MB.");
                      return;
                    }
                    if (file && !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
                      setPhotoFile(null);
                      setError("Selecione uma imagem PNG, JPEG ou WebP.");
                      return;
                    }
                    setPhotoFile(file);
                  }}
                />
                {photoFile && <small>{photoFile.name}</small>}
                <button type="button" className="button button-secondary" disabled={!photoFile || photoSaving} onClick={() => void savePatientPhoto()}>
                  {photoSaving ? "Enviando foto..." : "Salvar foto"}
                </button>
              </div>
            </section>
            <div className="profile-update-grid">
              <div className="profile-update-heading"><strong>Dados atuais</strong><strong>Nova informação</strong></div>
              <div className="profile-update-row"><label>Nome completo<input readOnly value={patients[0]?.fullName ?? session.user.fullName} /></label><label>Nome completo<input value={updateForm.fullName} onChange={(event) => setUpdateForm({ ...updateForm, fullName: event.target.value })} placeholder="Informe o novo nome" /></label></div>
              <div className="profile-update-row"><label>E-mail<input readOnly value={patients[0]?.email ?? session.user.email} /></label><label>E-mail<input type="email" value={updateForm.email} onChange={(event) => setUpdateForm({ ...updateForm, email: event.target.value })} placeholder="Informe o novo e-mail" /></label></div>
              <div className="profile-update-row"><label>Telefone<input readOnly value={displayPhone(patients[0]?.phone)} /></label><label>Telefone<MaskedInput mask="phone" value={updateForm.phone} onValueChange={(value) => setUpdateForm({ ...updateForm, phone: value })} /></label></div>
              <div className="profile-update-row"><label>CPF<input readOnly value={patients[0]?.cpf ? formatCpf(patients[0].cpf) : ""} /></label><label>CPF<MaskedInput mask="cpf" value={updateForm.cpf} onValueChange={(value) => setUpdateForm({ ...updateForm, cpf: value })} /></label></div>
              <div className="profile-update-row"><label>Data de nascimento<input readOnly value={formatBirthDate(patients[0]?.birthDate)} /></label><label>Data de nascimento<MaskedInput mask="date" value={updateForm.birthDate} onValueChange={(value) => setUpdateForm({ ...updateForm, birthDate: value })} /></label></div>
            </div>
            <div className="encounter-form-actions"><button className="button button-primary">Salvar alterações</button></div>
          </form>
        </section>
      ) : canManage && showForm ? (
        <form className="panel form-panel" onSubmit={submit}>
          <h2>Novo paciente</h2>
          <p className="muted">A conta será vinculada somente a esta clínica. Compartilhe a senha inicial com segurança.</p>
          <div className="form-grid">
            <div className="patient-new-photo form-grid-full">
              <div className="therapist-photo-preview">
                <span aria-hidden="true">{form.fullName.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase() || "?"}</span>
                {photoPreview && <img src={photoPreview} alt="Prévia da foto do paciente" />}
              </div>
              <label>Foto do paciente (opcional)
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  event.currentTarget.value = "";
                  setError("");
                  if (file && file.size > 5 * 1024 * 1024) { setPhotoFile(null); setError("A foto deve ter no máximo 5 MB."); return; }
                  if (file && !["image/png", "image/jpeg", "image/webp"].includes(file.type)) { setPhotoFile(null); setError("Selecione uma imagem PNG, JPEG ou WebP."); return; }
                  setPhotoFile(file);
                }} />
                <small>PNG, JPEG ou WebP; máximo de 5 MB.</small>
              </label>
            </div>
            <label>Nome completo<input required minLength={2} value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></label>
            <label>E-mail<input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
            <label>Telefone<MaskedInput mask="phone" value={form.phone} onValueChange={(value) => setForm({ ...form, phone: value })} /></label>
            <label>Nascimento<MaskedInput mask="date" value={form.birthDate} onValueChange={(value) => setForm({ ...form, birthDate: value })} /></label>
            <label>CPF<MaskedInput mask="cpf" value={form.cpf} onValueChange={(value) => setForm({ ...form, cpf: value })} /></label>
            <label>Senha inicial<input required type="password" minLength={10} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /></label>
          </div>
          <button className="button button-primary">Salvar paciente</button>
        </form>
      ) : null}
      {canManage && !selectedPatient && <section className="panel">
        <div className="panel-heading">
          <div><h2>{patients.length} {patients.length === 1 ? "paciente" : "pacientes"}</h2><p className="muted">Cadastros ativos desta clínica.</p></div>
          {canManage && <input className="search-input" placeholder="Buscar paciente..." value={search} onChange={(event) => { setSearch(event.target.value); loadPatients(event.target.value).catch((reason: Error) => setError(reason.message)); }} />}
        </div>
        {patients.length === 0 ? (
          <p className="empty-state">Nenhum cadastro para exibir.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Paciente</th><th>E-mail</th><th>Telefone</th><th>Último atendimento</th></tr></thead>
              <tbody>
                {patients.map((patient) => (
                  <tr key={patient.id}>
                    <td><button className="patient-attendance-link" onClick={() => onSelectPatient(patient.id)}><span className="person-cell"><span className="avatar">{patient.fullName.charAt(0)}{patient.photoUrl && <img src={patient.photoUrl} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span><strong>{patient.fullName}</strong></span></button></td>
                    <td>{patient.email}</td><td>{displayPhone(patient.phone)}</td>
                    <td>{patient.lastAppointmentAt ? <button className="patient-attendance-link" onClick={() => onOpenEncounters(patient.id)}>{new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(patient.lastAppointmentAt))}</button> : <span className="muted">Nenhum atendimento</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>}
    </div>
  );
}
