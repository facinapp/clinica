/**
 * Auth de tenants — cadastro de clínicas, login e Google.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { verifyAccessRequest } from "../lib/access.ts";
import { requireOwner } from "../lib/auth.ts";
import { signOwnerToken, hashPin, verifyPin } from "../lib/owner-crypto.ts";
import { seedTenant } from "../seed.ts";
import { getSettings } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SLUG_TABLES = [
  "profissionais", "folgas_profissional", "tipos_atendimento", "pacientes",
  "atendimentos", "visitas", "leitos", "internacoes", "faturamentos",
  "faturamento_itens", "faturamento_pagamentos", "lembretes_fila",
  "mensagens_agendadas", "mensagem_envios", "configuracoes", "owner_auth",
];

async function tenantSecret(tenant: string): Promise<string> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (row?.jwt_secret) return row.jwt_secret;
  const secret = crypto.randomUUID() + crypto.randomUUID();
  await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
    [tenant, secret],
  );
  return secret;
}

async function issueToken(tenant: string, _email: string): Promise<string> {
  const secret = await tenantSecret(tenant);
  return signOwnerToken(secret, tenant, 24 * 60 * 60);
}

function parseGoogleIdToken(idToken: string): { sub?: string; email?: string; name?: string } | null {
  try {
    const parts = idToken.split(".");
    if (parts.length !== 3) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (ch) => ch.charCodeAt(0)),
      ),
    ) as { sub?: string; email?: string; name?: string };
    return payload;
  } catch {
    return null;
  }
}

async function findOrCreateTenantForEmail(
  email: string, nomeClinica: string, googleSub?: string,
): Promise<{ tenant: string; created: boolean }> {
  const existing = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (existing?.tenant_id) {
    if (googleSub) {
      await run(
        "UPDATE tenant_contas SET google_sub = ? WHERE email = ?", [googleSub, email],
      );
    }
    return { tenant: existing.tenant_id, created: false };
  }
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
  await seedTenant(candidate);
  return { tenant: candidate, created: true };
}

authRoutes.post("/api/auth/cadastro", async (c) => {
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
  const token = await issueToken(tenant, email);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash) return c.json({ error: "E-mail ou senha incorretos." }, 401);
  if (!(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  const token = await issueToken(conta.tenant_id, email);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const body = await c.req.json().catch(() => null) as { id_token?: string; nome_clinica?: string; nome_estudio?: string } | null;
  const claims = parseGoogleIdToken(String(body?.id_token ?? ""));
  if (!claims?.sub || !claims.email) return c.json({ error: "Login do Google inválido." }, 400);
  const bySub = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ?", [claims.sub],
  ).catch(() => null);
  if (bySub) {
    const token = await issueToken(bySub.tenant_id, bySub.email);
    return c.json({ ok: true, token, tenant: bySub.tenant_id });
  }
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? claims.name ?? "Minha clínica").trim();
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeClinica, claims.sub);
  const token = await issueToken(tenant, claims.email);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/access/token", async (c) => {
  const access = await verifyAccessRequest(c);
  if (!access) return c.json({ error: "Login do Access inválido." }, 401);
  const { tenant } = await findOrCreateTenantForEmail(access.email, "Minha clínica");
  const token = await issueToken(tenant, access.email);
  return c.json({ ok: true, token, tenant });
});

authRoutes.post("/api/auth/access/cadastro", async (c) => {
  const access = await verifyAccessRequest(c);
  if (!access) return c.json({ error: "Login do Access inválido." }, 401);
  const body = await c.req.json().catch(() => null) as { nome_clinica?: string; nome_estudio?: string } | null;
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? "Minha clínica").trim();
  const { tenant, created } = await findOrCreateTenantForEmail(access.email, nomeClinica);
  const token = await issueToken(tenant, access.email);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/tenants", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { nome_clinica?: string; nome_estudio?: string; email?: string } | null;
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? "").trim();
  const email = String(body?.email ?? "").trim().toLowerCase();
  if (nomeClinica.length < 2) return c.json({ error: "Informe o nome da clínica." }, 400);
  const { tenant: novo, created } = await findOrCreateTenantForEmail(email || `${tenant}@facin.app`, nomeClinica);
  return c.json({ ok: true, tenant: novo, created }, created ? 201 : 200);
});

authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  const taken = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenants WHERE tenant_id = ?", [slug],
  ).catch(() => null);
  if (taken) return c.json({ error: "Este endereço já está em uso." }, 409);
  await run("UPDATE tenants SET tenant_id = ? WHERE tenant_id = ?", [slug, tenant]);
  await run("UPDATE tenant_contas SET tenant_id = ? WHERE tenant_id = ?", [slug, tenant]);
  for (const table of SLUG_TABLES) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]).catch(() => null);
  }
  return c.json({ ok: true, tenant: slug });
});

authRoutes.put("/api/auth/senha", async (c) => {
  const owner = await requireOwner(c);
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
  return c.json({ tenant, shopName: settings.nome || "Clínica Piloto" });
});
