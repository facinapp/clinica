import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { TABELAS_DO_TENANT } from "./routes/auth.ts";

// Proteções antes da venda no thelinkpays (app de SAÚDE, LGPD art. 11): um
// estranho que se cadastra nunca alcança os dados de outra clínica, nenhuma
// rota aberta devolve prontuário, alergias ou observações, o consentimento
// do paciente nunca é presumido e o dono exporta e apaga um paciente.
// Aqui o pedido vai SEM o token automático dos outros testes: cada chamada
// leva só o que o teste passa.

function proximoDiaUtil(dias = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Segredo do suporte nos testes: o PIN do piloto só nasce com ele. */
const SEGREDO_SUPORTE = "suporte-segredo-de-teste-com-32-chars";
const SUPORTE = { "x-facin-suporte": SEGREDO_SUPORTE };

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, FACIN_TENANT_ID: "default", FACIN_SUPORTE_TOKEN: SEGREDO_SUPORTE, ...envExtra };
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    const texto = await res.text();
    let json: Record<string, any> = {};
    try { json = JSON.parse(texto); } catch { /* HTML */ }
    return { status: res.status, body: json, texto, headers: res.headers };
  };
  return { req, sqlite, app, env };
}

let contas = 0;
async function criarClinica(req: ReturnType<typeof setup>["req"], nome: string) {
  const n = ++contas;
  const email = `dono${n}@clinica.com`;
  const r = await req("POST", "/api/auth/cadastro", {
    email, senha: "senha123", nome_clinica: nome,
  }, { "cf-connecting-ip": `198.51.100.${n % 250}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tenant = r.body.tenant as string;
  return { tenant, email, token: r.body.token as string, auth: { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": tenant } };
}

async function primeiros(req: ReturnType<typeof setup>["req"], tenant: string) {
  const t = await req("GET", `/api/public/tipos?tenant=${tenant}`);
  const p = await req("GET", `/api/public/profissionais?tenant=${tenant}`);
  return { tipo: t.body.tipos[0].id as number, profissional: p.body.profissionais[0].id as number };
}

function jwtSemAssinatura(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.`;
}

/* ---------- Login ---------- */

test("google: token forjado com o e-mail do dono não entra; sem GOOGLE_CLIENT_ID, 503", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });

  const desligado = setup();
  const semId = await desligado.req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "x", email: "qualquer@clinica.com", email_verified: true }),
  });
  assert.equal(semId.status, 503);

  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const vitima = await criarClinica(req, "Clínica da Vítima");
  const r = await req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "atacante", email: vitima.email, email_verified: true }),
  });
  assert.equal(r.status, 401);
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(vitima.email) as { google_sub: string };
  assert.equal(conta.google_sub, "");
});

test("setup do PIN: outra clínica dá 404 e uma clínica cadastrada não ganha PIN sem login", async () => {
  const { req, sqlite } = setup();
  const outra = await req("POST", "/api/owner/setup?tenant=clinica-inexistente", { pin: "1234" });
  assert.equal(outra.status, 404);

  const vitima = await criarClinica(req, "Clínica Alvo");
  const ataque = await req("POST", `/api/owner/setup?tenant=${vitima.tenant}`, { pin: "1234" });
  assert.notEqual(ataque.status, 200);
  const row = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(vitima.tenant) as { pin_hash: string };
  assert.equal(row.pin_hash, "");
  const login = await req("POST", `/api/owner/login?tenant=${vitima.tenant}`, { pin: "1234" });
  assert.equal(login.status, 401);

  // Com uma clínica já cadastrada, nem o piloto cria PIN sem login.
  const piloto = await req("POST", "/api/owner/setup", { pin: "1234" });
  assert.equal(piloto.status, 404);

  // O dono logado cria o próprio PIN.
  // PIN novo: 6 a 8 dígitos.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "4321" }, vitima.auth)).status, 400);
  const proprio = await req("POST", "/api/owner/setup", { pin: "654321" }, vitima.auth);
  assert.equal(proprio.status, 200, JSON.stringify(proprio.body));
  const entra = await req("POST", `/api/owner/login?tenant=${vitima.tenant}`, { pin: "654321" });
  assert.equal(entra.status, 200);
});

test("sem token: 401 mesmo sem PIN nem Access; token de outra clínica também 401", async () => {
  const { req } = setup();
  for (const path of ["/api/owner/pacientes", "/api/owner/resumo", "/api/settings", "/api/mensagens", "/api/owner/leitos"]) {
    assert.equal((await req("GET", path)).status, 401, path);
  }
  const a = await criarClinica(req, "Clínica A");
  const b = await criarClinica(req, "Clínica B");
  const cruzado = await req("GET", "/api/owner/pacientes", undefined, { ...a.auth, "x-facin-tenant": b.tenant });
  assert.equal(cruzado.status, 401);
  const cruzadoQuery = await req("GET", `/api/owner/pacientes?tenant=${b.tenant}`, undefined, { authorization: a.auth.authorization });
  assert.equal(cruzadoQuery.status, 401);
});

test("limite: 5 PINs errados dão 429, e o PIN certo fica bloqueado", async () => {
  const { req } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246810" }, SUPORTE)).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "111111" }, { "cf-connecting-ip": `203.0.113.${i}` });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "246810" }, { "cf-connecting-ip": "203.0.113.99" });
  assert.equal(bloqueado.status, 429);
  assert.match(String(bloqueado.body.error), /tente de novo/i);
});

test("limite: 5 senhas erradas dão 429; cadastro tem limite por IP", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Senha");
  for (let i = 0; i < 5; i++) {
    assert.equal((await req("POST", "/api/auth/login", { email: c.email, senha: "errada" })).status, 401);
  }
  assert.equal((await req("POST", "/api/auth/login", { email: c.email, senha: "senha123" })).status, 429);

  const ip = { "cf-connecting-ip": "192.0.2.77" };
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/auth/cadastro", { email: `massa${i}@x.com`, senha: "senha123", nome_clinica: `Massa ${i}` }, ip);
    assert.equal(r.status, 201);
  }
  const sexto = await req("POST", "/api/auth/cadastro", { email: "massa9@x.com", senha: "senha123", nome_clinica: "Massa 9" }, ip);
  assert.equal(sexto.status, 429);
});

