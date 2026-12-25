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

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, FACIN_TENANT_ID: "default", ...envExtra };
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
  const proprio = await req("POST", "/api/owner/setup", { pin: "4321" }, vitima.auth);
  assert.equal(proprio.status, 200, JSON.stringify(proprio.body));
  const entra = await req("POST", `/api/owner/login?tenant=${vitima.tenant}`, { pin: "4321" });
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
  assert.equal((await req("POST", "/api/owner/setup", { pin: "2468" })).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "1111" }, { "cf-connecting-ip": `203.0.113.${i}` });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "2468" }, { "cf-connecting-ip": "203.0.113.99" });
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

test("público: chutar códigos de atendimento bloqueia o IP (429)", async () => {
  const { req } = setup();
  const ip = { "cf-connecting-ip": "198.18.0.1" };
  for (let i = 0; i < 20; i++) {
    const r = await req("GET", `/api/public/meus-agendamentos?telefone=81977771234&codigo=ATD-${i + 1}`, undefined, ip);
    assert.equal(r.status, 404);
  }
  const r = await req("GET", "/api/public/meus-agendamentos?telefone=81977771234&codigo=ATD-50", undefined, ip);
  assert.equal(r.status, 429);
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

test("apagar: some o paciente e TODOS os registros dele; outros ficam; só a própria clínica apaga", async () => {
  const { req, sqlite } = setup();
  const c = await criarClinica(req, "Clínica Apaga");
  const outra = await criarClinica(req, "Clínica Intrusa");
  const { pacienteId, atendimentoId, leito } = await pacienteComTudo(req, c);
  const fica = await req("POST", "/api/owner/pacientes", { name: "Fica Aqui", phone: "(81) 94444-0002", termo_aceito: true }, c.auth);
  assert.equal(fica.status, 201);

  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, { "x-facin-tenant": c.tenant })).status, 401);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, outra.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, {}, c.auth)).status, 400);

  const conta = (sql: string, ...p: unknown[]) => (sqlite.prepare(sql).get(...p) as { n: number }).n;
  assert.ok(conta("SELECT COUNT(*) as n FROM visitas WHERE paciente_id = ?", pacienteId) > 0);

  const r = await req("DELETE", `/api/owner/pacientes/${pacienteId}`, { confirmar: true }, c.auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(conta("SELECT COUNT(*) as n FROM pacientes WHERE id = ?", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM atendimentos WHERE paciente_id = ?", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM visitas WHERE paciente_id = ?", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM internacoes WHERE paciente_id = ?", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM faturamentos WHERE paciente_id = ?", pacienteId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM faturamento_itens WHERE faturamento_id NOT IN (SELECT id FROM faturamentos)"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM faturamento_pagamentos WHERE faturamento_id NOT IN (SELECT id FROM faturamentos)"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM lembretes_fila WHERE atendimento_id = ?", atendimentoId), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM mensagem_envios WHERE paciente_id = ?", pacienteId), 0);
  const l = sqlite.prepare("SELECT status FROM leitos WHERE id = ?").get(leito) as { status: string };
  assert.equal(l.status, "livre");
  assert.equal(conta("SELECT COUNT(*) as n FROM pacientes WHERE tenant_id = ?", c.tenant), 1);

  // O próximo paciente não repete o prontuário de ninguém.
  const depois = await req("POST", "/api/owner/pacientes", { name: "Depois", phone: "(81) 94444-0003", termo_aceito: true }, c.auth);
  assert.equal(depois.status, 201, JSON.stringify(depois.body));
  assert.equal(depois.body.mrn, "P-0003");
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
  const horas = ["08:00", "08:30", "09:00", "09:30", "10:00", "10:30"];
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
  // Linha solta do endereço novo (ex.: visita à vitrine) não pode travar a troca.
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
