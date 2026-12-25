/**
 * requireOwnerStrict aceita só o token do produto (conta ou PIN) assinado
 * com o segredo do próprio tenant. Não existe mais Cloudflare Access: as
 * variáveis CF_ACCESS_* do ambiente não mudam nada (nem abrem, nem fecham).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono, atendimentoNoBanco } from "./test-helpers.ts";
import { run } from "./db.ts";

// Variáveis antigas do Access: ficam no ambiente para provar que não mudam nada.
const ACCESS_ENV = {
  CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
  CF_ACCESS_AUD: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
};

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, FACIN_TENANT_ID: "default", ...envExtra };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, {
      ...init,
      headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) },
    }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req };
}

const auth = (token: string, tenant?: string) => ({
  authorization: `Bearer ${token}`,
  ...(tenant ? { "x-facin-tenant": tenant } : {}),
});

test("owner-strict: token de conta → GET /api/owner/pacientes = 200 sem header do Access", async () => {
  const { req } = setup(ACCESS_ENV);
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "dona@clinica.test",
      senha: "senha123",
      nome_clinica: "Clínica Flor",
    }),
  });
  assert.equal(cad.res.status, 201, JSON.stringify(cad.body));
  const login = await req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dona@clinica.test", senha: "senha123" }),
  });
  assert.equal(login.res.status, 200, JSON.stringify(login.body));
  const token = login.body.token as string;
  const tenant = login.body.tenant as string;

  const pacientes = await req("/api/owner/pacientes", undefined, auth(token, tenant));
  assert.equal(pacientes.res.status, 200, JSON.stringify(pacientes.body));
  assert.ok(Array.isArray(pacientes.body.pacientes));

  const resumo = await req("/api/owner/resumo", undefined, auth(token));
  assert.equal(resumo.res.status, 200, JSON.stringify(resumo.body));
});

test("owner-strict: sem token → 401; token de outro tenant → 401", async () => {
  const { req } = setup(ACCESS_ENV);
  const a = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "a@clinica.test", senha: "senha123", nome_clinica: "Clínica Alfa" }),
  });
  const b = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "b@clinica.test", senha: "senha123", nome_clinica: "Clínica Beta" }),
  });
  assert.equal(a.res.status, 201, JSON.stringify(a.body));
  assert.equal(b.res.status, 201, JSON.stringify(b.body));

  const sem = await req("/api/owner/pacientes", undefined, { authorization: "" });
  assert.equal(sem.res.status, 401);

  const cruzado = await req(
    "/api/owner/pacientes",
    undefined,
    auth(a.body.token as string, b.body.tenant as string),
  );
  assert.equal(cruzado.res.status, 401);

  const fake = `${(a.body.token as string).split(".").slice(0, 2).join(".")}.assinatura-falsa`;
  const bad = await req("/api/owner/pacientes", undefined, auth(fake, a.body.tenant as string));
  assert.equal(bad.res.status, 401);
});

test("owner-strict: sessão por PIN → 200 (variáveis do Access não mudam nada)", async () => {
  const segredo = "suporte-segredo-de-teste-com-32-chars";
  const { req } = setup({ ...ACCESS_ENV, FACIN_SUPORTE_TOKEN: segredo });
  const setupPin = await req("/api/owner/setup", {
    method: "POST",
    body: JSON.stringify({ pin: "654321" }),
  }, { "x-facin-suporte": segredo });
  assert.equal(setupPin.res.status, 200, JSON.stringify(setupPin.body));
  const login = await req("/api/owner/login", {
    method: "POST",
    body: JSON.stringify({ pin: "654321" }),
  });
  assert.equal(login.res.status, 200, JSON.stringify(login.body));
  const token = login.body.token as string;
  const pacientes = await req("/api/owner/pacientes", undefined, auth(token, "default"));
  assert.equal(pacientes.res.status, 200, JSON.stringify(pacientes.body));
  const me = await req("/api/owner/me", undefined, auth(token));
  assert.equal(me.res.status, 200, JSON.stringify(me.body));
  assert.equal(me.body.iss, "facin");
  assert.equal(me.body.tenant, "default");
});

test("owner-strict: ajustes mostram tenants.nome quando configuracoes.nome está vazio e salvam nesse campo", async () => {
  const { req } = setup(ACCESS_ENV);
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "nome@clinica.test",
      senha: "senha123",
      nome_clinica: "Clínica Nome Cheio",
    }),
  });
  assert.equal(cad.res.status, 201, JSON.stringify(cad.body));
  const token = cad.body.token as string;
  const tenant = cad.body.tenant as string;

  const vazio = await req("/api/settings", undefined, auth(token, tenant));
  assert.equal(vazio.res.status, 200, JSON.stringify(vazio.body));
  assert.equal(vazio.body.nome, "Clínica Nome Cheio");

  await run("INSERT INTO configuracoes (tenant_id, nome) VALUES (?, '') ON CONFLICT(tenant_id) DO UPDATE SET nome = ''", [tenant]);
  const limpo = await req("/api/settings", undefined, auth(token, tenant));
  assert.equal(limpo.body.nome, "Clínica Nome Cheio");

  const put = await req("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ ...limpo.body, nome: "Clínica Nome Salvo" }),
  }, auth(token, tenant));
  assert.equal(put.res.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.settings.nome, "Clínica Nome Salvo");

  const again = await req("/api/settings", undefined, auth(token, tenant));
  assert.equal(again.body.nome, "Clínica Nome Salvo");
});

test("owner-strict: sem credencial 401, com ou sem as variáveis do Access; rotas públicas seguem 200", async () => {
  for (const env of [ACCESS_ENV, {}]) {
    const { req: r } = setup(env);
    assert.equal((await r("/api/owner/resumo", undefined, { authorization: "" })).res.status, 401);
    assert.equal((await r("/api/owner/caixa", undefined, { authorization: "" })).res.status, 401);
  }
  const { req } = setup(ACCESS_ENV);
  const pub = await req("/api/public/tipos");
  assert.equal(pub.res.status, 200);
  assert.ok(pub.body.tipos.length >= 4);
});