test("hash antigo (sal + SHA-256) entra e é trocado por PBKDF2", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Legado");
  const salt = "abcdef0123456789";
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:velha123`))).toString("hex");
  sqlite.prepare("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?").run(`${salt}$${digest}`, c.email);
  const r = await req("POST", "/api/auth/login", { email: c.email, senha: "velha123" });
  assert.equal(r.status, 200);
  const row = sqlite.prepare("SELECT senha_hash FROM tenant_contas WHERE email = ?").get(c.email) as { senha_hash: string };
  assert.match(row.senha_hash, /^pbkdf2\$/);
});

/* ---------- Plano ---------- */

test("plano: o dono não ativa o pago nem extras pelo painel, mesmo sem thelinkpays", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Plano");
  const pago = await req("POST", "/api/owner/plano", { plano: "pago" }, c.auth);
  assert.equal(pago.status, 403);
  const extras = await req("POST", "/api/owner/plano/extras", { profissionais_extras: 30 }, c.auth);
  assert.equal(extras.status, 403);
  const row = sqlite.prepare("SELECT plano FROM tenant_plano WHERE tenant_id = ?").get(c.tenant) as { plano: string } | undefined;
  assert.notEqual(row?.plano, "pago");
});

/* ---------- Isolamento ---------- */

test("isolamento: remarcar com profissional de outra clínica é recusado", async () => {
  const { req, sqlite } = setup();
  const a = await criarClinica(req, "Clínica Um");
  const b = await criarClinica(req, "Clínica Dois");
  const ida = await primeiros(req, a.tenant);
  const idb = await primeiros(req, b.tenant);
  const data = proximoDiaUtil();
  const r = await req("POST", `/api/public/agendamentos?tenant=${a.tenant}`, {
    nome: "Paciente Um", telefone: "(81) 98888-1111", tipo_id: ida.tipo, profissional_id: ida.profissional,
    data, hora: "09:00", termo_aceito: true,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const remarcar = await req("POST", `/api/public/agendamentos/${r.body.identifier}/remarcar?tenant=${a.tenant}`, {
    telefone: "81988881111", data, hora: "10:00", profissional_id: idb.profissional,
  });
  assert.equal(remarcar.status, 400);
  const row = sqlite.prepare("SELECT profissional_id FROM atendimentos WHERE identifier = ? AND tenant_id = ?").get(r.body.identifier, a.tenant) as { profissional_id: number };
  assert.equal(row.profissional_id, ida.profissional);

  // Profissional e tipo de outra clínica no painel também não entram.
  const painel = await req("POST", "/api/owner/atendimentos", {
    nome: "Paciente Dois", telefone: "(81) 98888-2222", tipo_id: ida.tipo, profissional_id: idb.profissional,
    data, hora: "11:00", termo_aceito: true,
  }, a.auth);
  assert.equal(painel.status, 400);
});

test("isolamento: todo JOIN entre tabelas de clínica amarra o tenant_id", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  const arquivos = [
    ...readdirSync(join(here, "lib")).map((f) => join(here, "lib", f)),
    ...readdirSync(join(here, "routes")).map((f) => join(here, "routes", f)),
  ].filter((f) => f.endsWith(".ts"));
  const soltos: string[] = [];
  for (const f of arquivos) {
    for (const linha of readFileSync(f, "utf-8").split("\n")) {
      if (/\bJOIN\b/.test(linha) && !/tenant_id = \w+\.tenant_id/.test(linha)) soltos.push(`${f}: ${linha.trim()}`);
    }
  }
  assert.deepEqual(soltos, []);
});

/* ---------- Rotas públicas sem dado de saúde ---------- */

test("público: agendar e consultar não devolvem alergias, observações, telefone nem nome", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Sigilo");
  const ids = await primeiros(req, c.tenant);
  const novo = await req("POST", "/api/owner/pacientes", {
    name: "Maria Sigilosa", phone: "(81) 97777-1234", alergias: "Dipirona", observacoes: "HIV positivo",
    termo_aceito: true,
  }, c.auth);
  assert.equal(novo.status, 201, JSON.stringify(novo.body));
  const data = proximoDiaUtil();
  const r = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Outro Nome", telefone: "(81) 97777-1234", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data, hora: "09:00", observacoes: "dor no peito", termo_aceito: true,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const proibido = /Dipirona|HIV|dor no peito|Maria|Sigilosa|97777|P-0001/;
  assert.doesNotMatch(JSON.stringify(r.body), proibido);
  // Pela agenda pública ninguém troca o nome de um paciente já cadastrado.
  const pac = sqlite.prepare("SELECT name FROM pacientes WHERE tenant_id = ? AND phone = ?").get(c.tenant, "81977771234") as { name: string };
  assert.equal(pac.name, "Maria Sigilosa");

  // Só o telefone não lista o histórico.
  const soTelefone = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81977771234`);
  assert.equal(soTelefone.status, 400);
  const errado = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81977771234&codigo=ATD-999999`);
  assert.equal(errado.status, 404);
  const certo = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81977771234&codigo=${r.body.identifier}`);
  assert.equal(certo.status, 200);
  assert.equal(certo.body.atendimentos.length, 1);
  assert.deepEqual(Object.keys(certo.body.atendimentos[0]).sort(), [
    "end_time", "identifier", "profissional_name", "scheduled_date", "start_time", "status", "tipo_name",
  ]);
  assert.doesNotMatch(JSON.stringify(certo.body), proibido);

  // Conflito de horário não revela quem está no horário.
  const conflito = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Terceiro", telefone: "(81) 96666-0000", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data, hora: "09:00", termo_aceito: true,
  });
  assert.equal(conflito.status, 409);
  assert.doesNotMatch(JSON.stringify(conflito.body), proibido);

  // Remarcar devolve só o mínimo.
  const remarcado = await req("POST", `/api/public/agendamentos/${r.body.identifier}/remarcar?tenant=${c.tenant}`, {
    telefone: "81977771234", data, hora: "10:00",
  });
  assert.equal(remarcado.status, 200, JSON.stringify(remarcado.body));
  assert.doesNotMatch(JSON.stringify(remarcado.body), proibido);

  // Cancelar exige o código E o telefone.
  const semTelefoneCerto = await req("POST", `/api/public/agendamentos/${r.body.identifier}/cancelar?tenant=${c.tenant}`, { telefone: "81900000000" });
  assert.equal(semTelefoneCerto.status, 404);
});

test("público: chutar códigos de atendimento bloqueia o IP (429) naquela clínica", async () => {
  const { req } = setup();
  const ip = { "cf-connecting-ip": "198.18.0.1" };
  for (let i = 0; i < 20; i++) {
    const r = await req("GET", `/api/public/meus-agendamentos?telefone=81977771234&codigo=ATD-${i + 1}-ABCDEF`, undefined, ip);
    assert.equal(r.status, 404);
  }
  const r = await req("GET", "/api/public/meus-agendamentos?telefone=81977771234&codigo=ATD-50-ABCDEF", undefined, ip);
  assert.equal(r.status, 429);
  // A chave é por clínica: o mesmo IP consulta em outra clínica.
  const outra = await criarClinica(req, "Clínica do Lado");
  const ali = await req("GET", `/api/public/meus-agendamentos?tenant=${outra.tenant}&telefone=81977771234&codigo=ATD-50-ABCDEF`, undefined, ip);
  assert.equal(ali.status, 404);
});

/* ---------- Consentimento ---------- */

test("consentimento: nunca presumido; o painel pergunta e grava data e hora", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Aceite");
  const ids = await primeiros(req, c.tenant);
  const data = proximoDiaUtil();
  const base = { tipo_id: ids.tipo, profissional_id: ids.profissional, data };

  const publicoSem = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    ...base, nome: "Sem Aceite", telefone: "(81) 95555-0001", hora: "08:00",
  });
  assert.equal(publicoSem.status, 400);
  const painelSem = await req("POST", "/api/owner/atendimentos", {
    ...base, nome: "Sem Aceite", telefone: "(81) 95555-0001", hora: "08:00",
  }, c.auth);
  assert.equal(painelSem.status, 400);
  const encaixeSem = await req("POST", "/api/owner/atendimentos", {
    ...base, nome: "Sem Aceite", telefone: "(81) 95555-0001", hora: "08:00", is_encaixe: true,
  }, c.auth);
  assert.equal(encaixeSem.status, 400);
  const pacienteSem = await req("POST", "/api/owner/pacientes", { name: "Sem Aceite", phone: "(81) 95555-0001" }, c.auth);
  assert.equal(pacienteSem.status, 400);
  const nada = sqlite.prepare("SELECT COUNT(*) as n FROM pacientes WHERE tenant_id = ?").get(c.tenant) as { n: number };
  assert.equal(nada.n, 0);

  const painel = await req("POST", "/api/owner/atendimentos", {
    ...base, nome: "Com Aceite", telefone: "(81) 95555-0002", hora: "08:00", termo_aceito: true,
  }, c.auth);
  assert.equal(painel.status, 201, JSON.stringify(painel.body));
  const atd = sqlite.prepare("SELECT termo_aceito, termo_aceito_em, paciente_id FROM atendimentos WHERE id = ?").get(painel.body.atendimento_id) as { termo_aceito: number; termo_aceito_em: string; paciente_id: number };
  assert.equal(atd.termo_aceito, 1);
  assert.match(atd.termo_aceito_em, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  const pac = sqlite.prepare("SELECT consentimento_em, consentimento_origem FROM pacientes WHERE id = ?").get(atd.paciente_id) as { consentimento_em: string; consentimento_origem: string };
  assert.match(pac.consentimento_em, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(pac.consentimento_origem, "painel");

  // Paciente antigo sem aceite: registrar exige a marcação.
  sqlite.prepare("UPDATE pacientes SET consentimento_em = '' WHERE id = ?").run(atd.paciente_id);
  assert.equal((await req("POST", `/api/owner/pacientes/${atd.paciente_id}/consentimento`, {}, c.auth)).status, 400);
  assert.equal((await req("POST", `/api/owner/pacientes/${atd.paciente_id}/consentimento`, { termo_aceito: true }, c.auth)).status, 200);
});

