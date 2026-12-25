/**
 * Auth de tenants — cadastro de clínicas, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta da clínica (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta pelo google_sub; e-mail que já tem conta com senha -> 409 (entra
 *     com a senha; o Google não se liga sozinho). Cria o tenant quando é a
 *     primeira vez. Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant.
 *
 * Limites (core/limite.ts, `tentar`: conta antes de conferir, à prova de
 * pedidos em paralelo, bloqueio dobra a cada vez): login com 5 tentativas
 * por e-mail ou 20 por IP em 15 min bloqueia (e 20 por e-mail ou 100 por IP
 * no dia); cadastro (e-mail ou Google) no máximo 5 por IP por hora. Trocar a
 * senha pede a senha atual e troca o segredo do tenant: tokens antigos param
 * de valer.
 *
 * O token é um JWT HMAC com o segredo do tenant (`owner_auth.jwt_secret`),
 * criado junto com a conta. O login por conta nunca depende do PIN. Não há
 * mais entrada pelo Cloudflare Access nem /api/auth/tenants (que criava
 * clínica com e-mail de terceiros e devolvia o tenant de qualquer e-mail).
 */
import { Hono } from "hono";
import { batch, get, query, run, type Comando } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { signOwnerToken, hashPin, verifyPin, hashLegado, generateJwtSecret } from "../core/cripto.ts";
import { verificarIdTokenGoogle } from "../core/google.ts";
import {
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, tentar, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { sincronizarPlano } from "../lib/thelinkpays.ts";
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
  "slugs_antigos",
];

/**
 * Tabelas que um endereço SEM clínica pode ter sozinho: o plano e o uso do
 * mês são lidos (e às vezes gravados) por quem abre a vitrine com
 * `?tenant=`. Só linhas destas tabelas, e só quando nenhuma outra tabela
 * tem nada do endereço, podem ser apagadas antes de alguém ocupar o nome.
 */
const TABELAS_SOLTAS = ["tenant_plano", "uso_mensal", "uso_conclusoes"];

/**
 * O endereço já pertence a alguém? Em uso quando QUALQUER tabela da
 * clínica tem linha dele: `tenants`, o acesso (`owner_auth`), a conta, as
 * configurações, pacientes, atendimentos, prontuário... Uma clínica antiga
 * (criada antes do cadastro, pelo PIN) tem dados e `owner_auth` sem ter
 * linha em `tenants`: olhar só `tenants` entregava o endereço dela, e os
 * dados, a quem pedisse. Plano pago (ou vindo do thelinkpays) e contador
 * já usado também contam como em uso. `soltas` lista as tabelas com linhas
 * soltas que podem ser limpas.
 */
export async function enderecoEmUso(slug: string): Promise<{ emUso: boolean; soltas: string[] }> {
  const tem = async (sql: string, params: unknown[]) => (await get(sql, params)) !== null;
  if (await tem("SELECT 1 FROM tenants WHERE tenant_id = ?", [slug])) return { emUso: true, soltas: [] };
  // Endereço antigo de uma clínica que trocou: fica reservado para sempre
  // (links, QR e lembretes já enviados a pacientes apontam para ele).
  if (await tem("SELECT 1 FROM slugs_antigos WHERE slug = ?", [slug])) return { emUso: true, soltas: [] };
  for (const tabela of TABELAS_DO_TENANT) {
    if (TABELAS_SOLTAS.includes(tabela)) continue;
    if (await tem(`SELECT 1 FROM ${tabela} WHERE tenant_id = ? LIMIT 1`, [slug])) return { emUso: true, soltas: [] };
  }
  if (await tem("SELECT 1 FROM tenant_plano WHERE tenant_id = ? AND (plano = 'pago' OR origem = 'thelinkpays')", [slug])) {
    return { emUso: true, soltas: [] };
  }
  for (const chave of chavesDoTenant(slug)) {
    if (await tem("SELECT 1 FROM _meta WHERE key = ? AND value NOT IN ('', '0')", [chave])) return { emUso: true, soltas: [] };
  }
  const soltas: string[] = [];
  for (const tabela of TABELAS_SOLTAS) {
    if (await tem(`SELECT 1 FROM ${tabela} WHERE tenant_id = ? LIMIT 1`, [slug])) soltas.push(tabela);
  }
  return { emUso: false, soltas };
}

/** Apaga as linhas soltas de um endereço livre (só das TABELAS_SOLTAS). */
function limparSoltas(slug: string, soltas: string[]): Comando[] {
  const cmds = soltas
    .filter((t) => TABELAS_SOLTAS.includes(t))
    .map((t) => ({ sql: `DELETE FROM ${t} WHERE tenant_id = ?`, params: [slug] }));
  for (const chave of chavesDoTenant(slug)) {
    cmds.push({ sql: "DELETE FROM _meta WHERE key = ? AND value IN ('', '0')", params: [chave] });
  }
  return cmds;
}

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

/**
 * Troca o segredo do tenant (senha nova): todo token emitido antes deixa de
 * valer, em qualquer aparelho. Devolve o token novo para quem trocou.
 */
