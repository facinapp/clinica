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
--  - Tabela de tentativas para o limite de login e de cadastro.
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
ALTER TABLE pacientes ADD COLUMN consentimento_em TEXT NOT NULL DEFAULT '';
ALTER TABLE pacientes ADD COLUMN consentimento_origem TEXT NOT NULL DEFAULT '';
ALTER TABLE atendimentos ADD COLUMN termo_aceito_em TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