/* ---------- Exportar e apagar paciente ---------- */

async function pacienteComTudo(req: ReturnType<typeof setup>["req"], c: Awaited<ReturnType<typeof criarClinica>>) {
  const ids = await primeiros(req, c.tenant);
  const data = proximoDiaUtil();
  const atd = await req("POST", "/api/owner/atendimentos", {
    nome: "Joana Prontuário", telefone: "(81) 94444-0001", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data, hora: "08:00", termo_aceito: true,
  }, c.auth);
  assert.equal(atd.status, 201, JSON.stringify(atd.body));
  const id = atd.body.atendimento_id as number;
  await req("POST", `/api/owner/atendimentos/${id}/check-in`, {}, c.auth);
  await req("PATCH", `/api/owner/atendimentos/${id}/status`, { status: "em_atendimento" }, c.auth);
  const visita = await req("POST", `/api/owner/atendimentos/${id}/visita`, {
    queixa: "febre", diagnostico: "Dengue suspeita", receita: "Paracetamol", forma_pagamento: "pix",
  }, c.auth);
  assert.equal(visita.status, 201, JSON.stringify(visita.body));
  const leitos = await req("GET", "/api/owner/leitos", undefined, c.auth);
  const leito = leitos.body.leitos[0].id as number;
  const adm = await req("POST", "/api/owner/leitos/admitir", { leito_id: leito, atendimento_id: id }, c.auth);
  assert.equal(adm.status, 201, JSON.stringify(adm.body));
  const msg = await req("POST", "/api/mensagens", { titulo: "Aviso", mensagem: "Olá {nome}" }, c.auth);
  assert.equal(msg.status, 201, JSON.stringify(msg.body));
  const row = await req("GET", "/api/owner/pacientes?q=Joana", undefined, c.auth);
  return { pacienteId: row.body.pacientes[0].id as number, atendimentoId: id, leito };
}

test("exportar: JSON com tudo do paciente, só com o token da própria clínica", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Exporta");
  const outra = await criarClinica(req, "Clínica Curiosa");
  const { pacienteId } = await pacienteComTudo(req, c);

  assert.equal((await req("GET", `/api/owner/pacientes/${pacienteId}/exportar`, undefined, { "x-facin-tenant": c.tenant })).status, 401);
  assert.equal((await req("GET", `/api/owner/pacientes/${pacienteId}/exportar`, undefined, outra.auth)).status, 404);

  const r = await req("GET", `/api/owner/pacientes/${pacienteId}/exportar`, undefined, c.auth);
  assert.equal(r.status, 200);
  assert.match(String(r.headers.get("content-disposition")), /attachment; filename="paciente-P-0001\.json"/);
  assert.equal(r.body.paciente.name, "Joana Prontuário");
  assert.ok(r.body.paciente.consentimento_em);
  assert.equal(r.body.atendimentos.length, 1);
  assert.equal(r.body.visitas[0].diagnostico, "Dengue suspeita");
  assert.equal(r.body.internacoes.length, 1);
  assert.ok(r.body.faturamentos.length >= 1);
  assert.ok(Array.isArray(r.body.faturamentos[0].pagamentos));
  assert.equal(r.body.mensagens.length, 1);
  assert.equal(r.body.controladora.tenant, c.tenant);
});

test("excluir paciente: some do painel e perde o contato, mas o prontuário fica guardado e só para leitura", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Apaga");
  const outra = await criarClinica(req, "Clínica Intrusa");
  const { pacienteId, atendimentoId, leito } = await pacienteComTudo(req, c);
  const fica = await req("POST", "/api/owner/pacientes", { name: "Fica Aqui", phone: "(81) 94444-0002", termo_aceito: true }, c.auth);
  assert.equal(fica.status, 201);
  // Um atendimento futuro em aberto do mesmo paciente.
  const ids = await primeiros(req, c.tenant);
  const futuro = await req("POST", "/api/owner/atendimentos", {
    nome: "Joana Prontuário", telefone: "(81) 94444-0001", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(3), hora: "10:00", termo_aceito: true,
  }, c.auth);
  assert.equal(futuro.status, 201, JSON.stringify(futuro.body));

  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, { "x-facin-tenant": c.tenant })).status, 401);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, outra.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, {}, c.auth)).status, 400);

  const conta = (sql: string, ...p: unknown[]) => (sqlite.prepare(sql).get(...p) as { n: number }).n;
  const visitasAntes = conta("SELECT COUNT(*) as n FROM visitas WHERE paciente_id = ?", pacienteId);
  const fatAntes = conta("SELECT COUNT(*) as n FROM faturamentos WHERE paciente_id = ?", pacienteId);
  assert.ok(visitasAntes > 0 && fatAntes > 0);

  const r = await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, c.auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Prontuário (guarda legal de 20 anos) continua no banco.
  assert.equal(conta("SELECT COUNT(*) as n FROM pacientes WHERE id = ?", pacienteId), 1);
  assert.equal(conta("SELECT COUNT(*) as n FROM visitas WHERE paciente_id = ?", pacienteId), visitasAntes);
  assert.equal(conta("SELECT COUNT(*) as n FROM faturamentos WHERE paciente_id = ?", pacienteId), fatAntes);
  assert.equal(conta("SELECT COUNT(*) as n FROM internacoes WHERE paciente_id = ?", pacienteId), 1);
  assert.equal(conta("SELECT COUNT(*) as n FROM atendimentos WHERE paciente_id = ?", pacienteId), 2);
  // O contato some, a comunicação para e o que estava em aberto é cancelado.
  const pac = sqlite.prepare("SELECT name, phone, email, nao_receber_whatsapp, excluido_em FROM pacientes WHERE id = ?").get(pacienteId) as Record<string, unknown>;
  assert.equal(pac.phone, "");
  assert.equal(pac.email, "");
  assert.equal(pac.nao_receber_whatsapp, 1);
  assert.ok(pac.excluido_em);
  assert.equal(conta("SELECT COUNT(*) as n FROM atendimentos WHERE paciente_id = ? AND status IN ('agendado', 'aguardando', 'em_atendimento')", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM internacoes WHERE paciente_id = ? AND status = 'ativa'", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM lembretes_fila WHERE atendimento_id = ?", atendimentoId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM mensagem_envios WHERE paciente_id = ?", pacienteId), 0);
  const l = sqlite.prepare("SELECT status FROM leitos WHERE id = ?").get(leito) as { status: string };
  assert.equal(l.status, "livre");

  // Escondido do painel e só para leitura; a exportação ainda traz tudo.
  const lista = await req("GET", "/api/owner/pacientes", undefined, c.auth);
  assert.deepEqual(lista.body.pacientes.map((p: { name: string }) => p.name), ["Fica Aqui"]);
  assert.equal((await req("GET", `/api/owner/pacientes/${pacienteId}`, undefined, c.auth)).status, 404);
  assert.equal((await req("PUT", `/api/owner/pacientes/${pacienteId}`, { name: "Mudou" }, c.auth)).status, 404);
  assert.equal((sqlite.prepare("SELECT name FROM pacientes WHERE id = ?").get(pacienteId) as { name: string }).name, "Joana Prontuário");
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, c.auth)).status, 404);
  const exp = await req("GET", `/api/owner/pacientes/${pacienteId}/exportar`, undefined, c.auth);
  assert.equal(exp.status, 200);
  assert.equal(exp.body.visitas[0].diagnostico, "Dengue suspeita");

  // Quem agenda depois com o mesmo telefone vira outro cadastro (não reabre o excluído).
  const novo = await req("POST", "/api/owner/pacientes", { name: "Depois", phone: "(81) 94444-0003", termo_aceito: true }, c.auth);
  assert.equal(novo.status, 201, JSON.stringify(novo.body));
  assert.equal(novo.body.mrn, "P-0003");
  const reagenda = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Joana Nova", telefone: "(81) 94444-0001", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(4), hora: "11:00", termo_aceito: true,
  });
  assert.equal(reagenda.status, 201, JSON.stringify(reagenda.body));
  assert.equal(conta("SELECT COUNT(*) as n FROM atendimentos WHERE paciente_id = ?", pacienteId), 2);
});

