import { MaskedInput } from "../../lib/masked-input.js";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, type Session } from "../../lib/api.js";

type Specialty = { id: string; name: string };
type Profile = { id: string; fullName: string; email: string; phone: string | null; cpf: string | null; professionalRegistration: string | null; formation: string | null; photoUrl: string | null };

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

export function TherapistProfilePage({ session, onPhotoSaved }: { session: Session; onPhotoSaved?: (photoUrl: string) => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { void Promise.all([
    apiRequest<{ therapist: Profile; specialties: Specialty[] }>("/therapist-profile"),
    apiRequest<{ specialties: Specialty[] }>("/catalog"),
  ]).then(([current, catalog]) => { setProfile(current.therapist); setSelected(current.specialties.map((item) => item.id)); setSpecialties(catalog.specialties); })
    .catch((reason) => setError(reason instanceof Error ? reason.message : "Não foi possível carregar o cadastro.")); }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!profile) return; setBusy(true); setError(""); setNotice("");
    try { await apiRequest("/therapist-profile", { method: "PUT", body: JSON.stringify({ ...profile, cpf: profile.cpf ?? undefined, specialtyIds: selected }) }); setNotice("Dados cadastrais atualizados."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Não foi possível salvar."); }
    finally { setBusy(false); }
  }
  async function savePhoto() {
    if (!profile || !photoFile) return;
    setPhotoBusy(true); setError(""); setNotice("");
    try {
      const dataUrl = await readFileAsDataUrl(photoFile);
      const result = await apiRequest<{ photoUrl: string }>("/therapist-profile/photo", {
        method: "PUT",
        body: JSON.stringify({ dataUrl }),
      });
      setProfile((current) => current ? { ...current, photoUrl: result.photoUrl } : current);
      onPhotoSaved?.(result.photoUrl);
      setPhotoFile(null);
      setNotice("Foto do perfil atualizada.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Não foi possível salvar a foto."); }
    finally { setPhotoBusy(false); }
  }
  if (!profile && !error) return <div className="page-content"><p>Carregando cadastro...</p></div>;
  return <div className="page-content">
    <header className="page-heading"><div><span className="eyebrow">CADASTRO PROFISSIONAL</span><h1>Terapeuta</h1><p>Atualize sua foto, seus dados profissionais e especialidades.</p></div></header>
    {error && <div className="alert alert-error">{error}</div>}{notice && <div className="alert alert-success">{notice}</div>}
    {profile && <form className="panel form-panel" onSubmit={(event) => void save(event)}>
      <section className="therapist-photo-editor">
        <div className="therapist-photo-preview">
          <span aria-hidden="true">{profile.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
          {profile.photoUrl ? (
            <img src={profile.photoUrl} alt={`Foto de ${profile.fullName}`} onError={(event) => { event.currentTarget.hidden = true; }} />
          ) : null}
        </div>
        <div>
          <strong>Foto do perfil</strong>
          <p className="muted">PNG, JPEG ou WebP; máximo de 5 MB.</p>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.currentTarget.value = "";
              setError("");
              if (file && file.size > 5 * 1024 * 1024) {
                setPhotoFile(null);
                setError("A foto deve ter no máximo 5 MB.");
                return;
              }
              setPhotoFile(file);
            }}
          />
          {photoFile && <small>{photoFile.name}</small>}
          <button type="button" className="button button-secondary" disabled={!photoFile || photoBusy} onClick={() => void savePhoto()}>
            {photoBusy ? "Enviando foto..." : "Salvar foto"}
          </button>
        </div>
      </section>
      <div className="form-grid">
        <label>Nome completo<input required minLength={2} maxLength={120} value={profile.fullName} onChange={(event) => setProfile({ ...profile, fullName: event.target.value })} /></label>
        <label>E-mail<input required type="email" value={profile.email} onChange={(event) => setProfile({ ...profile, email: event.target.value })} /></label>
        <label>Telefone<MaskedInput mask="phone" value={profile.phone ?? ""} onValueChange={(value) => setProfile({ ...profile, phone: value })} /></label>
        <label>CPF<MaskedInput mask="cpf" value={profile.cpf ?? ""} onValueChange={(value) => setProfile({ ...profile, cpf: value })} /></label>
        <label>Registro profissional<input value={profile.professionalRegistration ?? ""} onChange={(event) => setProfile({ ...profile, professionalRegistration: event.target.value })} /></label>
        <label className="form-grid-full">Formação<input value={profile.formation ?? ""} onChange={(event) => setProfile({ ...profile, formation: event.target.value })} /></label>
      </div>
      <fieldset className="specialty-picker"><legend>Especialidades</legend><div className="checkbox-grid">{specialties.map((item) => <label className="checkbox-option" key={item.id}><input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} />{item.name}</label>)}</div>{specialties.length === 0 && <p className="muted">Cadastre especialidades no menu Cadastros → Especialidades.</p>}</fieldset>
      <div className="registration-form-actions"><button className="button button-primary" disabled={busy}>{busy ? "Salvando..." : "Salvar cadastro"}</button></div>
    </form>}
    <small className="muted">Sessão: {session.user.email}</small>
  </div>;
}
