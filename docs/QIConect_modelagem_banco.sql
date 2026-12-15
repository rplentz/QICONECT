-- QIConect - Modelo relacional consolidado (MariaDB/InnoDB)
--
-- Referência da estrutura completa do banco: tabelas, chaves primárias,
-- restrições UNIQUE, chaves estrangeiras e índices secundários.
-- Os relacionamentos estão declarados como FOREIGN KEY em cada tabela;
-- o DBeaver pode usá-los para gerar o diagrama ER.
--
-- Esta versão consolidada inclui USUARIO.telefone e USUARIO.foto_caminho.
-- A carga inicial do catálogo de STATUS é feita pelo seed da aplicação;
-- o status Finalizado corresponde ao id 9.
--CREATE DATABASE IF NOT EXISTS qiconect
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_bin;

USE qiconect;

CREATE TABLE STATUS (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nome VARCHAR(191) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE PERFIL (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nome VARCHAR(191) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE CLINICA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nome LONGTEXT NOT NULL,
  cnpj LONGTEXT,
  email LONGTEXT,
  telefone LONGTEXT,
  endereco LONGTEXT,
  status BIGINT,
  dt_registro DATETIME(6),
  dt_atualizacao DATETIME(6),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE USUARIO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nome LONGTEXT NOT NULL,
  email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL UNIQUE,
  telefone LONGTEXT,
  senha LONGTEXT NOT NULL,
  foto_caminho LONGTEXT,
  perfil BIGINT,
  dt_ult_acesso DATETIME(6),
  dt_registro DATETIME(6),
  dt_atualizacao DATETIME(6),
  FOREIGN KEY (perfil) REFERENCES PERFIL(id)
) ENGINE=InnoDB;

CREATE TABLE USUARIO_CLINICA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  usuario_id BIGINT NOT NULL,
  perfil_id BIGINT NOT NULL,
  clinica_id BIGINT NOT NULL,
  status BIGINT NOT NULL,
  UNIQUE (usuario_id, clinica_id),
  FOREIGN KEY (usuario_id) REFERENCES USUARIO(id),
  FOREIGN KEY (perfil_id) REFERENCES PERFIL(id),
  FOREIGN KEY (clinica_id) REFERENCES CLINICA(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE PACIENTE (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  usuario_id BIGINT NOT NULL UNIQUE,
  clinica_id BIGINT NOT NULL,
  cpf LONGTEXT,
  dt_nasc DATETIME(6),
  telefone LONGTEXT,
  sexo LONGTEXT,
  endereco LONGTEXT,
  Signo LONGTEXT,
  FOREIGN KEY (usuario_id) REFERENCES USUARIO(id),
  FOREIGN KEY (clinica_id) REFERENCES CLINICA(id)
) ENGINE=InnoDB;

CREATE TABLE TERAPEUTA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  usuario_id BIGINT NOT NULL UNIQUE,
  cpf LONGTEXT,
  registro_prof LONGTEXT,
  formacao LONGTEXT,
  FOREIGN KEY (usuario_id) REFERENCES USUARIO(id)
) ENGINE=InnoDB;

CREATE TABLE TERAPEUTA_DISPONIBILIDADE (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  usuario_id BIGINT NOT NULL,
  clinica_id BIGINT NOT NULL,
  dia_semana BIGINT NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
  hr_ini TIME NOT NULL,
  hr_fim TIME NOT NULL,
  CHECK (hr_ini < hr_fim),
  FOREIGN KEY (usuario_id) REFERENCES USUARIO(id),
  FOREIGN KEY (clinica_id) REFERENCES CLINICA(id)
) ENGINE=InnoDB;

CREATE TABLE ESPECIALIDADE (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nome LONGTEXT NOT NULL,
  descricao LONGTEXT,
  status BIGINT,
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE TERAPEUTA_ESPECIALIDADE (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  terapeuta_id BIGINT NOT NULL,
  especialidade_id BIGINT NOT NULL,
  clinica_id BIGINT NOT NULL,
  status BIGINT NOT NULL DEFAULT 1,
  UNIQUE (terapeuta_id, especialidade_id, clinica_id),
  FOREIGN KEY (terapeuta_id) REFERENCES TERAPEUTA(id),
  FOREIGN KEY (especialidade_id) REFERENCES ESPECIALIDADE(id),
  FOREIGN KEY (clinica_id) REFERENCES CLINICA(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE TERAPIA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  especialidade_id BIGINT NOT NULL,
  nome LONGTEXT NOT NULL,
  descricao LONGTEXT,
  duracao_min BIGINT NOT NULL,
  status BIGINT,
  FOREIGN KEY (especialidade_id) REFERENCES ESPECIALIDADE(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE DIAGNOSTICO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  terapeuta_id BIGINT NOT NULL,
  paciente_id BIGINT NOT NULL,
  descricao LONGTEXT NOT NULL,
  dt_diagnostico LONGTEXT,
  FOREIGN KEY (terapeuta_id) REFERENCES TERAPEUTA(id),
  FOREIGN KEY (paciente_id) REFERENCES PACIENTE(id)
) ENGINE=InnoDB;

CREATE TABLE PROTOCOLO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  terapeuta_id BIGINT NOT NULL,
  diagnostico_id BIGINT,
  nome LONGTEXT NOT NULL,
  Sintomas LONGTEXT,
  objetivo LONGTEXT,
  FOREIGN KEY (terapeuta_id) REFERENCES TERAPEUTA(id),
  FOREIGN KEY (diagnostico_id) REFERENCES DIAGNOSTICO(id)
) ENGINE=InnoDB;

CREATE TABLE PROTOCOLO_ETAPA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  protocolo_id BIGINT NOT NULL,
  sequencia BIGINT NOT NULL,
  terapia_id BIGINT NOT NULL,
  dt_inicio DATETIME(6),
  dt_fim DATETIME(6),
  descricao LONGTEXT,
  obs LONGTEXT,
  UNIQUE (protocolo_id, sequencia),
  FOREIGN KEY (protocolo_id) REFERENCES PROTOCOLO(id),
  FOREIGN KEY (terapia_id) REFERENCES TERAPIA(id)
) ENGINE=InnoDB;

CREATE TABLE FEEDBACK (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  protocolo_etapa_id BIGINT NOT NULL,
  dt_feedback DATE,
  percepcao_melhora LONGTEXT,
  sugestao LONGTEXT,
  avaliacao_melhora BIGINT,
  FOREIGN KEY (protocolo_etapa_id) REFERENCES PROTOCOLO_ETAPA(id)
) ENGINE=InnoDB;

CREATE TABLE DIAGNOSTICO_PROTOCOLO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  diagnostico_id BIGINT NOT NULL,
  protocolo_etapa_id BIGINT NOT NULL,
  dt_diagnostico DATETIME(6),
  status BIGINT,
  FOREIGN KEY (diagnostico_id) REFERENCES DIAGNOSTICO(id),
  FOREIGN KEY (protocolo_etapa_id) REFERENCES PROTOCOLO_ETAPA(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE EVOLUCAO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  diagnostico_protocolo_id BIGINT NOT NULL,
  descricao LONGTEXT NOT NULL,
  dt_evolucao DATETIME(6),
  status BIGINT,
  FOREIGN KEY (diagnostico_protocolo_id) REFERENCES DIAGNOSTICO_PROTOCOLO(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE AGENDA (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  paciente_id BIGINT NOT NULL,
  terapeuta_id BIGINT NOT NULL,
  terapia_id BIGINT NOT NULL,
  dt_inicio DATETIME(6) NOT NULL,
  dt_fim DATETIME(6) NOT NULL,
  status BIGINT,
  CHECK (dt_inicio < dt_fim),
  FOREIGN KEY (paciente_id) REFERENCES PACIENTE(id),
  FOREIGN KEY (terapeuta_id) REFERENCES TERAPEUTA(id),
  FOREIGN KEY (terapia_id) REFERENCES TERAPIA(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE ATENDIMENTO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  paciente_id BIGINT NOT NULL,
  terapeuta_id BIGINT NOT NULL,
  terapia_id BIGINT NOT NULL,
  dt_atend DATETIME(6) NOT NULL,
  status BIGINT,
  dt_inicio_real LONGTEXT,
  exames_solicitados BIGINT NOT NULL DEFAULT 0,
  FOREIGN KEY (paciente_id) REFERENCES PACIENTE(id),
  FOREIGN KEY (terapeuta_id) REFERENCES TERAPEUTA(id),
  FOREIGN KEY (terapia_id) REFERENCES TERAPIA(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE PRONTUARIO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  paciente_id BIGINT NOT NULL,
  atendimento_id BIGINT NOT NULL UNIQUE,
  status BIGINT,
  FOREIGN KEY (paciente_id) REFERENCES PACIENTE(id),
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE ANAMNESE (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  atendimento_id BIGINT NOT NULL,
  descricao LONGTEXT,
  dt_registro LONGTEXT,
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id)
) ENGINE=InnoDB;

CREATE TABLE PERGUNTAS (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  descricao LONGTEXT NOT NULL
) ENGINE=InnoDB;

CREATE TABLE ANAMNESE_PERGUNTAS (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  anamnese_id BIGINT NOT NULL,
  pergunta_id BIGINT NOT NULL,
  Resposta LONGTEXT,
  FOREIGN KEY (anamnese_id) REFERENCES ANAMNESE(id),
  FOREIGN KEY (pergunta_id) REFERENCES PERGUNTAS(id)
) ENGINE=InnoDB;

CREATE TABLE ANEXO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  prontuario_id BIGINT NOT NULL,
  atendimento_id BIGINT NOT NULL,
  arquivo LONGTEXT,
  descricao LONGTEXT,
  dt_atualizacao DATETIME(6),
  FOREIGN KEY (prontuario_id) REFERENCES PRONTUARIO(id),
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id)
) ENGINE=InnoDB;

CREATE TABLE BIOWELL_AVALIACAO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  prontuario_id BIGINT NOT NULL,
  atendimento_id BIGINT NOT NULL,
  dt_avaliacao LONGTEXT,
  indice_energetico DOUBLE,
  indice_estresse DOUBLE,
  FOREIGN KEY (prontuario_id) REFERENCES PRONTUARIO(id),
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id)
) ENGINE=InnoDB;

CREATE TABLE RELATORIO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  atendimento_id BIGINT NOT NULL,
  tipo LONGTEXT,
  arquivo_pdf LONGTEXT,
  dt_geracao DATE,
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id)
) ENGINE=InnoDB;

