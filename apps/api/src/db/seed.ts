import { db } from "./database.js";

export async function seedDemoData(): Promise<void> {
  if (await db.first("SELECT id FROM CLINICA LIMIT 1")) return;
  await db.transaction(async (transaction) => {
    await transaction.execute("INSERT INTO STATUS(id,nome) VALUES (1,'Ativo'),(2,'Inativo'),(3,'Confirmado'),(4,'Cancelado'),(5,'Remarcado'),(6,'Aguardando'),(7,'Em atendimento'),(8,'Pago'),(9,'Finalizado')");
    await transaction.execute("INSERT INTO PERFIL(id,nome) VALUES (1,'Administrador'),(2,'Empresa'),(3,'Terapeuta'),(4,'Paciente')");
    const now = new Date();
    await transaction.execute(
      "INSERT INTO CLINICA(id,nome,cnpj,email,telefone,endereco,status,dt_registro,dt_atualizacao) VALUES (1,?,?,?,?,?,1,?,?)",
      ["Clínica QIConect", "12.345.678/0001-99", "contato@qiconect.com.br", "(48)99999-0000", "Florianópolis/SC", now, now],
    );
    const users = [
      [1, "Administrador QIConect", "admin@qiconect.local", "Admin123!", 1],
      [2, "Ana Terapeuta", "terapeuta@qiconect.local", "Terapeuta123!", 3],
      [3, "Joana Paciente", "paciente@qiconect.local", "Paciente123!", 4],
    ] as const;
    for (const [id, name, email, password, profile] of users) {
      await transaction.execute(
        "INSERT INTO USUARIO(id,nome,email,senha,perfil,dt_registro,dt_atualizacao) VALUES (?,?,?,?,?,?,?)",
        [id, name, email, password, profile, now, now],
      );
      await transaction.execute(
        "INSERT INTO USUARIO_CLINICA(id,usuario_id,perfil_id,clinica_id,status) VALUES (?,?,?,?,1)",
        [id, id, profile, 1],
      );
    }
    await transaction.execute("INSERT INTO PACIENTE(id,usuario_id,clinica_id,telefone) VALUES (1,3,1,'+5511988888888')");
    await transaction.execute("INSERT INTO TERAPEUTA(id,usuario_id,registro_prof,formacao) VALUES (1,2,'DEMO-001','Terapias integrativas')");
    await transaction.execute("INSERT INTO ESPECIALIDADE(id,nome,descricao,status) VALUES (1,'Naturopatia','Acompanhamento terapêutico integrativo.',1)");
    await transaction.execute("INSERT INTO TERAPEUTA_ESPECIALIDADE(terapeuta_id,especialidade_id,clinica_id) VALUES (1,1,1)");
    await transaction.execute("INSERT INTO TERAPIA(id,especialidade_id,nome,descricao,duracao_min,status) VALUES (1,1,'Consulta integrativa','Atendimento inicial ou de acompanhamento.',60,1)");
    for (let weekday = 1; weekday <= 5; weekday += 1) {
      await transaction.execute(
        "INSERT INTO TERAPEUTA_DISPONIBILIDADE(usuario_id,clinica_id,dia_semana,hr_ini,hr_fim) VALUES (2,1,?,'08:00','18:00')",
        [weekday],
      );
    }
    await transaction.execute("INSERT INTO PERGUNTAS(id,descricao) VALUES (1,'Como está a qualidade do sono?'),(2,'Possui ansiedade?'),(3,'Nível de energia?')");
  });
}
