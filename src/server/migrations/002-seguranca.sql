-- Segurança antes da venda no thelinkpays (25/12/2026).
-- Em bancos novos, schema.sql já traz tudo. Em bancos existentes, aplicar
-- ANTES do deploy:
--   npx wrangler d1 execute db-clinica --remote --file=src/server/migrations/002-seguranca.sql
-- O erro "duplicate column name" num ALTER significa que ele já foi
-- aplicado; a tabela usa IF NOT EXISTS.
--
-- O que muda:
--  - Pix por clínica (antes vinha de FACIN_PIX_* do Worker, igual para
--    todas as clínicas). O tenant piloto `default` continua com o Pix do
--    Worker até cadastrar o próprio; as outras clínicas cadastram o delas
--    em Ajustes.
--  - Troca de endereço registrada (só uma vez, antes do plano pago).
--  - Consentimento do paciente (LGPD art. 11) com data e hora, no
--    paciente e no atendimento. Linhas antigas ficam vazias (não
--    registrado): o painel antigo marcava o termo sozinho.
--  - Tabela de tentativas para o limite de login, de cadastro e das
--    rotas públicas.
--  - Conta no thelinkpays por clínica (`tenants.conta_id`): as clínicas
--    que já existem ficam com o próprio tenant_id (é a conta que já está
--    lá); as novas nascem com um id aleatório.
--  - Toda clínica antiga que só tinha o acesso (owner_auth, criada pelo
--    PIN antes do cadastro) ganha a linha em `tenants`. Sem ela, o
--    endereço parecia livre para a troca de endereço e para o cadastro.
--    Também quem só tinha pacientes, configurações ou profissionais (modo
--    aberto antigo). Confira a lista antes (roteiro do PR, passo 2): a
--    migração oficializa também nomes que um invasor tenha criado.
--  - Endereços antigos reservados (`slugs_antigos`) depois da troca.
--  - Exclusão de paciente guarda o prontuário (`pacientes.excluido_em`).
--  - `atendimentos.termo_aceito` volta a 0 onde não há data do aceite: o
--    painel antigo gravava 1 fixo, sem perguntar (repetir depois do deploy).
--  - Não limpa `tenant_contas.google_sub` aqui: o código antigo, ainda no
--    ar, regravaria. O código novo só aceita o Google cujo e-mail confere
--    com a conta; a limpeza é feita logo depois do deploy (roteiro, passo 7).
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
ALTER TABLE pacientes ADD COLUMN consentimento_em TEXT NOT NULL DEFAULT '';
ALTER TABLE pacientes ADD COLUMN consentimento_origem TEXT NOT NULL DEFAULT '';
ALTER TABLE atendimentos ADD COLUMN termo_aceito_em TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
ALTER TABLE tenants ADD COLUMN conta_id TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp, conta_id)
  SELECT o.tenant_id, COALESCE(cfg.nome, ''), COALESCE(cfg.whatsapp, ''), o.tenant_id
  FROM owner_auth o LEFT JOIN configuracoes cfg ON cfg.tenant_id = o.tenant_id
  WHERE o.tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp, conta_id)
  SELECT DISTINCT tenant_id, '', '', tenant_id FROM pacientes
  WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp, conta_id)
  SELECT tenant_id, COALESCE(nome, ''), COALESCE(whatsapp, ''), tenant_id FROM configuracoes
  WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp, conta_id)
  SELECT DISTINCT tenant_id, '', '', tenant_id FROM profissionais
  WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
CREATE TABLE IF NOT EXISTS slugs_antigos (slug TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_slugs_antigos_tenant ON slugs_antigos(tenant_id);
ALTER TABLE pacientes ADD COLUMN excluido_em TEXT NOT NULL DEFAULT '';
UPDATE atendimentos SET termo_aceito = 0 WHERE termo_aceito_em = '';
UPDATE tenants SET conta_id = tenant_id WHERE conta_id = '';