async function trocarSegredo(tenant: string): Promise<string> {
  const segredo = generateJwtSecret();
  await run("UPDATE owner_auth SET jwt_secret = ?, updated_at = datetime('now') WHERE tenant_id = ?", [segredo, tenant]);
  return issueToken(tenant);
}

class EnderecoOcupado extends Error {}

/**
 * Cria a clínica num endereço livre. O endereço vem do nome; se estiver em
 * uso (inclusive por clínica antiga sem linha em `tenants`), vira `nome-2`,
 * `nome-3`... Tudo entra numa transação, com INSERT simples: se outro pedido
 * pegou o mesmo endereço no meio, nada é gravado e o cadastro responde 409.
 * Nunca reaproveita o `owner_auth` (nem o segredo) de alguém.
 */
async function criarClinica(
  email: string, nomeClinica: string, senhaHash: string, googleSub: string,
): Promise<string> {
  let slug = slugifyTenant(nomeClinica) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `clinica-${Date.now().toString(36)}`;
  let candidate = slug;
  let n = 2;
  let livre = await enderecoEmUso(candidate);
  while (livre.emUso) {
    candidate = `${slug}-${n++}`;
    livre = await enderecoEmUso(candidate);
  }
  try {
    await batch([
      ...limparSoltas(candidate, livre.soltas),
      {
        sql: "INSERT INTO tenants (tenant_id, nome, whatsapp, conta_id) VALUES (?, ?, '', ?)",
        params: [candidate, nomeClinica, crypto.randomUUID()],
      },
      {
        sql: "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, ?, ?)",
        params: [candidate, email, nomeClinica, senhaHash, googleSub],
      },
      {
        sql: "INSERT INTO configuracoes (tenant_id, nome, whatsapp) VALUES (?, ?, '')",
        params: [candidate, nomeClinica],
      },
      // A conta nasce já com a linha de acesso: ninguém "reserva" o PIN dela.
      {
        sql: "INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
        params: [candidate, generateJwtSecret()],
      },
    ]);
  } catch {
    throw new EnderecoOcupado();
  }
  await seedTenant(candidate);
  return candidate;
}

const MSG_OCUPADO = "Não consegui criar a clínica agora (endereço ou e-mail em uso). Tente de novo.";

