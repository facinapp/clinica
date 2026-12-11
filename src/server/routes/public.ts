/**
 * Rotas públicas — agendamento de atendimento, sem login.
 *
 * Tudo aqui é público por natureza: tipos, profissionais, horários e o
 * agendamento em si. O tenant vem de `?tenant=` (vitrine) ou do host.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { getSettings, horarioDoDia, isFolga } from "../lib/settings.ts";
import { createAtendimento, cancelAtendimento } from "../lib/create-atendimento.ts";
import { getAtendimentoByIdentifier, findConflict, listAtendimentosForPaciente } from "../lib/atendimentos.ts";
import { carregarAtendimentoFila, gerarFilaParaAtendimento, limparFilaPendente } from "../lib/lembretes.ts";
import { digitsOnly, isValidPhoneBR, isValidDateBR, minutesToTime } from "../../shared/format.ts";
import { ensureSeeded } from "../seed.ts";
import { lerPlano } from "../lib/plg.ts";

export const publicRoutes = new Hono();

publicRoutes.get("/api/public/loja", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Clínica Piloto";
  const plano = await lerPlano(tenant);
  return c.json({
    tenant,
    nome: settings.nome || shopName,
    whatsapp: settings.whatsapp,
    endereco: settings.endereco,
    horarios: settings.horarios,
    pix: {
      configurado: Boolean(c.env?.FACIN_PIX_CHAVE && c.env?.FACIN_PIX_NOME && c.env?.FACIN_PIX_CIDADE),
    },
    mostrar_marca: plano.mostrar_marca,
    marca: plano.mostrar_marca ? plano.marca : "",
  });
});

publicRoutes.get("/api/public/tipos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT id, name, description, duration, price, color FROM tipos_atendimento
     WHERE tenant_id = ? AND name != 'Diária de observação' ORDER BY name`,
    [tenant],
  );
  return c.json({ tipos: rows });
});

publicRoutes.get("/api/public/profissionais", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, name, especialidade, registro, color FROM profissionais WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  return c.json({ profissionais: rows });
});

publicRoutes.get("/api/public/disponibilidade", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const tipoId = Number(c.req.query("tipo_id") ?? 0);
  const profissionalId = Number(c.req.query("profissional_id") ?? 0);
  const data = c.req.query("data") ?? "";
  if (!Number.isInteger(tipoId) || tipoId <= 0) return c.json({ error: "Escolha o tipo de atendimento." }, 400);
  if (!isValidDateBR(data)) return c.json({ error: "Data inválida." }, 400);
  const tipo = await get<{ id: number; name: string; duration: number; price: number }>(
    "SELECT id, name, duration, price FROM tipos_atendimento WHERE id = ? AND tenant_id = ?",
    [tipoId, tenant],
  );
  if (!tipo) return c.json({ error: "Tipo não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, data);
  if (!dia) return c.json({ tipo, data, horarios: [] });
  const profissionais = profissionalId > 0
    ? await query<{ id: number; name: string }>(
        "SELECT id, name FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
      )
    : await query<{ id: number; name: string }>(
        "SELECT id, name FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant],
      );
  if (profissionais.length === 0) return c.json({ error: "Profissional não encontrado." }, 404);
  const now = new Date();
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const inicioMin = Number(dia.inicio.slice(0, 2)) * 60 + Number(dia.inicio.slice(3, 5));
  const fimMin = Number(dia.fim.slice(0, 2)) * 60 + Number(dia.fim.slice(3, 5));
  const passo = Math.max(15, settings.intervalo_min);
  const horarios: Array<{ hora: string; profissionais: Array<{ id: number; name: string }> }> = [];
  for (let start = inicioMin; start + tipo.duration <= fimMin; start += passo) {
    const hora = minutesToTime(start);
    const [y, m, d] = data.split("-").map(Number);
    const [hh, mm] = hora.split(":").map(Number);
    const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
    if (slot.getTime() - now.getTime() < antecedenciaMs) continue;
    const fimHora = minutesToTime(start + tipo.duration);
    const livres: Array<{ id: number; name: string }> = [];
    for (const prof of profissionais) {
      if (await isFolga(tenant, prof.id, data)) continue;
      const conflict = await findConflict({
        tenant, profissionalId: prof.id, dateISO: data, startTime: hora, endTime: fimHora,
      });
      if (!conflict) livres.push(prof);
    }
    if (livres.length > 0) horarios.push({ hora, profissionais: livres });
  }
  return c.json({ tipo, data, horarios });
});

publicRoutes.post("/api/public/agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; tipo_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
    termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  let profissionalId = Number(body.profissional_id ?? 0);
  if (profissionalId === 0) {
    const tipo = await get<{ duration: number }>(
      "SELECT duration FROM tipos_atendimento WHERE id = ? AND tenant_id = ?",
      [Number(body.tipo_id ?? 0), tenant],
    );
    if (!tipo) return c.json({ error: "Escolha o tipo de atendimento." }, 400);
    const profissionais = await query<{ id: number }>(
      "SELECT id FROM profissionais WHERE tenant_id = ? ORDER BY id", [tenant],
    );
    const hora = String(body.hora ?? "");
    const fimHora = minutesToTime(
      Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + tipo.duration,
    );
    let escolhido = 0;
    for (const prof of profissionais) {
      if (await isFolga(tenant, prof.id, String(body.data ?? ""))) continue;
      const conflict = await findConflict({
        tenant, profissionalId: prof.id, dateISO: String(body.data ?? ""),
        startTime: hora, endTime: fimHora,
      });
      if (!conflict) { escolhido = prof.id; break; }
    }
    if (!escolhido) return c.json({ error: "Sem horário livre neste horário." }, 409);
    profissionalId = escolhido;
  }
  const result = await createAtendimento(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      tipoId: Number(body.tipo_id ?? 0),
      profissionalId,
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      termoAceito: body.termo_aceito === true,
      origem: "agendamento_publico",
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) {
    const status = result.bloqueado ? 403 : String(result.error ?? "").includes("já tem atendimento") ? 409 : 400;
    return c.json({ error: result.error }, status);
  }
  const settings = await getSettings(tenant);
  const shopName = (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Clínica Piloto";
  const apt = await carregarAtendimentoFila(tenant, result.atendimentoId!);
  if (apt) await gerarFilaParaAtendimento(tenant, shopName, apt, settings.lembrete_janelas);
  const booking = await getAtendimentoByIdentifier(tenant, result.identifier!);
  return c.json({
    ok: true,
    identifier: result.identifier,
    total: result.total,
    sinal_valor: result.sinalValor,
    sinal_pix: result.sinalPix ?? "",
    pix_payload: result.pixPayload ?? "",
    atendimento: booking,
  }, 201);
});

publicRoutes.get("/api/public/meus-agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const telefone = digitsOnly(c.req.query("telefone") ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  const paciente = await get<{ id: number }>(
    "SELECT id FROM pacientes WHERE tenant_id = ? AND phone = ?", [tenant, telefone],
  );
  if (!paciente) return c.json({ atendimentos: [] });
  const rows = await listAtendimentosForPaciente(tenant, paciente.id);
  return c.json({ atendimentos: rows });
});

publicRoutes.post("/api/public/agendamentos/:id/cancelar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const identifier = c.req.param("id");
  const body = await c.req.json().catch(() => null) as { telefone?: string } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  const booking = await getAtendimentoByIdentifier(tenant, identifier);
  if (!booking || booking.paciente_phone !== telefone) {
    return c.json({ error: "Atendimento não encontrado." }, 404);
  }
  if (["concluido", "cancelado", "faltou"].includes(booking.status)) {
    return c.json({ error: "Este atendimento não pode ser cancelado." }, 400);
  }
  await cancelAtendimento(tenant, booking.id, "Cancelado pelo paciente");
  return c.json({ ok: true });
});

publicRoutes.post("/api/public/agendamentos/:id/remarcar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const identifier = c.req.param("id");
  const body = await c.req.json().catch(() => null) as {
    telefone?: string; data?: string; hora?: string; profissional_id?: number;
  } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!isValidDateBR(String(body?.data ?? ""))) return c.json({ error: "Data inválida." }, 400);
  const booking = await getAtendimentoByIdentifier(tenant, identifier);
  if (!booking || booking.paciente_phone !== telefone) {
    return c.json({ error: "Atendimento não encontrado." }, 404);
  }
  if (["concluido", "cancelado", "faltou"].includes(booking.status)) {
    return c.json({ error: "Este atendimento não pode ser remarcado." }, 400);
  }
  const profissionalId = Number(body?.profissional_id ?? booking.profissional_id);
  const tipo = await get<{ duration: number }>(
    "SELECT duration FROM tipos_atendimento WHERE id = ? AND tenant_id = ?", [booking.tipo_id, tenant],
  );
  if (!tipo) return c.json({ error: "Tipo não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, String(body!.data));
  if (!dia) return c.json({ error: "A clínica não abre neste dia." }, 400);
  const hora = String(body!.hora ?? "");
  if (hora < dia.inicio || hora >= dia.fim) return c.json({ error: "Horário fora do funcionamento." }, 400);
  const fimHora = minutesToTime(Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + tipo.duration);
  if (fimHora > dia.fim) return c.json({ error: "O atendimento termina depois do fechamento." }, 400);
  if (await isFolga(tenant, profissionalId, String(body!.data))) {
    return c.json({ error: "O profissional não atende neste dia." }, 400);
  }
  const conflict = await findConflict({
    tenant, profissionalId, dateISO: String(body!.data), startTime: hora, endTime: fimHora,
    excludeId: booking.id,
  });
  if (conflict) return c.json({ error: "Este profissional já tem atendimento neste horário." }, 409);
  await run(
    "UPDATE atendimentos SET scheduled_date = ?, start_time = ?, end_time = ?, profissional_id = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [String(body!.data), hora, fimHora, profissionalId, booking.id, tenant],
  );
  await limparFilaPendente(tenant, booking.id);
  const apt = await carregarAtendimentoFila(tenant, booking.id);
  if (apt) {
    await gerarFilaParaAtendimento(
      tenant,
      (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Clínica Piloto",
      apt,
      settings.lembrete_janelas,
    );
  }
  const updated = await getAtendimentoByIdentifier(tenant, identifier);
  return c.json({ ok: true, atendimento: updated });
});

publicRoutes.get("/api/public/auth-config", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({
    tenant,
    google: true,
    emailSenha: true,
    pin: true,
    shopName: settings.nome || (c.env?.FACIN_SHOP_NAME as string) || "Clínica Piloto",
  });
});

publicRoutes.get("/api/public/tenant", async (c) => {
  const tenant = tenantId(c);
  const row = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return c.json({ tenant, nome: row?.nome ?? "", whatsapp: row?.whatsapp ?? "" });
});
