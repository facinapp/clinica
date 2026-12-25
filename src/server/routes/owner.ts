/**
 * Rotas do dono — painel, PIN, fila, pacientes, prontuário, leitos, caixa.
 *
 * O PIN (setup/login/status) é público por necessidade; o resto passa pela
 * guarda do index.ts e exige o token do dono da própria clínica. O login por
 * PIN tem limite de tentativas por tenant e por IP.
 *
 * LGPD (a clínica é a controladora): o dono exporta tudo de um paciente em
 * JSON (`GET /api/owner/pacientes/:id/exportar`) e exclui o paciente
 * (`DELETE /api/owner/pacientes/:id`): o cadastro some e perde o contato, o
 * prontuário fica guardado (guarda legal), escondido e só para leitura. O consentimento do
 * paciente só é gravado com o aceite marcado no painel, nunca presumido.
 */
import { Hono } from "hono";
import { batch, get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import {
  requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, criarPinDaConta, trocarPinDoDono,
} from "../lib/auth.ts";
import { LIMITE_CONTA, LIMITE_IP, ipDoPedido, tentar, limparTentativas, mensagemBloqueio } from "../core/limite.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { createAtendimento, checkIn, cancelAtendimento } from "../lib/create-atendimento.ts";
import {
  getAtendimento, listAtendimentosForDate, caixaDoDia, resumoDoDia, filaDoDia, transitionAtendimento,
} from "../lib/atendimentos.ts";
import { carregarAtendimentoFila, gerarFilaParaAtendimento, cancelarFilaPendente } from "../lib/lembretes.ts";
import { registrarVisita, listVisitasPaciente, linhaDoTempo, getVisita } from "../lib/visitas.ts";
import { listLeitos, listInternacoesAtivas, admitir, darAlta } from "../lib/leitos.ts";
import {
  getFaturamento, getFaturamentoByAtendimento, listItens, listPagamentos,
  registrarPagamento, anularFaturamento, criarFaturamentoDoAtendimento,
} from "../lib/faturamento.ts";
import { confirmarSinal } from "../lib/retencao.ts";
import { nextPatientMrn } from "../lib/identifiers.ts";
import { digitsOnly, isValidPhoneBR } from "../../shared/format.ts";
import { ensureSeeded } from "../seed.ts";

export const ownerRoutes = new Hono();

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

async function guard(c: Parameters<typeof requireOwner>[0]) {
  const owner = await requireOwner(c);
  if (!owner) return null;
  return owner;
}

/* ---------- PIN do dono ---------- */

// Sem token, o setup só cria o primeiro PIN do piloto (`default`), e só pelo
// suporte (header `x-facin-suporte` = FACIN_SUPORTE_TOKEN); sem o segredo,
// 404. Uma clínica cadastrada cria o PIN já logada na conta. PIN novo: 6 a 8
// dígitos (os antigos de 4 continuam entrando até o dono trocar).
ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c as never);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const pin = String(body?.pin ?? "");
  if (await requireOwner(c as never)) {
    const result = await criarPinDaConta(tenant, pin);
    if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
    return c.json({ ok: true });
  }
  const result = await setupOwnerPin(c as never, tenant, pin);
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  return c.json({ ok: true });
});

/**
 * Trocar o PIN (ou criar, se ainda não há): dono logado, e com PIN
 * existente pede o PIN atual ou a senha da conta. Conta no mesmo limite do
 * login por PIN, para o token não virar um jeito de chutar o PIN atual.
 */
