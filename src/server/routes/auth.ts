/**
 * Auth de tenants — cadastro de clínicas, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta da clínica (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta por google_sub ou e-mail, cria o tenant quando é a primeira vez.
 *     Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant.
 *
 * Limites (core/limite.ts): login com 5 erros por e-mail ou 20 por IP em
 * 15 min bloqueia; cadastro (e-mail ou Google) no máximo 5 por IP por hora.
 *
 * O token é um JWT HMAC com o segredo do tenant (`owner_auth.jwt_secret`),
 * criado junto com a conta. O login por conta nunca depende do PIN. Não há
 * mais entrada pelo Cloudflare Access nem /api/auth/tenants (que criava
 * clínica com e-mail de terceiros e devolvia o tenant de qualquer e-mail).
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { signOwnerToken, hashPin, verifyPin, hashLegado, generateJwtSecret } from "../core/cripto.ts";
import { verificarIdTokenGoogle } from "../core/google.ts";
import {
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, segundosBloqueado,
  registrarTentativa, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { requireOwner } from "../lib/auth.ts";
import { chavesDoTenant } from "../lib/identifiers.ts";
import { seedTenant } from "../seed.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Tabelas com `tenant_id` que a troca de endereço move. Precisa listar
 * TODAS, inclusive prontuário (visitas), internações, faturamento, plano,
 * uso do mês, fila de lembretes e o acesso (owner_auth), senão a clínica
 * perde dado ou o plano na troca. O teste de segurança confere esta lista
 * contra o schema.
 */
export const TABELAS_DO_TENANT = [
  "tenant_contas", "owner_auth", "configuracoes", "profissionais", "folgas_profissional",
  "tipos_atendimento", "pacientes", "atendimentos", "visitas", "leitos", "internacoes",
  "faturamentos", "faturamento_itens", "faturamento_pagamentos", "lembretes_fila",
  "mensagens_agendadas", "mensagem_envios", "tenant_plano", "uso_mensal", "uso_conclusoes",
];

async function tenantSecret(tenant: string): Promise<string> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (row?.jwt_secret) return row.jwt_secret;
  await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
    [tenant, generateJwtSecret()],
  );
  // Relê: se outro pedido criou a linha no meio, vale o segredo gravado.
  const again = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  );
  if (!again?.jwt_secret) throw new Error("Não foi possível criar a autenticação da clínica.");
  return again.jwt_secret;
}

/** Token da conta: assina só com o jwt_secret da linha owner_auth do tenant. */
async function issueToken(tenant: string): Promise<string> {
  return signOwnerToken(await tenantSecret(tenant), tenant, 24 * 60 * 60);
}