authRoutes.post("/api/auth/cadastro", async (c) => {
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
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
  let tenant: string;
  try {
    tenant = await criarClinica(email, nomeClinica, await hashPin(senha), "");
  } catch (err) {
    if (err instanceof EnderecoOcupado) return c.json({ error: MSG_OCUPADO }, 409);
    throw err;
  }
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaveConta = `senha:${email}`;
  // Conta a tentativa ANTES de conferir: uma rajada em paralelo não passa do limite.
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaveConta);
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
  // Conta no IP antes de chamar o Google: token inválido em rajada não vira
  // uma chamada externa por pedido.
  const esperaIp = await tentar([[`google:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (esperaIp > 0) return c.json({ error: mensagemBloqueio(esperaIp) }, 429);
  const claims = await verificarIdTokenGoogle(clientId, String(body?.id_token ?? ""));
  if (!claims) return c.json({ error: "Não consegui confirmar sua conta Google — tente de novo." }, 401);
  const email = claims.email.trim().toLowerCase();
  // 1) A conta já ligada a este Google entra, mas só se o e-mail que o
  // Google confirmou é o da conta. O código antigo gravava o `google_sub`
  // de um token sem assinatura em qualquer conta: quem plantou o próprio id
  // na conta de outra clínica entraria nela com o Google verdadeiro dele.
  const porSub = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ?", [claims.sub],
  ).catch(() => null);
  if (porSub) {
    if (String(porSub.email ?? "").trim().toLowerCase() !== email) {
      return c.json({
        error: "Esta conta Google não confere com o e-mail da conta da clínica. Entre com e-mail e senha.",
      }, 409);
    }
    const token = await issueToken(porSub.tenant_id);
    return c.json({ ok: true, token, tenant: porSub.tenant_id });
  }
  // 2) Mesmo e-mail, sem Google ligado. O cadastro por senha não confirma o
  // e-mail: quem cadastrou o e-mail de outra pessoa ficaria com a senha e
  // veria os prontuários que ela lançasse. Com senha (ou outro Google), não
  // entra nem liga: pede para entrar com a senha.
  const porEmail = await get<{ tenant_id: string; senha_hash: string; google_sub: string }>(
    "SELECT tenant_id, senha_hash, COALESCE(google_sub, '') as google_sub FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (porEmail) {
    if (porEmail.senha_hash || porEmail.google_sub) {
      return c.json({
        error: "Este e-mail já tem conta com senha. Entre com e-mail e senha; o Google não é ligado a uma conta que já existe.",
      }, 409);
    }
    // Conta antiga sem senha nem Google: só o Google provou o e-mail.
    const res = await run(
      "UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND senha_hash = '' AND COALESCE(google_sub, '') = ''",
      [claims.sub, email],
    );
    if (!res.changes) return c.json({ error: "Não consegui ligar o Google a esta conta. Tente de novo." }, 409);
    const token = await issueToken(porEmail.tenant_id);
    return c.json({ ok: true, token, tenant: porEmail.tenant_id });
  }
  // 3) Primeira entrada pelo Google cria a clínica: conta como cadastro.
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? claims.nome ?? "").trim() || "Minha clínica";
  let tenant: string;
  try {
    tenant = await criarClinica(email, nomeClinica, "", claims.sub);
  } catch (err) {
    if (err instanceof EnderecoOcupado) return c.json({ error: MSG_OCUPADO }, 409);
    throw err;
  }
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant, created: true }, 201);
});

/**
 * Troca o endereço (slug) da clínica. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão e anúncio, e quem troca é o
 * suporte. Move TODAS as tabelas do tenant, inclusive plano, uso do mês e
 * configurações, numa transação só (D1 batch): ou move tudo, ou nada.
 *
 * Endereço em uso (qualquer tabela da clínica com linha dele, ver
 * `enderecoEmUso`) -> 409, e NADA do endereço pedido é apagado. Só linhas
 * soltas de plano/uso, de um endereço que não tem mais nada, são limpas.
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
  // Confere no thelinkpays antes (a linha local só sincroniza quando o dono
  // abre a tela do plano): quem acabou de pagar não troca por aqui.
  const plano = await sincronizarPlano(tenant, true);
  if (plano.plano === "pago") {
    return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
  }
  const destino = await enderecoEmUso(slug);
  if (destino.emUso) return c.json({ error: "Este endereço já está em uso." }, 409);
  const cmds: Comando[] = [
    ...limparSoltas(slug, destino.soltas),
    // Clínica antiga com `conta_id` vazio usava o slug como conta no
    // thelinkpays: grava o slug antigo para a conta seguir com ela (e não
    // com quem um dia ocupasse aquele endereço).
    {
      sql: "UPDATE tenants SET tenant_id = ?, slug_trocado_em = datetime('now'), conta_id = CASE WHEN conta_id = '' THEN tenant_id ELSE conta_id END WHERE tenant_id = ?",
      params: [slug, tenant],
    },
    // O endereço antigo fica reservado para sempre: ninguém recebe os links
    // já enviados aos pacientes. A linha nasce no tenant antigo e o laço
    // abaixo leva para o novo, como as outras tabelas.
    { sql: "INSERT INTO slugs_antigos (slug, tenant_id) VALUES (?, ?)", params: [tenant, tenant] },
  ];
  for (const table of TABELAS_DO_TENANT) {
    cmds.push({ sql: `UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, params: [slug, tenant] });
  }
  // Contadores da clínica (prontuário P-NNNN, faturamento FAT-NNNN) vão junto.
  const antigas = chavesDoTenant(tenant);
  const novas = chavesDoTenant(slug);
  for (let i = 0; i < antigas.length; i++) {
    cmds.push({ sql: "UPDATE _meta SET key = ? WHERE key = ?", params: [novas[i], antigas[i]] });
  }
  try {
    await batch(cmds);
  } catch (err) {
    console.error("troca de endereço desfeita", (err as Error).message);
    return c.json({ error: "Este endereço já está em uso." }, 409);
  }
  const token = await issueToken(slug);
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.put("/api/auth/senha", async (c) => {
  const owner = await requireOwner(c as never);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { senha?: string; senha_atual?: string } | null;
  const senha = String(body?.senha ?? "");
  const senhaAtual = String(body?.senha_atual ?? "");
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  const contas = await query<{ email: string; senha_hash: string }>(
    "SELECT email, senha_hash FROM tenant_contas WHERE tenant_id = ?",
    [owner.tenant],
  );
  if (contas.length === 0) {
    return c.json({ error: "Esta clínica ainda não tem conta com e-mail. Crie a conta na entrada do painel." }, 400);
  }
  // Trocar a senha pede a senha atual: o token (inclusive o que sai do PIN)
  // não basta para tomar a conta. Conta só do Google não ganha senha por
  // aqui (quem tem só o PIN criaria uma); fica com o suporte.
  const comSenha = contas.find((x) => x.senha_hash);
  if (!comSenha) {
    return c.json({ error: "Esta conta entra pelo Google. Para criar uma senha, fale com o suporte." }, 403);
  }
  const chaveConta = `senha:${comSenha.email}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  if (!senhaAtual || !(await verifyPin(senhaAtual, comSenha.senha_hash))) {
    return c.json({ error: "Senha atual incorreta." }, 401);
  }
  await limparTentativas(chaveConta);
  const hash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE tenant_id = ?", [hash, owner.tenant]);
  // Senha nova derruba todos os tokens antigos (um aparelho perdido ou um
  // token vazado deixam de entrar). Quem trocou segue com o token novo.
  const token = await trocarSegredo(owner.tenant);
  return c.json({ ok: true, token, tenant: owner.tenant });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
