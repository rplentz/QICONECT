# Modelo de dados do QIConect

O modelo foi extraído de `apps/api/src/db/workbook-schema.sql` e segue as abas de entidades e as guias `tiposdedados`, `chaves` e `relacionamentos` de `QIConect_configuracoes.xlsx`. As tabelas de negócio são as tabelas da planilha. As únicas tabelas técnicas adicionais são `sessions` e `notifications`, mantidas por decisão do produto. O runtime da API não usa mais SQLite.

A definição ativa para MariaDB está em `apps/api/src/db/mariadb-schema.sql`. Ela cria o banco `qiconect` com as mesmas 29 tabelas, colunas, chaves e relacionamentos, incluindo `USUARIO.foto_caminho` para armazenar o caminho da foto do usuário. Tipos do modelo original são mapeados para tipos MariaDB compatíveis (`INTEGER` para `BIGINT`, `REAL` para `DOUBLE` e textos para `LONGTEXT`; textos usados em chaves ou índices usam `VARCHAR`). Os valores das colunas de data que contêm timestamps são normalizados para UTC em `DATETIME(6)`; datas sem horário usam meia-noite UTC. O e-mail mantém comparação sem distinção entre maiúsculas e minúsculas. A API usa um pool assíncrono MariaDB e não cria ou altera o schema no startup.

Para atualizar bancos já existentes, aplique as migrations pendentes em `apps/api/src/db/mariadb-migrations/` na ordem numérica. A migration `0013_add_terapeuta_especialidade_status.sql` cria o status do vínculo terapeuta-especialidade, ativo por padrão; status `2` permite pausar temporariamente a especialidade, sem remover o vínculo. As imagens ficam em `data/user-photos/`, fora das tabelas; `USUARIO.foto_caminho` guarda o caminho relativo.

## Vínculos principais

- `USUARIO.perfil` guarda o perfil padrão da conta. `USUARIO_CLINICA` registra o perfil e o status do usuário dentro de cada clínica. O acesso é autorizado por esse vínculo e pelo status da clínica.
- `PACIENTE` guarda os dados do paciente e referencia `USUARIO` e `CLINICA`. `TERAPEUTA` guarda os dados profissionais e referencia `USUARIO`; seu perfil de acesso à clínica fica em `USUARIO_CLINICA`.
- `TERAPEUTA_DISPONIBILIDADE` vincula o usuário terapeuta à clínica, ao dia da semana e ao intervalo de horário. A agenda também impede conflito com agendamentos existentes.
- O fluxo clínico usa `AGENDA`, `ATENDIMENTO`, `PRONTUARIO`, `ANAMNESE`/`ANAMNESE_PERGUNTAS`, `DIAGNOSTICO`, `PROTOCOLO`/`PROTOCOLO_ETAPA`, `DIAGNOSTICO_PROTOCOLO` e `EVOLUCAO`.
- Os campos `status` que existem nas entidades referenciam o catálogo comum `STATUS`.
- `sessions` referencia `USUARIO`, `CLINICA`, `USUARIO_CLINICA` e, conforme o perfil, `PACIENTE` ou `TERAPEUTA`. `notifications` referencia `CLINICA` e o usuário quando identificado.

## Migração e preservação de dados

Os dados existentes foram copiados do arquivo SQLite para MariaDB antes da migração do runtime, preservando as 29 tabelas e seus campos. A API não executa migração automática nem modifica esse modelo. Hashes de senha existentes continuam aceitos; as novas contas de desenvolvimento usam o campo `USUARIO.senha` em texto, conforme a decisão temporária para testes.

O arquivo de modelo antigo em `docs/qiconect_sqlite_ddl.sql` foi descontinuado. Não execute esse arquivo; use o esquema canônico em `apps/api/src/db/workbook-schema.sql`.

## Limites definidos pelo modelo

- `TERAPEUTA_DISPONIBILIDADE` permite horários recorrentes e a agenda verifica conflitos existentes. A planilha não contém campos para registrar bloqueios pontuais, motivo ou intervalo de ausência.
- A planilha não armazena histórico de eventos da agenda nem uma situação de liberação por registro clínico. Essas funções deixam de ter a persistência antiga.
- O catálogo `STATUS` não possui um estado específico “Concluído”; o atendimento usa os estados listados na planilha.
- Os timestamps no MariaDB são armazenados em UTC; campos sem horário permanecem como `DATE`.