async function findOrCreateTenantForEmail(
  email: string, nomeClinica: string, googleSub?: string,
): Promise<{ tenant: string; created: boolean }> {
  const existing = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (existing?.tenant_id) return { tenant: existing.tenant_id, created: false };
  let slug = slugifyTenant(nomeClinica) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `clinica-${Date.now().toString(36)}`;
  let candidate = slug;
  let n = 2;
  while (await get<{ tenant_id: string }>("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [candidate]).catch(() => null)) {
    candidate = `${slug}-${n++}`;
  }
  await run("INSERT INTO tenants (tenant_id, nome, whatsapp) VALUES (?, ?, '')", [candidate, nomeClinica]);
  await run(
    "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, '', ?)",
    [candidate, email, nomeClinica, googleSub ?? ""],
  );
  await run(
    "INSERT OR IGNORE INTO configuracoes (tenant_id, nome, whatsapp) VALUES (?, ?, '')",
    [candidate, nomeClinica],
  );
  // A conta nasce já com a linha de acesso: ninguém "reserva" o PIN dela.
  await tenantSecret(candidate);
  await seedTenant(candidate);
  return { tenant: candidate, created: true };
}

authRoutes.post("/api/auth/cadastro", async (c) => {
  const chaveIp = `comecar:${ipDoPedido(c)}`;
  const espera = await segundosBloqueado([chaveIp]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const body = await c.req.json().catch(() => null) as {
    email?: string; senha?: string; nome?: string; nome_clinica?: string; nome_estudio?: string;
  } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? body?.nome ?? "").trim();
  if (!EMAIL_RE.test(email)) return c.json({ error: "E-mail inválido." }, 400);
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  if (nomeClinica.length < 2) return c.json({ error: "Informe o nome da clínica." }, 400);
  const dupe = await get<{ email: string }>(
    "SELECT email FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (dupe) return c.json({ error: "Este e-mail já tem conta." }, 409);
  const { tenant } = await findOrCreateTenantForEmail(email, nomeClinica);
  const senhaHash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [senhaHash, email]);
  await registrarTentativa(chaveIp, LIMITE_CADASTRO);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaves = [`senha:${email}`, `ip:${ipDoPedido(c)}`];
  const espera = await segundosBloqueado(chaves);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    await registrarTentativa(chaves[0], LIMITE_CONTA);
    await registrarTentativa(chaves[1], LIMITE_IP);
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaves[0]);
  if (hashLegado(conta.senha_hash)) {
    await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  }
  const token = await issueToken(conta.tenant_id);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const clientId = (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID;
  if (typeof clientId !== "string" || !clientId) {
    return c.json({ error: "O login com Google ainda não foi configurado — entre com e-mail e senha." }, 503);
  }
  const body = await c.req.json().catch(() => null) as {
    id_token?: string; nome_clinica?: string; nome_estudio?: string;
  } | null;
  const claims = await verificarIdTokenGoogle(clientId, String(body?.id_token ?? ""));
  if (!claims) return c.json({ error: "Não consegui confirmar sua conta Google — tente de novo." }, 401);
  const conta = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ? OR email = ?", [claims.sub, claims.email],
  ).catch(() => null);
  if (conta) {
    // Liga o Google à conta só na primeira vez: nunca troca um google_sub já gravado.
    await run("UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND google_sub = ''", [claims.sub, conta.email]);
    const token = await issueToken(conta.tenant_id);
    return c.json({ ok: true, token, tenant: conta.tenant_id });
  }
  // Primeira entrada pelo Google cria a clínica: conta como cadastro.
  const chaveIp = `comecar:${ipDoPedido(c)}`;
  const espera = await segundosBloqueado([chaveIp]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? claims.nome ?? "").trim() || "Minha clínica";
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeClinica, claims.sub);
  await registrarTentativa(chaveIp, LIMITE_CADASTRO);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

/**
 * Troca o endereço (slug) da clínica. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão, anúncio e na conta do
 * thelinkpays (que é o tenant_id), e quem troca é o suporte. Move TODAS as
 * tabelas do tenant, inclusive plano, uso do mês e configurações.
 */
authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  if (slug === tenant) return c.json({ error: "Este já é o endereço da clínica." }, 400);
  const atual = await get<{ slug_trocado_em: string }>(
    "SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (!atual || atual.slug_trocado_em) {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  const plano = await get<{ plano: string }>(
    "SELECT plano FROM tenant_plano WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (plano?.plano === "pago") {
    return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
  }
  const taken = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenants WHERE tenant_id = ?", [slug],
  ).catch(() => null);
  if (taken) return c.json({ error: "Este endereço já está em uso." }, 409);
  // O endereço novo não tem dono (não está em `tenants`). Linhas soltas
  // dele (ex.: uso ou plano lidos por uma visita à vitrine com ?tenant=)
  // bateriam na chave primária no meio da troca, ou se misturariam aos
  // dados da clínica.
  for (const table of TABELAS_DO_TENANT) {
    await run(`DELETE FROM ${table} WHERE tenant_id = ?`, [slug]);
  }
  await run("UPDATE tenants SET tenant_id = ?, slug_trocado_em = datetime('now') WHERE tenant_id = ?", [slug, tenant]);
  for (const table of TABELAS_DO_TENANT) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]);
  }
  // Contadores da clínica (prontuário P-NNNN, faturamento FAT-NNNN) vão junto.
  const antigas = chavesDoTenant(tenant);
  const novas = chavesDoTenant(slug);
  for (let i = 0; i < antigas.length; i++) {
    await run("DELETE FROM _meta WHERE key = ?", [novas[i]]);
    await run("UPDATE _meta SET key = ? WHERE key = ?", [novas[i], antigas[i]]);
  }
  const token = await issueToken(slug);
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.put("/api/auth/senha", async (c) => {
  const owner = await requireOwner(c as never);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { senha?: string } | null;
  const senha = String(body?.senha ?? "");
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  const contas = await query<{ email: string }>(
    "SELECT email FROM tenant_contas WHERE tenant_id = ?",
    [owner.tenant],
  );
  if (contas.length === 0) {
    return c.json({ error: "Esta clínica ainda não tem conta com e-mail. Crie a conta na entrada do painel." }, 400);
  }
  const hash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE tenant_id = ?", [hash, owner.tenant]);
  return c.json({ ok: true });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