/* ---------- Pix, nome e identificadores ---------- */

test("pix: clínica sem chave não recebe o Pix do Worker; com a própria chave, recebe a dela", async () => {
  const { req } = setup({ FACIN_PIX_CHAVE: "piloto@facin.app", FACIN_PIX_NOME: "Piloto", FACIN_PIX_CIDADE: "RECIFE", FACIN_SHOP_NAME: "Clínica Piloto" });
  const c = await criarClinica(req, "Clínica Sem Pix");
  const ids = await primeiros(req, c.tenant);
  assert.equal((await req("PUT", "/api/settings", { sinal_tipo: "fixo", sinal_valor: 20 }, c.auth)).status, 200);
  const loja = await req("GET", `/api/public/loja?tenant=${c.tenant}`);
  assert.equal(loja.body.pix.configurado, false);
  assert.equal(loja.body.nome, "Clínica Sem Pix");
  const r = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Paga Sinal", telefone: "(81) 93333-0001", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "08:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.pix_payload, "");
  assert.doesNotMatch(JSON.stringify(r.body), /piloto@facin\.app/);

  assert.equal((await req("PUT", "/api/settings", { pix_chave: "não é chave" }, c.auth)).status, 400);
  assert.equal((await req("PUT", "/api/settings", { pix_chave: "dono@clinica.com", pix_nome: "Dono", pix_cidade: "OLINDA" }, c.auth)).status, 200);
  const r2 = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Paga Sinal", telefone: "(81) 93333-0001", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.match(String(r2.body.pix_payload), /dono@clinica\.com/);
  assert.doesNotMatch(String(r2.body.pix_payload), /piloto@facin\.app/);
});

test("identificadores: atendimentos e prontuários criados ao mesmo tempo não colidem", async () => {
  const { req } = setup();
  const a = await criarClinica(req, "Clínica Corrida");
  const b = await criarClinica(req, "Clínica Paralela");
  const ida = await primeiros(req, a.tenant);
  const idb = await primeiros(req, b.tenant);
  const data = proximoDiaUtil();
  // Uma hora de distância: o primeiro tipo dura 40 min (meia hora sobreporia).
  const horas = ["08:00", "09:00", "10:00", "11:00", "14:00", "15:00"];
  const pedidos = horas.flatMap((hora, i) => [
    req("POST", `/api/public/agendamentos?tenant=${a.tenant}`, {
      nome: `A ${i}`, telefone: `(81) 9200${i}-0000`, tipo_id: ida.tipo, profissional_id: ida.profissional, data, hora, termo_aceito: true,
    }),
    req("POST", `/api/public/agendamentos?tenant=${b.tenant}`, {
      nome: `B ${i}`, telefone: `(81) 9300${i}-0000`, tipo_id: idb.tipo, profissional_id: idb.profissional, data, hora, termo_aceito: true,
    }),
  ]);
  const res = await Promise.all(pedidos);
  for (const r of res) assert.equal(r.status, 201, JSON.stringify(r.body));
  const codigos = res.map((r) => r.body.identifier as string);
  assert.equal(new Set(codigos).size, codigos.length, codigos.join(","));

  const pacientes = await Promise.all([1, 2, 3, 4, 5].map((i) =>
    req("POST", "/api/owner/pacientes", { name: `Simultâneo ${i}`, phone: `(81) 9100${i}-0000`, termo_aceito: true }, a.auth)));
  for (const r of pacientes) assert.equal(r.status, 201, JSON.stringify(r.body));
  const mrns = pacientes.map((r) => r.body.mrn as string);
  assert.equal(new Set(mrns).size, mrns.length, mrns.join(","));
});

/* ---------- Troca de endereço ---------- */

test("slug: move TODAS as tabelas (inclusive prontuário), uma vez só e antes do pago", async () => {
  const { req, sqlite } = setup();
  // A lista cobre toda tabela do schema que tem tenant_id.
  const tabelas = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map((t) => t.name)
    .filter((t) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).some((col) => col.name === "tenant_id"))
    .filter((t) => t !== "tenants");
  assert.deepEqual([...tabelas].sort(), [...TABELAS_DO_TENANT].sort());

  const c = await criarClinica(req, "Clínica Velha");
  const { pacienteId } = await pacienteComTudo(req, c);
  // Linha solta de plano do endereço novo (sem nada mais dele) é a única
  // coisa que a troca limpa; ela não pode travar a troca.
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES ('clinica-nova', 'gratis')").run();
  const contagem = (tenant: string) => Object.fromEntries(TABELAS_DO_TENANT.map((t) => [
    t, (sqlite.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE tenant_id = ?`).get(tenant) as { n: number }).n,
  ]));
  const antes = contagem(c.tenant);
  assert.ok(antes.visitas > 0 && antes.internacoes > 0 && antes.faturamentos > 0);

  const r = await req("POST", "/api/auth/slug", { slug: "clinica-nova" }, c.auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.token);
  const depois = contagem("clinica-nova");
  // O endereço antigo fica registrado (reservado) em nome da clínica.
  antes.slugs_antigos = 1;
  antes.tenant_plano = Math.max(antes.tenant_plano, 1);
  depois.tenant_plano = Math.max(depois.tenant_plano, 1);
  assert.deepEqual(depois, antes);
  for (const n of Object.values(contagem(c.tenant))) assert.equal(n, 0);

  // Com o token novo, o prontuário segue lá e o próximo MRN não repete.
  const novo = { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": "clinica-nova" };
  const pac = await req("GET", `/api/owner/pacientes/${pacienteId}`, undefined, novo);
  assert.equal(pac.status, 200);
  assert.equal(pac.body.visitas[0].diagnostico, "Dengue suspeita");
  const outro = await req("POST", "/api/owner/pacientes", { name: "Novo", phone: "(81) 94444-0009", termo_aceito: true }, novo);
  assert.equal(outro.body.mrn, "P-0002");

  // Segunda troca: 403.
  assert.equal((await req("POST", "/api/auth/slug", { slug: "clinica-novissima" }, novo)).status, 403);

  // Plano pago: 403.
  const p = await criarClinica(req, "Clínica Paga");
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES (?, 'pago') ON CONFLICT(tenant_id) DO UPDATE SET plano = 'pago'").run(p.tenant);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "clinica-paga-2" }, p.auth)).status, 403);

  // Sem linha em tenants: 403.
  const s = await criarClinica(req, "Clínica Sem Linha");
  sqlite.prepare("DELETE FROM tenants WHERE tenant_id = ?").run(s.tenant);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "clinica-sem-linha-2" }, s.auth)).status, 403);
});

/* ---------- Rodada 2 (revisão independente) ---------- */

// Clínica antiga, criada pelo PIN antes do cadastro: tem acesso, pacientes e
// prontuário, mas não tem linha em `tenants`.
async function clinicaOrfa(sqlite: ReturnType<typeof setup>["sqlite"], slug: string) {
  const { hashPin, generateJwtSecret } = await import("./core/cripto.ts");
  const segredo = generateJwtSecret();
  sqlite.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)").run(slug, await hashPin("8642"), segredo);
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome, whatsapp) VALUES (?, 'Clínica Antiga', '')").run(slug);
  sqlite.prepare("INSERT INTO profissionais (tenant_id, name) VALUES (?, 'Dra. Antiga')").run(slug);
  sqlite.prepare("INSERT INTO pacientes (tenant_id, mrn, name, phone) VALUES (?, 'P-0001', 'Paciente Antigo', '81911112222')").run(slug);
  const contar = () => Object.fromEntries(TABELAS_DO_TENANT.map((t) => [
    t, (sqlite.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE tenant_id = ?`).get(slug) as { n: number }).n,
  ]));
  return { segredo, contar };
}