ownerRoutes.put("/api/owner/pin", async (c) => {
  const owner = await requireOwner(c as never);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { pin_novo?: string; pin_atual?: string; senha?: string } | null;
  const chaveConta = `pin:${owner.tenant}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await trocarPinDoDono(owner.tenant, {
    pinNovo: String(body?.pin_novo ?? ""),
    pinAtual: body?.pin_atual ? String(body.pin_atual) : undefined,
    senha: body?.senha ? String(body.senha) : undefined,
  });
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  await limparTentativas(chaveConta);
  return c.json({ ok: true, token: result.token, tenant: owner.tenant });
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const chaveConta = `pin:${tenant}`;
  // Conta a tentativa ANTES de conferir o PIN (numa instrução só do D1):
  // 30 PINs em paralelo não passam das 5 tentativas. Cada bloqueio seguido
  // dobra (15 min, 30 min, 1 h... até 24 h).
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  await limparTentativas(chaveConta);
  return c.json({ ok: true, token: result.token, tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c as never);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, iss: owner.iss ?? null });
});

/* ---------- Resumo, fila e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});

ownerRoutes.get("/api/owner/fila", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  return c.json(await filaDoDia(tenant, data));
});

ownerRoutes.get("/api/owner/caixa", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  return c.json(await caixaDoDia(tenant, data));
});

/* ---------- Atendimentos ---------- */

ownerRoutes.get("/api/owner/atendimentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data");
  const status = c.req.query("status");
  const pacienteId = Number(c.req.query("paciente_id") ?? 0);
  let rows;
  if (data) {
    rows = await listAtendimentosForDate(tenant, data);
  } else if (pacienteId > 0) {
    rows = await query(
      `SELECT a.*, p.name as paciente_name, p.phone as paciente_phone, p.mrn as paciente_mrn,
              t.name as tipo_name, pr.name as profissional_name
       FROM atendimentos a
       LEFT JOIN pacientes p ON p.id = a.paciente_id AND p.tenant_id = a.tenant_id
       LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
       LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
       WHERE a.tenant_id = ? AND a.paciente_id = ?
       ORDER BY a.scheduled_date DESC, a.start_time DESC`,
      [tenant, pacienteId],
    );
  } else {
    rows = await query(
      `SELECT a.*, p.name as paciente_name, p.phone as paciente_phone, p.mrn as paciente_mrn,
              t.name as tipo_name, pr.name as profissional_name
       FROM atendimentos a
       LEFT JOIN pacientes p ON p.id = a.paciente_id AND p.tenant_id = a.tenant_id
       LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
       LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
       WHERE a.tenant_id = ?
       ORDER BY a.scheduled_date DESC, a.start_time DESC LIMIT 200`,
      [tenant],
    );
  }
  if (status) rows = (rows as Array<{ status: string }>).filter((r) => r.status === status);
  return c.json({ atendimentos: rows });
});

ownerRoutes.get("/api/owner/atendimentos/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const atd = await getAtendimento(tenant, Number(c.req.param("id")));
  if (!atd) return c.json({ error: "Atendimento não encontrado." }, 404);
  const visita = await get<{ id: number }>(
    "SELECT id FROM visitas WHERE tenant_id = ? AND atendimento_id = ?", [tenant, atd.id],
  );
  const fat = await getFaturamentoByAtendimento(tenant, atd.id);
  return c.json({ ...atd, visita_id: visita?.id ?? null, faturamento: fat });
});

ownerRoutes.post("/api/owner/atendimentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; tipo_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
    is_encaixe?: boolean; termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const isEncaixe = body.is_encaixe === true;
  const result = await createAtendimento(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      tipoId: Number(body.tipo_id ?? 0),
      profissionalId: Number(body.profissional_id ?? 0),
      data: String(body.data ?? todayISO()),
      hora: String(body.hora ?? new Date().toTimeString().slice(0, 5)),
      observacoes: body.observacoes ?? "",
      // O painel pergunta ao paciente: só vale o aceite marcado na tela.
      termoAceito: body.termo_aceito === true,
      origem: isEncaixe ? "encaixe" : "painel",
      isEncaixe,
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) {
    const status = result.bloqueado ? 403 : String(result.error ?? "").includes("já tem atendimento") ? 409 : 400;
    return c.json({ error: result.error }, status);
  }
  if (!isEncaixe) {
    const settings = await getSettings(tenant);
    const shopName = nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
    const apt = await carregarAtendimentoFila(tenant, result.atendimentoId!);
    if (apt) await gerarFilaParaAtendimento(tenant, shopName, apt, settings.lembrete_janelas);
  }
  return c.json({
    ok: true,
    identifier: result.identifier,
    senha: result.senha ?? "",
    atendimento_id: result.atendimentoId,
  }, 201);
});

ownerRoutes.post("/api/owner/atendimentos/:id/check-in", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const result = await checkIn(tenant, Number(c.req.param("id")));
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true });
});

ownerRoutes.patch("/api/owner/atendimentos/:id/status", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    status?: string; forma_pagamento?: string; cancellation_reason?: string;
  } | null;
  const to = String(body?.status ?? "");
  if (to === "cancelado") {
    const ok = await cancelAtendimento(tenant, id, body?.cancellation_reason ?? "Cancelado");
    if (!ok) return c.json({ error: "Não foi possível cancelar." }, 400);
    await cancelarFilaPendente(tenant, id);
    return c.json({ ok: true, atendimento: await getAtendimento(tenant, id) });
  }
  const result = await transitionAtendimento(tenant, id, to, {
    forma_pagamento: body?.forma_pagamento,
    cancellation_reason: body?.cancellation_reason,
  });
  if (!result.ok) return c.json({ error: result.error }, 400);
  if (to === "concluido") {
    await cancelarFilaPendente(tenant, id);
    await criarFaturamentoDoAtendimento(tenant, id, String(body?.forma_pagamento ?? ""));
  }
  if (to === "faltou") await cancelarFilaPendente(tenant, id);
  return c.json({ ok: true, atendimento: result.atendimento });
});

ownerRoutes.post("/api/owner/atendimentos/:id/sinal-confirmado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const ok = await confirmarSinal(tenant, Number(c.req.param("id")));
  if (!ok) return c.json({ error: "Este atendimento não tem sinal pendente." }, 400);
  return c.json({ ok: true });
});

/* ---------- Pacientes ---------- */

ownerRoutes.get("/api/owner/pacientes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  let rows = await query(
    "SELECT * FROM pacientes WHERE tenant_id = ? AND excluido_em = '' ORDER BY name",
    [tenant],
  );
  if (q) {
    const digits = digitsOnly(q);
    rows = (rows as Array<Record<string, unknown>>).filter((p) => {
      const name = String(p.name ?? "").toLowerCase();
      const mrn = String(p.mrn ?? "").toLowerCase();
      const phone = String(p.phone ?? "");
      return name.includes(q) || mrn.includes(q) || (digits && phone.includes(digits));
    });
  }
  return c.json({ pacientes: rows });
});

ownerRoutes.get("/api/owner/pacientes/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const paciente = await get(
    "SELECT * FROM pacientes WHERE id = ? AND tenant_id = ? AND excluido_em = ''",
    [Number(c.req.param("id")), tenant],
  );
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const timeline = await linhaDoTempo(tenant, Number(c.req.param("id")));
  const visitas = await listVisitasPaciente(tenant, Number(c.req.param("id")));
  return c.json({ ...paciente, timeline, visitas });
});

ownerRoutes.post("/api/owner/pacientes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const nome = String(body.name ?? "").trim();
  const telefone = digitsOnly(String(body.phone ?? ""));
  if (nome.length < 2) return c.json({ error: "Informe o nome." }, 400);
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  // Dado de saúde só com o aceite do paciente, marcado na tela pelo dono.
  if (body.termo_aceito !== true) {
    return c.json({ error: "Marque que o paciente autorizou o uso dos dados de saúde pela clínica." }, 400);
  }
  const mrn = await nextPatientMrn(tenant);
  const res = await run(
    `INSERT INTO pacientes (tenant_id, mrn, name, email, phone, genero, data_nascimento, idade_anos, alergias, observacoes,
       consentimento_em, consentimento_origem)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'painel')`,
    [
      tenant, mrn, nome, String(body.email ?? ""), telefone,
      String(body.genero ?? ""), String(body.data_nascimento ?? ""),
      body.idade_anos ?? null, String(body.alergias ?? ""), String(body.observacoes ?? ""),
    ],
  );
  return c.json({ ok: true, id: Number(res.lastInsertRowid), mrn }, 201);
});

ownerRoutes.put("/api/owner/pacientes/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const cols = ["name", "email", "phone", "genero", "data_nascimento", "idade_anos", "alergias", "observacoes", "nao_receber_whatsapp"];
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const col of cols) {
    if (body[col] !== undefined) {
      sets.push(`${col} = ?`);
      values.push(col === "phone" ? digitsOnly(String(body[col])) : body[col]);
    }
  }
  if (sets.length === 0) return c.json({ error: "Nada para atualizar." }, 400);
  // Paciente excluído: prontuário guardado só para leitura.
  const res = await run(
    `UPDATE pacientes SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND excluido_em = ''`,
    [...values, Number(c.req.param("id")), tenant],
  );
  if (!res.changes) return c.json({ error: "Paciente não encontrado." }, 404);
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/pacientes/:id/opt-out", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { nao_receber_whatsapp?: boolean } | null;
  await run(
    "UPDATE pacientes SET nao_receber_whatsapp = ? WHERE id = ? AND tenant_id = ? AND excluido_em = ''",
    [body?.nao_receber_whatsapp ? 1 : 0, Number(c.req.param("id")), tenant],
  );
  return c.json({ ok: true });
});

/** Registra o aceite de um paciente já cadastrado (ex.: cadastro antigo). */
ownerRoutes.post("/api/owner/pacientes/:id/consentimento", async (c) => {
  if (!(await guard(c as never))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c as never);
  const body = await c.req.json().catch(() => null) as { termo_aceito?: boolean } | null;
  if (body?.termo_aceito !== true) {
    return c.json({ error: "Marque que o paciente autorizou o uso dos dados de saúde pela clínica." }, 400);
  }
  const res = await run(
    "UPDATE pacientes SET consentimento_em = datetime('now'), consentimento_origem = 'painel' WHERE id = ? AND tenant_id = ? AND excluido_em = ''",
    [Number(c.req.param("id")), tenant],
  );
  if (!res.changes) return c.json({ error: "Paciente não encontrado." }, 404);
  return c.json({ ok: true });
});

/**
 * Revogação do consentimento (LGPD art. 8º §5º), como a /privacidade
 * promete: o aceite deixa de valer e fica registrado como revogado. O
 * paciente continua cadastrado (o prontuário tem guarda legal); para apagar
 * tudo, use a exclusão.
 */
ownerRoutes.delete("/api/owner/pacientes/:id/consentimento", async (c) => {
  if (!(await guard(c as never))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c as never);
  const res = await run(
    "UPDATE pacientes SET consentimento_em = '', consentimento_origem = 'revogado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [Number(c.req.param("id")), tenant],
  );
  if (!res.changes) return c.json({ error: "Paciente não encontrado." }, 404);
  return c.json({ ok: true });
});

/**
 * Tudo o que a clínica guarda de um paciente, em JSON, para atender um
 * pedido do titular (LGPD art. 18): cadastro, consentimento, atendimentos,
 * prontuário, internações, faturamento, lembretes e mensagens.
 */
ownerRoutes.get("/api/owner/pacientes/:id/exportar", async (c) => {
  if (!(await guard(c as never))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c as never);
  const id = Number(c.req.param("id"));
  const paciente = await get<Record<string, unknown>>(
    "SELECT * FROM pacientes WHERE id = ? AND tenant_id = ?", [id, tenant],
  );
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const atendimentos = await query(
    `SELECT a.*, t.name as tipo_name, pr.name as profissional_name
     FROM atendimentos a
     LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
     LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     WHERE a.tenant_id = ? AND a.paciente_id = ?
     ORDER BY a.scheduled_date, a.start_time`,
    [tenant, id],
  );
  const visitas = await query(
    "SELECT * FROM visitas WHERE tenant_id = ? AND paciente_id = ? ORDER BY visit_date, id", [tenant, id],
  );
  const internacoes = await query(
    `SELECT i.*, l.codigo as leito_codigo FROM internacoes i
     LEFT JOIN leitos l ON l.id = i.leito_id AND l.tenant_id = i.tenant_id
     WHERE i.tenant_id = ? AND i.paciente_id = ? ORDER BY i.admitido_em`,
    [tenant, id],
  );
  const faturamentos = await query<Record<string, unknown> & { id: number }>(
    "SELECT * FROM faturamentos WHERE tenant_id = ? AND paciente_id = ? ORDER BY created_at", [tenant, id],
  );
  for (const f of faturamentos) {
    (f as Record<string, unknown>).itens = await query(
      "SELECT * FROM faturamento_itens WHERE tenant_id = ? AND faturamento_id = ?", [tenant, f.id],
    );
    (f as Record<string, unknown>).pagamentos = await query(
      "SELECT * FROM faturamento_pagamentos WHERE tenant_id = ? AND faturamento_id = ?", [tenant, f.id],
    );
  }
  const lembretes = await query(
    `SELECT lf.* FROM lembretes_fila lf
     JOIN atendimentos a ON a.id = lf.atendimento_id AND a.tenant_id = lf.tenant_id
     WHERE lf.tenant_id = ? AND a.paciente_id = ? ORDER BY lf.id`,
    [tenant, id],
  );
  const mensagens = await query(
    `SELECT e.*, m.titulo, m.mensagem FROM mensagem_envios e
     LEFT JOIN mensagens_agendadas m ON m.id = e.mensagem_id AND m.tenant_id = e.tenant_id
     WHERE e.tenant_id = ? AND e.paciente_id = ? ORDER BY e.id`,
    [tenant, id],
  );
  const settings = await getSettings(tenant);
  const dados = {
    exportado_em: new Date().toISOString(),
    controladora: { nome: nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined), tenant },
    paciente, atendimentos, visitas, internacoes, faturamentos, lembretes, mensagens,
  };
  const arquivo = `paciente-${String(paciente.mrn || id).replace(/[^A-Za-z0-9-]/g, "")}.json`;
  return new Response(JSON.stringify(dados, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${arquivo}"`,
      "cache-control": "no-store",
    },
  });
});

