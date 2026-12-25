-- Schema do piloto clínica (facin.app) — Hono + D1.
--
-- Domínio (da base Matab Clinic, MIT, adaptado): fila de atendimento com
-- senha de encaixe, prontuário do paciente, leitos de observação e
-- faturamento do atendimento. O centro é a fila e o prontuário, não a agenda.
--
-- Todo tenant (clínica) vive no mesmo D1 do produto; TODA tabela carrega
-- tenant_id e TODA query filtra por ele. Ver lib/tenancy.ts.
--
-- Status do atendimento:
--   agendado -> aguardando (check-in) -> em_atendimento -> concluido
--   agendado/aguardando -> faltou | cancelado
--   em_atendimento -> concluido | cancelado
-- Encaixe (walk-in) entra direto em aguardando com senha do dia (T-01…).
-- Registrar a visita (prontuário) conclui o atendimento.

CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS tenants (
  tenant_id TEXT PRIMARY KEY,
  nome TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  -- Troca de endereço: uma vez só, antes do plano pago.
  slug_trocado_em TEXT NOT NULL DEFAULT '',
  -- Conta no thelinkpays: aleatória no cadastro (clínicas antigas: o
  -- tenant_id). Vai junto na troca de endereço, então o plano pago não
  -- fica preso ao endereço antigo nem passa a quem cadastrar aquele nome.
  conta_id TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Endereços antigos (depois da troca): reservados para sempre, contam como
-- "em uso" no cadastro e na troca. Links já enviados a pacientes não abrem
-- outra clínica; as rotas públicas no endereço antigo respondem 404.
CREATE TABLE IF NOT EXISTS slugs_antigos (
  slug TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_slugs_antigos_tenant ON slugs_antigos(tenant_id);

CREATE TABLE IF NOT EXISTS tenant_contas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL DEFAULT '',
  senha_hash TEXT NOT NULL DEFAULT '',
  google_sub TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenant_contas_tenant ON tenant_contas(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_contas_google ON tenant_contas(google_sub);

CREATE TABLE IF NOT EXISTS owner_auth (
  tenant_id TEXT PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  jwt_secret TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS configuracoes (
  tenant_id TEXT PRIMARY KEY,
  nome TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  endereco TEXT NOT NULL DEFAULT '',
  antecedencia_minima_min INTEGER NOT NULL DEFAULT 60,
  intervalo_min INTEGER NOT NULL DEFAULT 30,
  horarios TEXT NOT NULL DEFAULT '{}',
  lembrete_janelas TEXT NOT NULL DEFAULT '[1440,120]',
  retorno_dias INTEGER NOT NULL DEFAULT 30,
  sinal_tipo TEXT NOT NULL DEFAULT 'nenhum',
  sinal_valor REAL NOT NULL DEFAULT 0,
  -- Pix da própria clínica (sem chave, a agenda não mostra Pix).
  pix_chave TEXT NOT NULL DEFAULT '',
  pix_nome TEXT NOT NULL DEFAULT '',
  pix_cidade TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_configuracoes_tenant ON configuracoes(tenant_id);

CREATE TABLE IF NOT EXISTS profissionais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  especialidade TEXT NOT NULL DEFAULT '',
  registro TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#12663D',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_profissionais_tenant ON profissionais(tenant_id);

CREATE TABLE IF NOT EXISTS folgas_profissional (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id) ON DELETE CASCADE,
  dia_semana INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_folgas_tenant_prof ON folgas_profissional(tenant_id, profissional_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_folgas_unica ON folgas_profissional(tenant_id, profissional_id, dia_semana);

CREATE TABLE IF NOT EXISTS tipos_atendimento (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 30,
  price REAL NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#12663D',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tipos_atendimento_tenant ON tipos_atendimento(tenant_id);

CREATE TABLE IF NOT EXISTS pacientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  mrn TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  genero TEXT NOT NULL DEFAULT '',
  data_nascimento TEXT NOT NULL DEFAULT '',
  idade_anos INTEGER,
  alergias TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  nao_receber_whatsapp INTEGER NOT NULL DEFAULT 0,
  -- Consentimento do paciente para o uso dos dados de saúde (LGPD art. 11):
  -- data e hora em que ELE marcou o aceite, e por onde (agenda ou painel).
  -- Vazio = não registrado. Nunca é preenchido sem o aceite marcado.
  consentimento_em TEXT NOT NULL DEFAULT '',
  consentimento_origem TEXT NOT NULL DEFAULT '',
  -- Exclusão a pedido do titular: o cadastro some do painel e perde o
  -- contato, mas o prontuário fica guardado (20 anos, Lei 13.787/2018 e
  -- CFM 1.821/2007), escondido e só para leitura/exportação.
  excluido_em TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pacientes_tenant ON pacientes(tenant_id);
CREATE INDEX IF NOT EXISTS idx_pacientes_tenant_phone ON pacientes(tenant_id, phone);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pacientes_tenant_mrn ON pacientes(tenant_id, mrn);

CREATE TABLE IF NOT EXISTS atendimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  identifier TEXT NOT NULL DEFAULT '',
  paciente_id INTEGER NOT NULL DEFAULT 0,
  tipo_id INTEGER NOT NULL DEFAULT 0,
  profissional_id INTEGER NOT NULL DEFAULT 0,
  scheduled_date TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'agendado',
  origem TEXT NOT NULL DEFAULT 'agendamento_publico',
  is_encaixe INTEGER NOT NULL DEFAULT 0,
  senha TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  termo_aceito INTEGER NOT NULL DEFAULT 0,
  termo_aceito_em TEXT NOT NULL DEFAULT '',
  total REAL NOT NULL DEFAULT 0,
  forma_pagamento TEXT DEFAULT '',
  sinal_valor REAL NOT NULL DEFAULT 0,
  sinal_status TEXT NOT NULL DEFAULT '',
  sinal_pix TEXT DEFAULT '',
  cancellation_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_atendimentos_tenant ON atendimentos(tenant_id);
CREATE INDEX IF NOT EXISTS idx_atendimentos_tenant_date ON atendimentos(tenant_id, scheduled_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_atendimentos_tenant_identifier ON atendimentos(tenant_id, identifier);
CREATE INDEX IF NOT EXISTS idx_atendimentos_profissional_date ON atendimentos(tenant_id, profissional_id, scheduled_date, start_time);

CREATE TABLE IF NOT EXISTS visitas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  atendimento_id INTEGER NOT NULL REFERENCES atendimentos(id),
  paciente_id INTEGER NOT NULL,
  profissional_id INTEGER NOT NULL,
  visit_date TEXT NOT NULL DEFAULT '',
  queixa TEXT NOT NULL DEFAULT '',
  pressao TEXT NOT NULL DEFAULT '',
  temperatura REAL,
  frequencia_cardiaca INTEGER,
  peso_kg REAL,
  diagnostico TEXT NOT NULL DEFAULT '',
  receita TEXT NOT NULL DEFAULT '',
  retorno_em TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_visitas_atendimento ON visitas(tenant_id, atendimento_id);
CREATE INDEX IF NOT EXISTS idx_visitas_paciente ON visitas(tenant_id, paciente_id);

CREATE TABLE IF NOT EXISTS leitos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  codigo TEXT NOT NULL DEFAULT '',
  nome TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'livre',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leitos_tenant ON leitos(tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leitos_tenant_codigo ON leitos(tenant_id, codigo);

CREATE TABLE IF NOT EXISTS internacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  leito_id INTEGER NOT NULL REFERENCES leitos(id),
  paciente_id INTEGER NOT NULL REFERENCES pacientes(id),
  atendimento_id INTEGER NOT NULL REFERENCES atendimentos(id),
  admitido_em TEXT NOT NULL DEFAULT '',
  alta_em TEXT NOT NULL DEFAULT '',
  resumo_alta TEXT NOT NULL DEFAULT '',
  diaria_valor REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ativa',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_internacoes_tenant ON internacoes(tenant_id);
CREATE INDEX IF NOT EXISTS idx_internacoes_leito ON internacoes(tenant_id, leito_id, status);

CREATE TABLE IF NOT EXISTS faturamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  numero TEXT NOT NULL DEFAULT '',
  atendimento_id INTEGER NOT NULL,
  paciente_id INTEGER NOT NULL,
  total REAL NOT NULL DEFAULT 0,
  pago REAL NOT NULL DEFAULT 0,
  saldo REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'em_aberto',
  anulado INTEGER NOT NULL DEFAULT 0,
  motivo_anulacao TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_faturamentos_tenant ON faturamentos(tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_faturamentos_numero ON faturamentos(tenant_id, numero);
CREATE INDEX IF NOT EXISTS idx_faturamentos_atendimento ON faturamentos(tenant_id, atendimento_id);

CREATE TABLE IF NOT EXISTS faturamento_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  faturamento_id INTEGER NOT NULL REFERENCES faturamentos(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL DEFAULT '',
  quantidade REAL NOT NULL DEFAULT 1,
  unitario REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_faturamento_itens_fat ON faturamento_itens(tenant_id, faturamento_id);

CREATE TABLE IF NOT EXISTS faturamento_pagamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  faturamento_id INTEGER NOT NULL REFERENCES faturamentos(id) ON DELETE CASCADE,
  valor REAL NOT NULL DEFAULT 0,
  forma TEXT NOT NULL DEFAULT '',
  recebido_em TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_faturamento_pagamentos_fat ON faturamento_pagamentos(tenant_id, faturamento_id);

CREATE TABLE IF NOT EXISTS lembretes_fila (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  atendimento_id INTEGER NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL DEFAULT 'lembrete',
  janela_min INTEGER,
  mensagem TEXT NOT NULL DEFAULT '',
  enviar_apos TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pendente',
  enviado_em TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lembretes_fila_unico
  ON lembretes_fila(tenant_id, atendimento_id, tipo, janela_min);
CREATE INDEX IF NOT EXISTS idx_lembretes_fila_tenant ON lembretes_fila(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_lembretes_fila_atd ON lembretes_fila(atendimento_id);

CREATE TABLE IF NOT EXISTS mensagens_agendadas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  titulo TEXT NOT NULL DEFAULT '',
  mensagem TEXT NOT NULL DEFAULT '',
  tipo TEXT NOT NULL DEFAULT 'manual',
  enviar_apos TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'agendada',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mensagem_envios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  mensagem_id INTEGER NOT NULL REFERENCES mensagens_agendadas(id) ON DELETE CASCADE,
  paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pendente',
  enviado_em TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mensagem_envios_tenant ON mensagem_envios(tenant_id, mensagem_id);

-- PLG (ver migrations/001-plg.sql). Plano, uso do mês e conclusões já contadas.
CREATE TABLE IF NOT EXISTS tenant_plano (
  tenant_id TEXT PRIMARY KEY,
  plano TEXT NOT NULL DEFAULT 'gratis',
  ativado_em TEXT,
  origem TEXT NOT NULL DEFAULT 'manual',
  carencia_mes TEXT,
  carencia_inicio TEXT,
  carencia_ate TEXT,
  profissionais_extras INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS uso_mensal (
  tenant_id TEXT NOT NULL,
  mes TEXT NOT NULL,
  atendimentos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, mes)
);

CREATE TABLE IF NOT EXISTS uso_conclusoes (
  tenant_id TEXT NOT NULL,
  atendimento_id INTEGER NOT NULL,
  mes TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, atendimento_id)
);

-- Limite de tentativas de login e cadastro (core/limite.ts).
CREATE TABLE IF NOT EXISTS tentativas_login (
  chave TEXT PRIMARY KEY,
  tentativas INTEGER NOT NULL DEFAULT 0,
  janela_inicio INTEGER NOT NULL DEFAULT 0,
  bloqueado_ate INTEGER NOT NULL DEFAULT 0
);