test("B1 troca de endereço: clínica antiga sem linha em tenants não é apagada nem tomada (409)", async () => {
  const { req, sqlite } = setup();
  const orfa = await clinicaOrfa(sqlite, "clinica-antiga");
  const antes = orfa.contar();
  const atacante = await criarClinica(req, "Clínica do Atacante");
  const r = await req("POST", "/api/auth/slug", { slug: "clinica-antiga" }, atacante.auth);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  assert.deepEqual(orfa.contar(), antes);
  const auth = sqlite.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = 'clinica-antiga'").get() as { jwt_secret: string };
  assert.equal(auth.jwt_secret, orfa.segredo);
  // O dono antigo continua entrando pelo PIN, e o atacante segue no endereço dele.
  assert.equal((await req("POST", "/api/owner/login?tenant=clinica-antiga", { pin: "8642" })).status, 200);
  const t = sqlite.prepare("SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?").get(atacante.tenant) as { slug_trocado_em: string };
  assert.equal(t.slug_trocado_em, "");

  // Também em uso: plano pago solto e contador já usado no endereço.
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES ('so-plano-pago', 'pago')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-plano-pago" }, atacante.auth)).status, 409);
  sqlite.prepare("INSERT INTO _meta (key, value) VALUES ('mrn:so-contador', '7')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-contador" }, atacante.auth)).status, 409);
  assert.equal((sqlite.prepare("SELECT plano FROM tenant_plano WHERE tenant_id = 'so-plano-pago'").get() as { plano: string }).plano, "pago");
});

test("B1 cadastro: o nome de uma clínica antiga não entrega o endereço nem o segredo dela", async () => {
  const { req, sqlite } = setup();
  const orfa = await clinicaOrfa(sqlite, "clinica-antiga");
  const antes = orfa.contar();
  const r = await req("POST", "/api/auth/cadastro", {
    email: "novo@x.com", senha: "senha123", nome_clinica: "Clínica Antiga",
  }, { "cf-connecting-ip": "192.0.2.10" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.notEqual(r.body.tenant, "clinica-antiga");
  assert.deepEqual(orfa.contar(), antes);
  const auth = sqlite.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = 'clinica-antiga'").get() as { jwt_secret: string };
  assert.equal(auth.jwt_secret, orfa.segredo);
  // O token novo não abre os pacientes da clínica antiga.
  const cruzado = await req("GET", "/api/owner/pacientes", undefined, {
    authorization: `Bearer ${r.body.token}`, "x-facin-tenant": "clinica-antiga",
  });
  assert.equal(cruzado.status, 401);
  // Google com o mesmo nome: idem.
});

test("B1 migração: cria a linha em tenants de toda clínica antiga só com owner_auth", async () => {
  const { readFileSync } = await import("node:fs");
  const { sqlite } = setup();
  await clinicaOrfa(sqlite, "clinica-antiga");
  sqlite.prepare("DELETE FROM tenants WHERE tenant_id = 'clinica-antiga'").run();
  const migracao = readFileSync(new URL("./migrations/002-seguranca.sql", import.meta.url), "utf-8");
  // Instrução por instrução, como no D1; as colunas já existem no schema
  // dos testes ("duplicate column name" é o ALTER já aplicado).
  const instrucoes = migracao.split("\n").filter((l) => !l.startsWith("--")).join("\n")
    .split(";").map((x) => x.trim()).filter(Boolean);
  for (const sql of instrucoes) {
    try { sqlite.exec(sql); } catch (err) {
      if (!/duplicate column name/.test(String((err as Error).message))) throw err;
    }
  }
  const row = sqlite.prepare("SELECT nome, conta_id FROM tenants WHERE tenant_id = 'clinica-antiga'").get() as { nome: string; conta_id: string };
  assert.equal(row.nome, "Clínica Antiga");
  assert.equal(row.conta_id, "clinica-antiga");
});

test("troca de endereço é atômica: falha no meio deixa tudo no endereço antigo", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Atômica");
  await pacienteComTudo(req, c);
  sqlite.exec("CREATE TRIGGER falha BEFORE UPDATE OF tenant_id ON visitas BEGIN SELECT RAISE(ABORT, 'falha'); END;");
  const r = await req("POST", "/api/auth/slug", { slug: "clinica-atomica-2" }, c.auth);
  assert.notEqual(r.status, 200);
  const t = sqlite.prepare("SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?").get(c.tenant) as { slug_trocado_em: string } | undefined;
  assert.ok(t, "a linha de tenants continua no endereço antigo");
  assert.equal(t!.slug_trocado_em, "");
  for (const tabela of TABELAS_DO_TENANT) {
    const n = (sqlite.prepare(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = 'clinica-atomica-2'`).get() as { n: number }).n;
    assert.equal(n, 0, tabela);
  }
  sqlite.exec("DROP TRIGGER falha");
  assert.equal((await req("POST", "/api/auth/slug", { slug: "clinica-atomica-2" }, c.auth)).status, 200);
});

test("conta no thelinkpays: aleatória por clínica e vai junto na troca de endereço", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Conta");
  const conta = (t: string) => (sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = ?").get(t) as { conta_id: string }).conta_id;
  const antes = conta(c.tenant);
  assert.match(antes, /^[0-9a-f-]{36}$/);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "clinica-conta-nova" }, c.auth)).status, 200);
  assert.equal(conta("clinica-conta-nova"), antes);
  // Quem cadastra o nome antigo não pega o endereço (reservado) e ganha
  // outra conta (não herda a assinatura).
  const outro = await criarClinica(req, "Clínica Conta");
  assert.notEqual(outro.tenant, c.tenant);
  assert.notEqual(conta(outro.tenant), antes);
});

test("limite: 30 PINs errados em paralelo, no máximo 5 passam do limite", async () => {
  const { req } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246810" }, SUPORTE)).status, 200);
  const r = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/owner/login", { pin: String(100000 + i) }, { "cf-connecting-ip": `203.0.113.${i}` })));
  const passaram = r.filter((x) => x.status !== 429).length;
  assert.ok(passaram <= 5, `passaram ${passaram}`);
});

test("limite: 30 senhas erradas em paralelo, no máximo 5 conferidas", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Rajada");
  const r = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/auth/login", { email: c.email, senha: `errada${i}` }, { "cf-connecting-ip": `203.0.114.${i}` })));
  assert.ok(r.filter((x) => x.status !== 429).length <= 5);
});

test("público: agendar tem limite por IP (30 por hora), erro de formulário não conta, outro IP passa", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Spam");
  const ids = await primeiros(req, c.tenant);
  const data = proximoDiaUtil(2);
  const ip = { "cf-connecting-ip": "198.18.1.1" };
  const pedido = (i: number, hora: string, nome = `Falso ${i}`) => req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome, telefone: `(81) 93${String(i).padStart(3, "0")}-0000`, tipo_id: ids.tipo,
    profissional_id: ids.profissional, data, hora, termo_aceito: true,
  }, ip);
  // 40 formulários com erro (nome curto): 400, e não gastam o limite.
  const erros = await Promise.all(Array.from({ length: 40 }, (_, i) => pedido(i, "08:00", "X")));
  for (const r of erros) assert.equal(r.status, 400);
  assert.equal((await pedido(99, "08:00")).status, 201);
  // 40 pedidos válidos em paralelo: no máximo 30 passam do limite.
  const respostas = await Promise.all(Array.from({ length: 40 }, (_, i) => pedido(100 + i, "09:00")));
  assert.ok(respostas.filter((r) => r.status !== 429).length <= 29, "passou do limite");
  assert.ok(respostas.some((r) => r.status === 429));
  const n = (sqlite.prepare("SELECT COUNT(*) as n FROM atendimentos WHERE tenant_id = ?").get(c.tenant) as { n: number }).n;
  assert.ok(n <= 30, `criados ${n}`);
  // Outro IP agenda normalmente.
  const outro = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Paciente Real", telefone: "(81) 93999-0000", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data, hora: "15:00", termo_aceito: true,
  }, { "cf-connecting-ip": "198.18.1.2" });
  assert.equal(outro.status, 201, JSON.stringify(outro.body));
});

test("público: clínica que não existe responde 404 sem criar linha nenhuma", async () => {
  const { req, sqlite } = setup();
  const conta = () => Object.fromEntries(TABELAS_DO_TENANT.map((t) => [
    t, (sqlite.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE tenant_id = 'nao-existe'`).get() as { n: number }).n,
  ]));
  for (const path of ["/api/public/loja", "/api/public/tipos", "/api/public/profissionais"]) {
    assert.equal((await req("GET", `${path}?tenant=nao-existe`)).status, 404, path);
  }
  const r = await req("POST", "/api/public/agendamentos?tenant=nao-existe", {
    nome: "X Y", telefone: "(81) 90000-0000", tipo_id: 1, profissional_id: 1, data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(r.status, 404);
  for (const n of Object.values(conta())) assert.equal(n, 0);
  const tentativas = (sqlite.prepare("SELECT COUNT(*) as n FROM tentativas_login WHERE chave LIKE 'pub:nao-existe:%'").get() as { n: number }).n;
  assert.equal(tentativas, 0);
});

test("A1 consentimento: agenda pública não grava aceite em paciente já cadastrado", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Termo");
  const ids = await primeiros(req, c.tenant);
  sqlite.prepare("INSERT INTO pacientes (tenant_id, mrn, name, phone) VALUES (?, 'P-0100', 'Paciente Sem Aceite', '81922223333')").run(c.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Outra Pessoa", telefone: "(81) 92222-3333", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const pac = sqlite.prepare("SELECT name, consentimento_em, consentimento_origem FROM pacientes WHERE tenant_id = ? AND phone = '81922223333'").get(c.tenant) as Record<string, string>;
  assert.deepEqual({ ...pac }, { name: "Paciente Sem Aceite", consentimento_em: "", consentimento_origem: "" });
  // O aceite de quem agendou fica no atendimento.
  const atd = sqlite.prepare("SELECT termo_aceito_em FROM atendimentos WHERE identifier = ?").get(r.body.identifier) as { termo_aceito_em: string };
  assert.match(atd.termo_aceito_em, /^\d{4}-\d{2}-\d{2} /);
  // Aceite legítimo anterior também não é sobrescrito.
  sqlite.prepare("UPDATE pacientes SET consentimento_em = '2026-01-01 10:00:00', consentimento_origem = 'painel' WHERE phone = '81922223333'").run();
  await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Outra Pessoa", telefone: "(81) 92222-3333", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "10:00", termo_aceito: true,
  });
  const depois = sqlite.prepare("SELECT consentimento_em, consentimento_origem FROM pacientes WHERE phone = '81922223333'").get() as Record<string, string>;
  assert.deepEqual({ ...depois }, { consentimento_em: "2026-01-01 10:00:00", consentimento_origem: "painel" });
});