/**
 * Exclusão a pedido do titular, guardando o prontuário. O prontuário tem
 * guarda legal de 20 anos (Lei 13.787/2018, CFM 1.821/2007), então não é
 * apagado: o paciente some das listas e da busca, perde telefone, e-mail e
 * o envio de WhatsApp, os atendimentos em aberto são cancelados e a fila de
 * lembretes e mensagens dele é apagada. O que fica (cadastro mínimo para
 * identificar o prontuário, atendimentos, visitas, internações e
 * faturamento) fica escondido e só para leitura: sai na exportação, não
 * aceita edição. Numa transação só (D1 batch). Pede `{ "confirmar": true }`.
 */
ownerRoutes.delete("/api/owner/pacientes/:id", async (c) => {
  if (!(await guard(c as never))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c as never);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { confirmar?: boolean } | null;
  if (body?.confirmar !== true) return c.json({ error: "Confirme a exclusão do paciente." }, 400);
  const paciente = await get<{ id: number }>(
    "SELECT id FROM pacientes WHERE id = ? AND tenant_id = ? AND excluido_em = ''", [id, tenant],
  );
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const doPaciente = "SELECT id FROM atendimentos WHERE tenant_id = ? AND paciente_id = ?";
  await batch([
    // Internação ativa recebe alta administrativa e o leito volta a ficar livre.
    {
      sql: `UPDATE leitos SET status = 'livre' WHERE tenant_id = ? AND id IN (
         SELECT leito_id FROM internacoes WHERE tenant_id = ? AND paciente_id = ? AND status = 'ativa')`,
      params: [tenant, tenant, id],
    },
    {
      sql: "UPDATE internacoes SET status = 'alta', alta_em = datetime('now'), resumo_alta = 'Alta administrativa: exclusão do paciente a pedido do titular.' WHERE tenant_id = ? AND paciente_id = ? AND status = 'ativa'",
      params: [tenant, id],
    },
    { sql: "DELETE FROM mensagem_envios WHERE tenant_id = ? AND paciente_id = ?", params: [tenant, id] },
    { sql: `DELETE FROM lembretes_fila WHERE tenant_id = ? AND atendimento_id IN (${doPaciente})`, params: [tenant, tenant, id] },
    {
      sql: `UPDATE atendimentos SET status = 'cancelado', cancellation_reason = 'Paciente excluído a pedido do titular',
              updated_at = datetime('now')
            WHERE tenant_id = ? AND paciente_id = ? AND status IN ('agendado', 'aguardando', 'em_atendimento')`,
      params: [tenant, id],
    },
    {
      sql: `UPDATE pacientes SET excluido_em = datetime('now'), phone = '', email = '', nao_receber_whatsapp = 1,
              updated_at = datetime('now')
            WHERE tenant_id = ? AND id = ? AND excluido_em = ''`,
      params: [tenant, id],
    },
  ]);
  return c.json({ ok: true, prontuario_guardado: true });
});

