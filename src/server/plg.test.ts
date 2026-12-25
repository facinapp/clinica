/**
 * PLG da clínica: contador na conclusão, carência, isolamento e marca.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { comoDono, atendimentoNoBanco } from "./test-helpers.ts";
import { bindDatabase, run } from "./db.ts";
import {
  definirPlano, lerPlano, mesSaoPaulo, registrarConclusao, usoPorTenant, avaliarPlano, PLG,
} from "./lib/plg.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return isoOf(d);
}

function setup() {
  const { db, sqlite } = makeTestDb();
  bindDatabase(db);
  const app = createApp();
  const env = { DB: db as never, FACIN_SHOP_NAME: "Clínica Piloto", FACIN_TENANT_ID: "default" };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, {
      ...init,
      headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) },
    }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, env, app, db };
}

const auth = (token: string, tenant?: string) => ({
  authorization: `Bearer ${token}`,
  ...(tenant ? { "x-facin-tenant": tenant } : {}),
});

test("PLG: mês de São Paulo vira na meia-noite local, não em UTC", () => {
  assert.equal(mesSaoPaulo(new Date("2026-03-01T02:30:00Z")), "2026-02");
  assert.equal(mesSaoPaulo(new Date("2026-03-01T03:30:00Z")), "2026-03");
});

test("PLG: 80% avisa, teto real é 50, carência permite e o fim pausa só a criação", () => {
  const agora = new Date("2026-06-15T15:00:00Z");
  const livre = avaliarPlano({
    plano: "gratis", uso: 10, carenciaMes: null, carenciaAte: null, mes: "2026-06", agora,
  });
  assert.equal(livre.fase, "livre");
  assert.equal(livre.podeCriar, true);
  assert.equal(livre.teto, PLG.tetoAtendimentosGratis);

  const aviso = avaliarPlano({
    plano: "gratis", uso: 40, carenciaMes: null, carenciaAte: null, mes: "2026-06", agora,
  });
  assert.equal(aviso.fase, "aviso");
  assert.equal(aviso.podeCriar, true);

  const noMeio = avaliarPlano({
    plano: "gratis",
    uso: 50,
    carenciaMes: "2026-06",
    carenciaAte: "2026-06-18T15:00:00.000Z",
    mes: "2026-06",
    agora,
  });
  assert.equal(noMeio.fase, "carencia");
  assert.equal(noMeio.podeCriar, true);

  const fim = avaliarPlano({
    plano: "gratis",
    uso: 50,
    carenciaMes: "2026-06",
    carenciaAte: "2026-06-15T14:00:00.000Z",
    mes: "2026-06",
    agora,
  });
  assert.equal(fim.fase, "pausado");
  assert.equal(fim.podeCriar, false);

  const pago = avaliarPlano({
    plano: "pago", uso: 400, carenciaMes: "2026-06", carenciaAte: "2026-06-01T00:00:00.000Z", mes: "2026-06", agora,
  });
  assert.equal(pago.fase, "pago");
  assert.equal(pago.podeCriar, true);
  assert.equal(pago.teto, null);
});

test("PLG: contador sobe só na conclusão, uma vez, e o mês novo começa do zero", async () => {
  setup();
  const jan = new Date("2026-01-15T15:00:00Z");
  const fev = new Date("2026-02-15T15:00:00Z");
  const primeiro = await registrarConclusao("default", 11, jan);
  assert.equal(primeiro.contou, true);
  assert.equal(primeiro.uso, 1);
  const deNovo = await registrarConclusao("default", 11, jan);
  assert.equal(deNovo.contou, false);
  assert.equal(deNovo.uso, 1);
  const outroMes = await registrarConclusao("default", 12, fev);
  assert.equal(outroMes.contou, true);
  assert.equal(outroMes.uso, 1);
  assert.equal(await usoPorTenant("default", "2026-01"), 1);
  assert.equal(await usoPorTenant("default", "2026-02"), 1);
});

test("PLG: criar atendimento não conta; concluir conta; repetir a conclusão não conta", async () => {
  const { req, db } = setup();
  const data = nextWorkday();
  const criado = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Paciente PLG", telefone: "(81) 99999-1111",
      tipo_id: 1, profissional_id: 1, data, hora: "08:00", termo_aceito: true,
    }),
  });
  assert.equal(criado.res.status, 201, JSON.stringify(criado.body));
  const antes = await req("/api/owner/plano");
  assert.equal(antes.body.uso, 0);

  const id = (await atendimentoNoBanco(db, criado.body.identifier)).id as number;
  await req(`/api/owner/atendimentos/${id}/check-in`, { method: "POST", body: "{}" });
  await req(`/api/owner/atendimentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "em_atendimento" }),
  });
  const ok = await req(`/api/owner/atendimentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(ok.res.status, 200, JSON.stringify(ok.body));
  const depois = await req("/api/owner/plano");
  assert.equal(depois.body.uso, 1);

  const repetiu = await registrarConclusao("default", id);
  assert.equal(repetiu.contou, false);
  assert.equal((await req("/api/owner/plano")).body.uso, 1);
});

test("PLG: visita também conclui e conta uma vez só", async () => {
  const { req, db } = setup();
  const data = nextWorkday();
  const criado = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Visita PLG", telefone: "(81) 98888-1111",
      tipo_id: 1, profissional_id: 1, data, hora: "09:00", termo_aceito: true,
    }),
  });
  const id = (await atendimentoNoBanco(db, criado.body.identifier)).id as number;
  await req(`/api/owner/atendimentos/${id}/check-in`, { method: "POST", body: "{}" });
  const visita = await req(`/api/owner/atendimentos/${id}/visita`, {
    method: "POST",
    body: JSON.stringify({ diagnostico: "Resfriado", forma_pagamento: "dinheiro" }),
  });
  assert.equal(visita.res.status, 201, JSON.stringify(visita.body));
  assert.equal((await req("/api/owner/plano")).body.uso, 1);
  const segunda = await req(`/api/owner/atendimentos/${id}/visita`, {
    method: "POST",
    body: JSON.stringify({ diagnostico: "Outra", forma_pagamento: "dinheiro" }),
  });
  assert.equal(segunda.res.status, 409);
  assert.equal((await req("/api/owner/plano")).body.uso, 1);
});

test("PLG: teto abre carência sem bloquear; fim da carência bloqueia só criação nova", async () => {
  const { req, db } = setup();
  const data = nextWorkday();
  const marcado = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Ja Marcado", telefone: "(81) 97777-1111",
      tipo_id: 1, profissional_id: 1, data, hora: "10:00", termo_aceito: true,
    }),
  });
  assert.equal(marcado.res.status, 201);
  const id = (await atendimentoNoBanco(db, marcado.body.identifier)).id as number;
  const mes = mesSaoPaulo();
  const futuro = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  await run(
    `INSERT INTO uso_mensal (tenant_id, mes, atendimentos) VALUES ('default', ?, 50)
     ON CONFLICT(tenant_id, mes) DO UPDATE SET atendimentos = 50`,
    [mes],
  );
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, origem, carencia_mes, carencia_ate)
     VALUES ('default', 'gratis', 'manual', ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET plano = 'gratis', carencia_mes = excluded.carencia_mes, carencia_ate = excluded.carencia_ate`,
    [mes, futuro],
  );
  const durante = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Durante Carencia", telefone: "(81) 97777-2222",
      tipo_id: 1, profissional_id: 2, data, hora: "08:30", termo_aceito: true,
    }),
  });
  assert.equal(durante.res.status, 201, JSON.stringify(durante.body));
  const aviso = await req("/api/owner/plano");
  assert.equal(aviso.body.fase, "carencia");
  assert.equal(aviso.body.pode_criar, true);

  const passado = new Date(Date.now() - 60 * 1000).toISOString();
  await run(
    "UPDATE tenant_plano SET carencia_ate = ? WHERE tenant_id = 'default'",
    [passado],
  );
  const bloqueado = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Depois", telefone: "(81) 97777-3333",
      tipo_id: 1, profissional_id: 2, data, hora: "09:30", termo_aceito: true,
    }),
  });
  assert.equal(bloqueado.res.status, 403);
  assert.match(String(bloqueado.body.error), /carência acabou/i);

  await req(`/api/owner/atendimentos/${id}/check-in`, { method: "POST", body: "{}" });
  const segue = await req(`/api/owner/atendimentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "em_atendimento" }),
  });
  assert.equal(segue.res.status, 200);
  const conclui = await req(`/api/owner/atendimentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(conclui.res.status, 200, JSON.stringify(conclui.body));
  const caixa = await req(`/api/owner/caixa?data=${data}`);
  assert.equal(caixa.res.status, 200);
});

test("PLG: plano pago não bloqueia e a marca some da página pública", async () => {
  const { req, db } = setup();
  const lojaGratis = await req("/api/public/loja");
  assert.equal(lojaGratis.body.mostrar_marca, true);
  assert.match(String(lojaGratis.body.marca), /facin\.app/);

  // O dono não ativa o pago pelo painel: só o thelinkpays ou o suporte.
  const negado = await req("/api/owner/plano", {
    method: "POST",
    body: JSON.stringify({ plano: "pago" }),
  });
  assert.equal(negado.res.status, 403, JSON.stringify(negado.body));
  assert.equal((await lerPlano("default")).plano, "gratis");
  const ativa = { body: await definirPlano("default", "pago") };
  assert.equal(ativa.body.plano, "pago");
  assert.equal(ativa.body.pode_criar, true);
  assert.equal(ativa.body.mostrar_marca, false);
  assert.equal((await req("/api/public/loja")).body.mostrar_marca, false);

  const mes = mesSaoPaulo();
  await run(
    `INSERT INTO uso_mensal (tenant_id, mes, atendimentos) VALUES ('default', ?, 80)
     ON CONFLICT(tenant_id, mes) DO UPDATE SET atendimentos = 80`,
    [mes],
  );
  await run(
    `UPDATE tenant_plano SET carencia_mes = ?, carencia_ate = ? WHERE tenant_id = 'default'`,
    [mes, new Date(Date.now() - 1000).toISOString()],
  );
  const data = nextWorkday();
  const criado = await req("/api/public/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Pago Livre", telefone: "(81) 96666-1111",
      tipo_id: 1, profissional_id: 1, data, hora: "08:00", termo_aceito: true,
    }),
  });
  assert.equal(criado.res.status, 201, JSON.stringify(criado.body));
  const rel = await req("/api/owner/relatorios");
  assert.equal(rel.res.status, 200, JSON.stringify(rel.body));
});

test("PLG: grátis não abre relatório nem Hora de voltar; tenant A não mexe no uso de B", async () => {
  const { req, db } = setup();
  const trava = await req("/api/owner/relatorios");
  assert.equal(trava.res.status, 403);
  const caixa = await req("/api/owner/caixa-avancado");
  assert.equal(caixa.res.status, 403);
  const fila = await req("/api/owner/fila-mensagens");
  assert.equal(fila.res.status, 403);
  const voltar = await req("/api/retencao/retorno");
  assert.equal(voltar.res.status, 403);

  const a = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "a@plg.test", senha: "senha123", nome_clinica: "Clínica Alfa PLG" }),
  });
  const b = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "b@plg.test", senha: "senha123", nome_clinica: "Clínica Beta PLG" }),
  });
  assert.equal(a.res.status, 201, JSON.stringify(a.body));
  assert.equal(b.res.status, 201, JSON.stringify(b.body));
  await registrarConclusao(a.body.tenant as string, 501);
  await registrarConclusao(a.body.tenant as string, 501);
  const planoA = await req("/api/owner/plano", undefined, auth(a.body.token as string, a.body.tenant as string));
  const planoB = await req("/api/owner/plano", undefined, auth(b.body.token as string, b.body.tenant as string));
  assert.equal(planoA.body.uso, 1);
  assert.equal(planoB.body.uso, 0);
  assert.equal(await usoPorTenant(b.body.tenant as string, mesSaoPaulo()), 0);

  const cruzado = await req("/api/owner/plano", undefined, auth(a.body.token as string, b.body.tenant as string));
  assert.equal(cruzado.res.status, 401);
});
