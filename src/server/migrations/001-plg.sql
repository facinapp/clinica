-- PLG da clínica: plano do tenant, uso mensal e conclusões já contadas.
-- Idempotente. O mês do contador é America/Sao_Paulo, calculado na aplicação.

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