/* ---------- Prontuário / visitas ---------- */

ownerRoutes.post("/api/owner/atendimentos/:id/visita", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await registrarVisita(tenant, Number(c.req.param("id")), {
    queixa: String(body.queixa ?? ""),
    pressao: String(body.pressao ?? ""),
    temperatura: body.temperatura == null ? null : Number(body.temperatura),
    frequencia_cardiaca: body.frequencia_cardiaca == null ? null : Number(body.frequencia_cardiaca),
    peso_kg: body.peso_kg == null ? null : Number(body.peso_kg),
    diagnostico: String(body.diagnostico ?? ""),
    receita: String(body.receita ?? ""),
    retorno_em: String(body.retorno_em ?? ""),
    forma_pagamento: String(body.forma_pagamento ?? ""),
  });
  if (!result.ok) return c.json({ error: result.error }, result.error?.includes("já tem") ? 409 : 400);
  return c.json({ ok: true, visita: result.visita }, 201);
});

ownerRoutes.get("/api/owner/visitas/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const visita = await getVisita(tenant, Number(c.req.param("id")));
  if (!visita) return c.json({ error: "Visita não encontrada." }, 404);
  return c.json(visita);
});

/* ---------- Leitos / observação ---------- */

ownerRoutes.get("/api/owner/leitos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const leitos = await listLeitos(tenant);
  const internacoes = await listInternacoesAtivas(tenant);
  return c.json({ leitos, internacoes });
});