CREATE TABLE PAGAMENTO (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  agenda_id BIGINT,
  atendimento_id BIGINT,
  valor DOUBLE,
  forma_pagamento LONGTEXT,
  status BIGINT,
  FOREIGN KEY (agenda_id) REFERENCES AGENDA(id),
  FOREIGN KEY (atendimento_id) REFERENCES ATENDIMENTO(id),
  FOREIGN KEY (status) REFERENCES STATUS(id)
) ENGINE=InnoDB;

CREATE TABLE sessions (
  token_hash VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  clinic_id BIGINT NOT NULL,
  user_clinic_id BIGINT NOT NULL,
  patient_id BIGINT,
  therapist_id BIGINT,
  expires_at LONGTEXT NOT NULL,
  created_at LONGTEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES USUARIO(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id) REFERENCES CLINICA(id) ON DELETE CASCADE,
  FOREIGN KEY (user_clinic_id) REFERENCES USUARIO_CLINICA(id) ON DELETE CASCADE,
  FOREIGN KEY (patient_id) REFERENCES PACIENTE(id) ON DELETE CASCADE,
  FOREIGN KEY (therapist_id) REFERENCES TERAPEUTA(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE notifications (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  clinic_id BIGINT NOT NULL,
  user_id BIGINT,
  recipient LONGTEXT NOT NULL,
  channel LONGTEXT NOT NULL CHECK (channel IN ('EMAIL', 'WHATSAPP')),
  event LONGTEXT NOT NULL,
  status VARCHAR(191) NOT NULL,
  details LONGTEXT,
  created_at VARCHAR(191) NOT NULL,
  FOREIGN KEY (clinic_id) REFERENCES CLINICA(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES USUARIO(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX usuario_clinica_user_idx ON USUARIO_CLINICA(usuario_id, status);
CREATE INDEX usuario_clinica_clinic_idx ON USUARIO_CLINICA(clinica_id, perfil_id, status);
CREATE INDEX agenda_therapist_datetime_idx ON AGENDA(terapeuta_id, dt_inicio, dt_fim);
CREATE INDEX agenda_patient_datetime_idx ON AGENDA(paciente_id, dt_inicio, dt_fim);
CREATE INDEX atendimento_patient_datetime_idx ON ATENDIMENTO(paciente_id, dt_atend);
CREATE INDEX notifications_clinic_idx ON notifications(clinic_id, status, created_at);
