/**
 * Rotas públicas — agendamento de atendimento, sem login.
 *
 * Tudo aqui é público por natureza: tipos, profissionais, horários e o
 * agendamento em si. O tenant vem de `?tenant=` (vitrine) ou do host.
 *
 * Dado de saúde (prontuário, alergias, observações, diagnóstico), telefone,
 * prontuário (MRN), valores e nome de paciente NUNCA saem por aqui (LGPD
 * art. 11): uma rota aberta mostra só data, hora, tipo, profissional,
 * status e o código (`atendimentoPublico`). Consultar, cancelar ou remarcar
 * exige o código do atendimento E o telefone, com limite de tentativas por IP.
 *
 * Limites (core/limite.ts, `tentar`, contado antes e à prova de rajada):
 * agendar, 30 por hora por IP em cada clínica (`pub:<tenant>:<ip>`, contado
 * só depois de o formulário passar; sem teto por clínica, que deixaria um
 * estranho travar a agenda dela); consultar/cancelar/remarcar, 20 em 15 min
 * por IP em cada clínica (`consulta:<tenant>:<ip>`), só com o código novo
 * (final aleatório). Nenhum dos dois dobra o bloqueio.
 * Clínica que não existe (sem linha em `tenants`, fora o piloto) -> 404,
 * antes de ler plano, uso ou criar qualquer linha.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId, DEFAULT_TENANT } from "../lib/tenancy.ts";
import { getSettings, horarioDoDia, isFolga, nomeDaLoja, pixDaLoja } from "../lib/settings.ts";
import { createAtendimento, cancelAtendimento, isPastDateTime } from "../lib/create-atendimento.ts";
import {
  getAtendimentoByIdentifier, findConflict, SEM_CONFLITO_SQL, semConflitoParams, type AtendimentoRow,
} from "../lib/atendimentos.ts";
import { carregarAtendimentoFila, gerarFilaParaAtendimento, limparFilaPendente } from "../lib/lembretes.ts";
import { digitsOnly, isValidPhoneBR, isValidDateBR, isValidTimeBR, minutesToTime } from "../../shared/format.ts";
import { LIMITE_CONSULTA, LIMITE_PUBLICO, ipDoPedido, tentar, mensagemBloqueio } from "../core/limite.ts";
import { ensureSeeded } from "../seed.ts";
import { codigoPublicoValido } from "../lib/identifiers.ts";
import { lerPlano } from "../lib/plg.ts";

export const publicRoutes = new Hono();

/** Rotas abertas que só leem `tenants`/nome e servem à tela de entrada. */
const SEM_CLINICA_OK = ["/api/public/auth-config", "/api/public/tenant"];