ownerRoutes.post("/api/owner/leitos/admitir", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { leito_id?: number; atendimento_id?: number } | null;
  const result = await admitir(tenant, {
    leitoId: Number(body?.leito_id ?? 0),
    atendimentoId: Number(body?.atendimento_id ?? 0),
  });
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true, internacao: result.internacao }, 201);
});

ownerRoutes.post("/api/owner/internacoes/:id/alta", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { resumo?: string } | null;
  const result = await darAlta(tenant, Number(c.req.param("id")), String(body?.resumo ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true });
});

/* ---------- Faturamento ---------- */

ownerRoutes.get("/api/owner/faturamentos/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const fat = await getFaturamento(tenant, Number(c.req.param("id")));
  if (!fat) return c.json({ error: "Faturamento não encontrado." }, 404);
  const itens = await listItens(tenant, fat.id);
  const pagamentos = await listPagamentos(tenant, fat.id);
  return c.json({ ...fat, itens, pagamentos });
});

ownerRoutes.post("/api/owner/faturamentos/:id/pagamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { valor?: number; forma?: string } | null;
  const result = await registrarPagamento(
    tenant, Number(c.req.param("id")), Number(body?.valor ?? 0), String(body?.forma ?? ""),
  );
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true, faturamento: result.faturamento });
});