test("consentimento: o painel registra a revogação", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Revoga");
  const novo = await req("POST", "/api/owner/pacientes", { name: "Paciente R", phone: "(81) 92222-4444", termo_aceito: true }, c.auth);
  assert.equal(novo.status, 201);
  const outra = await criarClinica(req, "Clínica Alheia");
  assert.equal((await req("DELETE", `/api/owner/pacientes/${novo.body.id}/consentimento`, undefined, outra.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${novo.body.id}/consentimento`, undefined, c.auth)).status, 200);
  const pac = sqlite.prepare("SELECT consentimento_em, consentimento_origem FROM pacientes WHERE id = ?").get(novo.body.id) as Record<string, string>;
  assert.deepEqual({ ...pac }, { consentimento_em: "", consentimento_origem: "revogado" });
});

test("M1 google: e-mail pré-cadastrado com senha não entra nem liga (409); conta sem senha liga", async (t) => {
  const original = globalThis.fetch;
  let tokenGoogle: Record<string, unknown> = {};
  globalThis.fetch = (async () => new Response(JSON.stringify(tokenGoogle), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const aud = "cliente.apps.googleusercontent.com";
  const valido = (sub: string, email: string) => ({
    aud, iss: "accounts.google.com", email_verified: "true", exp: String(Math.floor(Date.now() / 1000) + 600), sub, email,
  });
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: aud });
  // O atacante cadastra o e-mail da vítima com uma senha dele.
  const armadilha = await criarClinica(req, "Clínica Armadilha");
  tokenGoogle = valido("sub-vitima", armadilha.email);
  const r = await req("POST", "/api/auth/google", { id_token: "x" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(armadilha.email) as { google_sub: string };
  assert.equal(conta.google_sub, "");

  // Conta antiga sem senha nem Google: o Google liga e entra; depois entra pelo sub.
  sqlite.prepare("INSERT INTO tenants (tenant_id, nome) VALUES ('antiga-google', 'Antiga')").run();
  sqlite.prepare("INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES ('antiga-google', 'antiga@x.com', 'Antiga', '', '')").run();
  tokenGoogle = valido("sub-antiga", "antiga@x.com");
  const liga = await req("POST", "/api/auth/google", { id_token: "x" });
  assert.equal(liga.status, 200, JSON.stringify(liga.body));
  assert.equal(liga.body.tenant, "antiga-google");
  const denovo = await req("POST", "/api/auth/google", { id_token: "x" });
  assert.equal(denovo.body.tenant, "antiga-google");

  // Primeira vez pelo Google cria a clínica.
  tokenGoogle = valido("sub-nova", "nova@x.com");
  const nova = await req("POST", "/api/auth/google", { id_token: "x", nome_clinica: "Clínica Google" });
  assert.equal(nova.status, 201, JSON.stringify(nova.body));
});

test("trocar a senha derruba os tokens antigos e devolve um novo", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Sessão");
  const outroAparelho = await req("POST", "/api/auth/login", { email: c.email, senha: "senha123" });
  assert.equal(outroAparelho.status, 200);
  const r = await req("PUT", "/api/auth/senha", { senha: "novasenha1", senha_atual: "senha123" }, c.auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.token);
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, c.auth)).status, 401);
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, {
    authorization: `Bearer ${outroAparelho.body.token}`, "x-facin-tenant": c.tenant,
  })).status, 401);
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, {
    authorization: `Bearer ${r.body.token}`, "x-facin-tenant": c.tenant,
  })).status, 200);
});

test("PIN: com token, não se troca um PIN que já existe", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica PIN");
  assert.equal((await req("POST", "/api/owner/setup", { pin: "135791" }, c.auth)).status, 200);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "999999" }, c.auth)).status, 409);
  assert.equal((await req("POST", `/api/owner/login?tenant=${c.tenant}`, { pin: "135791" })).status, 200);
});

test("M2 CSV do caixa: nome com fórmula sai neutralizado", async () => {
  const { celulaCsv } = await import("./routes/plano.ts");
  assert.equal(celulaCsv('=HYPERLINK("http://x/?"&A1,"clique")'), `"'=HYPERLINK(""http://x/?""&A1,""clique"")"`);
  for (const perigoso of ["+1+1", "-2+3", "@SUM(A1)", "\tx", "\rx"]) {
    assert.ok(celulaCsv(perigoso).replace(/^"/, "").startsWith("'"), perigoso);
  }
  assert.equal(celulaCsv("Maria; Silva"), '"Maria; Silva"');
  assert.equal(celulaCsv(-50), "-50");
  assert.equal(celulaCsv("Maria"), "Maria");
});

test("B7 remarcar: não aceita horário no passado", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Remarca");
  const ids = await primeiros(req, c.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Paciente Remarca", telefone: "(81) 92222-5555", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const ontem = new Date(Date.now() - 7 * 86400000);
  while (ontem.getDay() === 0 || ontem.getDay() === 6) ontem.setDate(ontem.getDate() - 1);
  const passado = `${ontem.getFullYear()}-${String(ontem.getMonth() + 1).padStart(2, "0")}-${String(ontem.getDate()).padStart(2, "0")}`;
  const rem = await req("POST", `/api/public/agendamentos/${r.body.identifier}/remarcar?tenant=${c.tenant}`, {
    telefone: "81922225555", data: passado, hora: "09:00",
  });
  assert.equal(rem.status, 400, JSON.stringify(rem.body));
});

/* ---------- Privacidade ---------- */

test("privacidade: clínica controladora, facin operador, contato do titular", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica <b>Bem</b>");
  await req("PUT", "/api/settings", { whatsapp: "81999990000" }, c.auth);
  const geral = await req("GET", "/privacidade");
  assert.equal(geral.status, 200);
  assert.match(geral.texto, /controladora/);
  assert.match(geral.texto, /operador/);
  assert.match(geral.texto, /art\. 11/);
  assert.match(geral.texto, /usefacin@gmail\.com/);
  const daClinica = await req("GET", `/privacidade?tenant=${c.tenant}`);
  assert.match(daClinica.texto, /Clínica &lt;b&gt;Bem&lt;\/b&gt;/);
  assert.match(daClinica.texto, /81999990000/);
  assert.doesNotMatch(daClinica.texto, /<b>Bem<\/b>/);
});

/* ---------- Rodada 3 (segunda revisão independente) ---------- */

test("R3 google: id plantado na conta de outra clínica não entra com o Google verdadeiro do atacante (409)", async (t) => {
  const original = globalThis.fetch;
  let tokenGoogle: Record<string, unknown> = {};
  globalThis.fetch = (async () => new Response(JSON.stringify(tokenGoogle), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const aud = "cliente.apps.googleusercontent.com";
  const valido = (sub: string, email: string) => ({
    aud, iss: "accounts.google.com", email_verified: "true", exp: String(Math.floor(Date.now() / 1000) + 600), sub, email,
  });
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: aud });
  const vitima = await criarClinica(req, "Clínica Plantada");
  // O código antigo gravou o sub do atacante na conta da vítima.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-atacante' WHERE email = ?").run(vitima.email);
  tokenGoogle = valido("sub-atacante", "atacante@gmail.com");
  const r = await req("POST", "/api/auth/google", { id_token: "x" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  // O dono de verdade, com o e-mail da conta, entra (maiúsculas não importam).
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-dono' WHERE email = ?").run(vitima.email);
  tokenGoogle = valido("sub-dono", vitima.email.toUpperCase());
  const dono = await req("POST", "/api/auth/google", { id_token: "x" });
  assert.equal(dono.status, 200, JSON.stringify(dono.body));
  assert.equal(dono.body.tenant, vitima.tenant);
});

test("R3 google: rajada de tokens do mesmo IP para antes de chamar o Google", async (t) => {
  const original = globalThis.fetch;
  let chamadas = 0;
  globalThis.fetch = (async () => { chamadas++; return new Response("{}", { status: 400 }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const { req } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const ip = { "cf-connecting-ip": "198.18.9.9" };
  const r = await Promise.all(Array.from({ length: 40 }, () => req("POST", "/api/auth/google", { id_token: "x" }, ip)));
  assert.ok(r.some((x) => x.status === 429));
  assert.ok(chamadas <= 20, `chamadas ao Google: ${chamadas}`);
});

test("R3 senha: trocar pede a senha atual (o token do PIN não toma a conta)", async () => {
  const { req } = setup();
  const c = await criarClinica(req, "Clínica Senha");
  assert.equal((await req("POST", "/api/owner/setup", { pin: "135791" }, c.auth)).status, 200);
  const pin = await req("POST", `/api/owner/login?tenant=${c.tenant}`, { pin: "135791" });
  assert.equal(pin.status, 200);
  const doPin = { authorization: `Bearer ${pin.body.token}`, "x-facin-tenant": c.tenant };
  assert.equal((await req("PUT", "/api/auth/senha", { senha: "tomada123" }, doPin)).status, 401);
  assert.equal((await req("PUT", "/api/auth/senha", { senha: "tomada123", senha_atual: "chute" }, doPin)).status, 401);
  assert.equal((await req("POST", "/api/auth/login", { email: c.email, senha: "tomada123" })).status, 401);
  assert.equal((await req("POST", "/api/auth/login", { email: c.email, senha: "senha123" })).status, 200);
  // Com a senha atual, troca.
  assert.equal((await req("PUT", "/api/auth/senha", { senha: "nova12345", senha_atual: "senha123" }, doPin)).status, 200);
});

test("R3 PIN: novo com 6 a 8 dígitos; trocar pede o PIN atual ou a senha; o antigo de 4 ainda entra", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Troca PIN");
  // PIN antigo de 4 dígitos (criado pelo código anterior) continua entrando.
  const { hashPin } = await import("./core/cripto.ts");
  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await hashPin("1234"), c.tenant);
  const antigo = await req("POST", `/api/owner/login?tenant=${c.tenant}`, { pin: "1234" });
  assert.equal(antigo.status, 200);
  const doPin = { authorization: `Bearer ${antigo.body.token}`, "x-facin-tenant": c.tenant };
  // Só o token não troca o PIN.
  assert.equal((await req("PUT", "/api/owner/pin", { pin_novo: "987654" }, doPin)).status, 401);
  assert.equal((await req("PUT", "/api/owner/pin", { pin_novo: "987654", pin_atual: "9999" }, doPin)).status, 401);
  assert.equal((await req("PUT", "/api/owner/pin", { pin_novo: "4321", pin_atual: "1234" }, doPin)).status, 400);
  assert.equal((await req("POST", `/api/owner/login?tenant=${c.tenant}`, { pin: "987654" })).status, 401);
  // Com o PIN atual, troca, derruba o token antigo e devolve um novo.
  const r = await req("PUT", "/api/owner/pin", { pin_novo: "987654", pin_atual: "1234" }, doPin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, doPin)).status, 401);
  const novo = { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": c.tenant };
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, novo)).status, 200);
  // Com a senha da conta também troca.
  assert.equal((await req("PUT", "/api/owner/pin", { pin_novo: "11223344", senha: "senha123" }, novo)).status, 200);
  assert.equal((await req("POST", `/api/owner/login?tenant=${c.tenant}`, { pin: "11223344" })).status, 200);
  // Chutar o PIN atual por esta rota cai no mesmo limite do login.
  const outra = await criarClinica(req, "Clínica Chute");
  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await hashPin("246810"), outra.tenant);
  const chutes = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    req("PUT", "/api/owner/pin", { pin_novo: "135799", pin_atual: String(100000 + i) }, outra.auth)));
  assert.ok(chutes.filter((x) => x.status !== 429).length <= 5);
});

test("R3 setup do piloto: sem o segredo do suporte, 404 mesmo numa instalação nova", async () => {
  const semSegredo = setup({ FACIN_SUPORTE_TOKEN: "" });
  assert.equal((await semSegredo.req("POST", "/api/owner/setup", { pin: "123456" })).status, 404);
  assert.equal((await semSegredo.req("POST", "/api/owner/setup", { pin: "123456" }, SUPORTE)).status, 404);
  const { req, sqlite } = setup();
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" })).status, 404);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-suporte": "errado" })).status, 404);
  assert.equal((sqlite.prepare("SELECT COUNT(*) as n FROM owner_auth").get() as { n: number }).n, 0);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" }, SUPORTE)).status, 200);
  // O segredo do suporte não cria PIN de outra clínica.
  assert.equal((await req("POST", "/api/owner/setup?tenant=outra", { pin: "123456" }, SUPORTE)).status, 404);
});

test("R3 código: final aleatório; com o telefone e o próprio código não se acha o do vizinho; código antigo recusado", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Código");
  const ids = await primeiros(req, c.tenant);
  const data = proximoDiaUtil();
  const telefone = "(81) 95555-0001";
  const meu = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Atacante", telefone, tipo_id: ids.tipo, profissional_id: ids.profissional, data, hora: "08:00", termo_aceito: true,
  });
  assert.equal(meu.status, 201, JSON.stringify(meu.body));
  const vizinho = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Vítima", telefone, tipo_id: ids.tipo, profissional_id: ids.profissional, data, hora: "10:00", termo_aceito: true,
  }, { "cf-connecting-ip": "198.18.7.7" });
  assert.equal(vizinho.status, 201);
  const m = /^ATD-(\d+)-([2-9A-HJ-NP-Z]{6})$/.exec(meu.body.identifier);
  assert.ok(m, meu.body.identifier);
  const n = Number(m![1]);
  // O número seguinte com o meu final, e o número sozinho: nada.
  for (const chute of [`ATD-${n + 1}-${m![2]}`, `ATD-${n + 1}`, `ATD-${n - 1}`]) {
    const r = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81955550001&codigo=${chute}`);
    assert.equal(r.status, 404, chute);
    const cancel = await req("POST", `/api/public/agendamentos/${chute}/cancelar?tenant=${c.tenant}`, { telefone: "81955550001" });
    assert.equal(cancel.status, 404, chute);
  }
  const st = sqlite.prepare("SELECT status FROM atendimentos WHERE identifier = ?").get(vizinho.body.identifier) as { status: string };
  assert.equal(st.status, "agendado");
  // Código antigo (só o número): recusado com orientação, e o dono ainda vê no painel.
  sqlite.prepare("UPDATE atendimentos SET identifier = 'ATD-77' WHERE identifier = ?").run(vizinho.body.identifier);
  const antigo = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81955550001&codigo=ATD-77`);
  assert.equal(antigo.status, 404);
  assert.match(String(antigo.body.error), /formato antigo.*clínica/i);
  const painel = await req("GET", `/api/owner/atendimentos?data=${data}`, undefined, c.auth);
  assert.ok(JSON.stringify(painel.body).includes("ATD-77"));
  // O próprio código, minúsculo ou não, funciona.
  const certo = await req("GET", `/api/public/meus-agendamentos?tenant=${c.tenant}&telefone=81955550001&codigo=${meu.body.identifier.toLowerCase()}`);
  assert.equal(certo.status, 200);
});

test("R3 endereço antigo: fica reservado depois da troca; vitrine nele responde 404 sem criar linhas", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Mudou");
  const antigo = c.tenant;
  const r = await req("POST", "/api/auth/slug", { slug: "clinica-mudou-nova" }, c.auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Cadastro com o mesmo nome não recebe o endereço antigo.
  const outro = await criarClinica(req, "Clínica Mudou");
  assert.notEqual(outro.tenant, antigo);
  // Troca de endereço para o antigo de outra clínica: 409.
  assert.equal((await req("POST", "/api/auth/slug", { slug: antigo }, outro.auth)).status, 409);
  // Vitrine e agenda no endereço antigo: 404, nada criado.
  assert.equal((await req("GET", `/api/public/loja?tenant=${antigo}`)).status, 404);
  const ids = await primeiros(req, "clinica-mudou-nova");
  const ag = await req("POST", `/api/public/agendamentos?tenant=${antigo}`, {
    nome: "Paciente Link Velho", telefone: "(81) 95555-0009", tipo_id: ids.tipo, profissional_id: ids.profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(ag.status, 404);
  for (const t of TABELAS_DO_TENANT) {
    const n = (sqlite.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE tenant_id = ?`).get(antigo) as { n: number }).n;
    assert.equal(n, 0, t);
  }
  const reserva = sqlite.prepare("SELECT tenant_id FROM slugs_antigos WHERE slug = ?").get(antigo) as { tenant_id: string };
  assert.equal(reserva.tenant_id, "clinica-mudou-nova");
});

