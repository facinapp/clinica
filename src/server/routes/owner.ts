/**
 * Rotas do dono — painel, PIN, fila, pacientes, prontuário, leitos, caixa.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import {
  requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, accessConfigured,
} from "../lib/auth.ts";
import { getSettings } from "../lib/settings.ts";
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

ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const result = await setupOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) {
    const status = result.error?.includes("já criado") ? 409 : 400;
    return c.json({ error: result.error }, status);
  }
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  return c.json({ ok: true, token: result.token, tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin, accessConfigured: accessConfigured(c) });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, email: owner.email ?? null, iss: owner.iss ?? null });
});

/* ---------- Resumo, fila e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: settings.nome || (c.env?.FACIN_SHOP_NAME as string) || "Clínica Piloto" });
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
       LEFT JOIN pacientes p ON p.id = a.paciente_id
       LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id
       LEFT JOIN profissionais pr ON pr.id = a.profissional_id
       WHERE a.tenant_id = ? AND a.paciente_id = ?
       ORDER BY a.scheduled_date DESC, a.start_time DESC`,
      [tenant, pacienteId],
    );
  } else {
    rows = await query(
      `SELECT a.*, p.name as paciente_name, p.phone as paciente_phone, p.mrn as paciente_mrn,
              t.name as tipo_name, pr.name as profissional_name
       FROM atendimentos a
       LEFT JOIN pacientes p ON p.id = a.paciente_id
       LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id
       LEFT JOIN profissionais pr ON pr.id = a.profissional_id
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
    is_encaixe?: boolean;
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
      termoAceito: true,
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
    const shopName = (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Clínica Piloto";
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
    "SELECT * FROM pacientes WHERE tenant_id = ? ORDER BY name",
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
    "SELECT * FROM pacientes WHERE id = ? AND tenant_id = ?",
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
  const mrn = await nextPatientMrn(tenant);
  const res = await run(
    `INSERT INTO pacientes (tenant_id, mrn, name, email, phone, genero, data_nascimento, idade_anos, alergias, observacoes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  await run(
    `UPDATE pacientes SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    [...values, Number(c.req.param("id")), tenant],
  );
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/pacientes/:id/opt-out", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { nao_receber_whatsapp?: boolean } | null;
  await run(
    "UPDATE pacientes SET nao_receber_whatsapp = ? WHERE id = ? AND tenant_id = ?",
    [body?.nao_receber_whatsapp ? 1 : 0, Number(c.req.param("id")), tenant],
  );
  return c.json({ ok: true });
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