ownerRoutes.post("/api/owner/faturamentos/:id/anular", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { motivo?: string } | null;
  const result = await anularFaturamento(tenant, Number(c.req.param("id")), String(body?.motivo ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ ok: true });
});

/* ---------- Cadastros simples ---------- */

ownerRoutes.get("/api/owner/profissionais", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query("SELECT * FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant]);
  return c.json({ profissionais: rows });
});

ownerRoutes.post("/api/owner/profissionais", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !String(body.name ?? "").trim()) return c.json({ error: "Informe o nome." }, 400);
  const res = await run(
    `INSERT INTO profissionais (tenant_id, name, email, especialidade, registro, color)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      tenant, String(body.name).trim(), String(body.email ?? ""),
      String(body.especialidade ?? ""), String(body.registro ?? ""),
      String(body.color ?? "#12663D"),
    ],
  );
  return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
});

ownerRoutes.get("/api/owner/tipos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query("SELECT * FROM tipos_atendimento WHERE tenant_id = ? ORDER BY name", [tenant]);
  return c.json({ tipos: rows });
});

ownerRoutes.post("/api/owner/tipos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !String(body.name ?? "").trim()) return c.json({ error: "Informe o nome." }, 400);
  const res = await run(
    `INSERT INTO tipos_atendimento (tenant_id, name, description, duration, price, color)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      tenant, String(body.name).trim(), String(body.description ?? ""),
      Number(body.duration ?? 30), Number(body.price ?? 0), String(body.color ?? "#12663D"),
    ],
  );
  return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
});