test("R3 corrida: dois agendamentos no mesmo horário em paralelo, só um entra; remarcar idem", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Corrida Horário");
  const ids = await primeiros(req, c.tenant);
  const data = proximoDiaUtil(2);
  const r = await Promise.all(Array.from({ length: 5 }, (_, i) => req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: `Paciente ${i}`, telefone: `(81) 9400${i}-0000`, tipo_id: ids.tipo, profissional_id: ids.profissional,
    data, hora: "09:00", termo_aceito: true,
  }, { "cf-connecting-ip": `198.18.5.${i}` })));
  assert.equal(r.filter((x) => x.status === 201).length, 1, r.map((x) => x.status).join(","));
  for (const x of r.filter((y) => y.status !== 201)) assert.equal(x.status, 409);
  const ativos = (sqlite.prepare("SELECT COUNT(*) as n FROM atendimentos WHERE tenant_id = ? AND scheduled_date = ? AND status = 'agendado'").get(c.tenant, data) as { n: number }).n;
  assert.equal(ativos, 1);
  // Dois atendimentos remarcados ao mesmo tempo para o mesmo horário livre.
  const a = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Remarca A", telefone: "(81) 94100-0000", tipo_id: ids.tipo, profissional_id: ids.profissional, data, hora: "11:00", termo_aceito: true,
  });
  const b = await req("POST", `/api/public/agendamentos?tenant=${c.tenant}`, {
    nome: "Remarca B", telefone: "(81) 94200-0000", tipo_id: ids.tipo, profissional_id: ids.profissional, data, hora: "13:00", termo_aceito: true,
  });
  const rem = await Promise.all([
    req("POST", `/api/public/agendamentos/${a.body.identifier}/remarcar?tenant=${c.tenant}`, { telefone: "81941000000", data, hora: "15:00" }),
    req("POST", `/api/public/agendamentos/${b.body.identifier}/remarcar?tenant=${c.tenant}`, { telefone: "81942000000", data, hora: "15:00" }),
  ]);
  assert.deepEqual(rem.map((x) => x.status).sort(), [200, 409]);
});