/** A clínica existe? O piloto `default` sempre; as outras, com linha em `tenants`. */
async function clinicaExiste(tenant: string): Promise<boolean> {
  if (tenant === DEFAULT_TENANT) return true;
  const row = await get("SELECT 1 FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  return row !== null;
}

publicRoutes.use("/api/public/*", async (c, next) => {
  if (SEM_CLINICA_OK.includes(c.req.path)) return next();
  if (!(await clinicaExiste(tenantId(c)))) return c.json({ error: "Clínica não encontrada." }, 404);
  return next();
});

/** O que uma rota aberta pode mostrar de um atendimento: data, hora, tipo,
 * profissional, status e o código. Nada de prontuário, alergias,
 * observações, telefone, MRN, nome do paciente ou valores. */
export function atendimentoPublico(a: AtendimentoRow | null) {
  if (!a) return null;
  return {
    identifier: String(a.identifier ?? ""),
    scheduled_date: String(a.scheduled_date ?? ""),
    start_time: String(a.start_time ?? ""),
    end_time: String(a.end_time ?? ""),
    status: String(a.status ?? ""),
    tipo_name: String(a.tipo_name ?? ""),
    profissional_name: String(a.profissional_name ?? ""),
  };
}

/** Código no formato antigo (só o número): a rota pública não aceita mais. */
const MSG_CODIGO_ANTIGO =
  "Este código é do formato antigo e não é aceito pela internet. Fale com a clínica pelo WhatsApp para consultar, cancelar ou remarcar.";

/**
 * Acha o atendimento pelo código E pelo telefone do paciente. Toda consulta
 * conta no IP desta clínica antes de procurar (`consulta:<tenant>:<ip>`, 20
 * em 15 min). Só o código novo (`ATD-123-K7Q2MX`, final aleatório) vale:
 * o antigo (`ATD-123`) é sequencial e global, e com o telefone de alguém
 * bastava trocar o número para achar a consulta dele.
 */
async function atendimentoDoPaciente(
  c: Parameters<typeof ipDoPedido>[0], tenant: string, identifier: string, telefone: string,
): Promise<{ atendimento?: AtendimentoRow; espera?: number; antigo?: boolean }> {
  const espera = await tentar([[`consulta:${tenant}:${ipDoPedido(c)}`, LIMITE_CONSULTA]]);
  if (espera > 0) return { espera };
  const codigo = String(identifier ?? "").trim().toUpperCase();
  if (!codigoPublicoValido(codigo)) return { antigo: /^[A-Z]{2,8}-\d+$/.test(codigo) };
  const atd = await getAtendimentoByIdentifier(tenant, codigo);
  if (!atd || atd.paciente_phone !== telefone) return {};
  return { atendimento: atd };
}

publicRoutes.get("/api/public/loja", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const plano = await lerPlano(tenant);
  return c.json({
    tenant,
    nome: shopName,
    whatsapp: settings.whatsapp,
    endereco: settings.endereco,
    horarios: settings.horarios,
    pix: {
      configurado: pixDaLoja(settings, tenant, c.env as Record<string, unknown> | undefined, shopName) !== null,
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

/** Erros de formato do agendamento público (antes de contar no limite). */
function validarPedidoPublico(body: {
  nome?: string; telefone?: string; tipo_id?: number; data?: string; hora?: string; termo_aceito?: boolean;
}): string {
  if (String(body.nome ?? "").trim().length < 2) return "Informe o nome completo.";
  if (!isValidPhoneBR(digitsOnly(String(body.telefone ?? "")))) return "Informe o telefone com DDD.";
  if (body.termo_aceito !== true) return "É preciso marcar o aceite do termo e do uso dos dados de saúde pela clínica.";
  const tipo = Number(body.tipo_id ?? 0);
  if (!Number.isInteger(tipo) || tipo <= 0) return "Escolha o tipo de atendimento.";
  if (!isValidDateBR(String(body.data ?? ""))) return "Data inválida.";
  if (!isValidTimeBR(String(body.hora ?? ""))) return "Hora inválida.";
  return "";
}

publicRoutes.post("/api/public/agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; tipo_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
    termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  // Confere o formato antes de contar no limite: erro de formulário não
  // pesa (muita gente divide o IP da clínica ou da operadora).
  const formato = validarPedidoPublico(body);
  if (formato) return c.json({ error: formato }, 400);
  const espera = await tentar([[`pub:${tenant}:${ipDoPedido(c)}`, LIMITE_PUBLICO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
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
  const shopName = nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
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
    atendimento: atendimentoPublico(booking),
  }, 201);
});

// Consulta de um atendimento: exige o código (ATD-N) E o telefone. Só o
// telefone não lista mais o histórico do paciente (quem sabe o telefone de
// alguém não descobre que ele vai à clínica, nem a especialidade).
publicRoutes.get("/api/public/meus-agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const telefone = digitsOnly(c.req.query("telefone") ?? "");
  const codigo = String(c.req.query("codigo") ?? "").trim().toUpperCase();
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!codigo) return c.json({ error: "Informe o código do atendimento." }, 400);
  const achado = await atendimentoDoPaciente(c, tenant, codigo, telefone);
  if (achado.espera) return c.json({ error: mensagemBloqueio(achado.espera) }, 429);
  if (achado.antigo) return c.json({ error: MSG_CODIGO_ANTIGO }, 404);
  if (!achado.atendimento) return c.json({ error: "Não encontrei um atendimento com esse telefone e código." }, 404);
  return c.json({ atendimentos: [atendimentoPublico(achado.atendimento)] });
});

publicRoutes.post("/api/public/agendamentos/:id/cancelar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const identifier = c.req.param("id");
  const body = await c.req.json().catch(() => null) as { telefone?: string } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  const achado = await atendimentoDoPaciente(c, tenant, identifier, telefone);
  if (achado.espera) return c.json({ error: mensagemBloqueio(achado.espera) }, 429);
  if (achado.antigo) return c.json({ error: MSG_CODIGO_ANTIGO }, 404);
  const booking = achado.atendimento;
  if (!booking) return c.json({ error: "Atendimento não encontrado." }, 404);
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
  const achado = await atendimentoDoPaciente(c, tenant, identifier, telefone);
  if (achado.espera) return c.json({ error: mensagemBloqueio(achado.espera) }, 429);
  if (achado.antigo) return c.json({ error: MSG_CODIGO_ANTIGO }, 404);
  const booking = achado.atendimento;
  if (!booking) return c.json({ error: "Atendimento não encontrado." }, 404);
  if (["concluido", "cancelado", "faltou"].includes(booking.status)) {
    return c.json({ error: "Este atendimento não pode ser remarcado." }, 400);
  }
  const profissionalId = Number(body?.profissional_id ?? booking.profissional_id);
  // O profissional do corpo tem de ser desta clínica.
  const profissional = await get<{ id: number }>(
    "SELECT id FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
  );
  if (!profissional) return c.json({ error: "Profissional não encontrado." }, 400);
  if (!isValidTimeBR(String(body?.hora ?? ""))) return c.json({ error: "Hora inválida." }, 400);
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
  // Mesmas regras de quem agenda: nada no passado nem em cima da hora.
  const agora = new Date();
  if (isPastDateTime(String(body!.data), hora, agora)) return c.json({ error: "Escolha um horário no futuro." }, 400);
  const [y, m, d] = String(body!.data).split("-").map(Number);
  const slot = new Date(y, m - 1, d, Number(hora.slice(0, 2)), Number(hora.slice(3, 5)), 0, 0);
  if (slot.getTime() - agora.getTime() < settings.antecedencia_minima_min * 60 * 1000) {
    return c.json({ error: `Remarque com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` }, 400);
  }
  const conflict = await findConflict({
    tenant, profissionalId, dateISO: String(body!.data), startTime: hora, endTime: fimHora,
    excludeId: booking.id,
  });
  if (conflict) return c.json({ error: "Este profissional já tem atendimento neste horário." }, 409);
  // Numa instrução só: o horário só é ocupado se continua livre (dois
  // pedidos ao mesmo tempo não ficam os dois com ele).
  const res = await run(
    `UPDATE atendimentos SET scheduled_date = ?, start_time = ?, end_time = ?, profissional_id = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND status IN ('agendado', 'aguardando') AND ${SEM_CONFLITO_SQL}`,
    [String(body!.data), hora, fimHora, profissionalId, booking.id, tenant,
      ...semConflitoParams(tenant, profissionalId, String(body!.data), hora, fimHora, booking.id)],
  );
  if (!res.changes) return c.json({ error: "Este profissional já tem atendimento neste horário." }, 409);
  await limparFilaPendente(tenant, booking.id);
  const apt = await carregarAtendimentoFila(tenant, booking.id);
  if (apt) {
    await gerarFilaParaAtendimento(
      tenant,
      nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
      apt,
      settings.lembrete_janelas,
    );
  }
  const updated = await getAtendimentoByIdentifier(tenant, booking.identifier);
  return c.json({ ok: true, atendimento: atendimentoPublico(updated) });
});

publicRoutes.get("/api/public/auth-config", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({
    tenant,
    google: true,
    emailSenha: true,
    pin: true,
    shopName: nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
  });
});

publicRoutes.get("/api/public/tenant", async (c) => {
  const tenant = tenantId(c);
  const row = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return c.json({ tenant, nome: row?.nome ?? "", whatsapp: row?.whatsapp ?? "" });
});