test("R3 conta no thelinkpays: clínica com conta_id vazio leva o slug antigo como conta na troca", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Conta Vazia");
  sqlite.prepare("UPDATE tenants SET conta_id = '' WHERE tenant_id = ?").run(c.tenant);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "conta-vazia-nova" }, c.auth)).status, 200);
  const row = sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = 'conta-vazia-nova'").get() as { conta_id: string };
  assert.equal(row.conta_id, c.tenant);
});

test("R3 migração: clínica antiga só com configurações ou profissionais também ganha linha em tenants", async () => {
  const { readFileSync } = await import("node:fs");
  const { sqlite } = setup();
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome, whatsapp) VALUES ('so-config', 'Só Config', '81999990000')").run();
  sqlite.prepare("INSERT INTO profissionais (tenant_id, name) VALUES ('so-prof', 'Dr. Só')").run();
  // Atendimento do painel antigo: termo_aceito = 1 fixo, sem data do aceite.
  sqlite.prepare("INSERT INTO pacientes (id, tenant_id, mrn, name, phone) VALUES (900, 'so-prof', 'P-0900', 'Antigo', '81900000900')").run();
  sqlite.prepare(`INSERT INTO atendimentos (tenant_id, identifier, paciente_id, tipo_id, profissional_id, scheduled_date, start_time, end_time, status, termo_aceito)
    VALUES ('so-prof', 'ATD-900', 900, 1, 1, '2026-01-05', '08:00', '08:30', 'concluido', 1)`).run();
  const migracao = readFileSync(new URL("./migrations/002-seguranca.sql", import.meta.url), "utf-8");
  const instrucoes = migracao.split("\n").filter((l) => !l.startsWith("--")).join("\n")
    .split(";").map((x) => x.trim()).filter(Boolean);
  for (const sql of instrucoes) {
    try { sqlite.exec(sql); } catch (err) {
      if (!/duplicate column name/.test(String((err as Error).message))) throw err;
    }
  }
  const cfg = sqlite.prepare("SELECT nome, whatsapp, conta_id FROM tenants WHERE tenant_id = 'so-config'").get() as Record<string, string>;
  assert.deepEqual({ ...cfg }, { nome: "Só Config", whatsapp: "81999990000", conta_id: "so-config" });
  assert.ok(sqlite.prepare("SELECT 1 FROM tenants WHERE tenant_id = 'so-prof'").get());
  assert.equal((sqlite.prepare("SELECT termo_aceito FROM atendimentos WHERE identifier = 'ATD-900'").get() as { termo_aceito: number }).termo_aceito, 0);
  // A última instrução do arquivo roda (o roteiro manda conferir ela).
  assert.match(instrucoes[instrucoes.length - 1], /^UPDATE tenants SET conta_id = tenant_id/);
});
