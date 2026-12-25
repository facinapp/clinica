/**
 * Fila de WhatsApp MANUAL — rotas do dono.
 */
import { Hono } from "hono";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import {
  listarFila, gerarFilaParaAtendimento, carregarAtendimentoFila, marcarEnviado,
} from "../lib/lembretes.ts";

export const lembretesRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

lembretesRoutes.get("/api/lembretes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const fila = await listarFila(tenant);
  return c.json({ fila });
});

lembretesRoutes.post("/api/lembretes/gerar", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { atendimento_id?: number; agendamento_id?: number } | null;
  const atendimentoId = Number(body?.atendimento_id ?? body?.agendamento_id ?? 0);
  if (!Number.isInteger(atendimentoId) || atendimentoId <= 0) {
    return c.json({ error: "Informe o atendimento." }, 400);
  }
  const settings = await getSettings(tenant);
  const shopName = nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAtendimentoFila(tenant, atendimentoId);
  if (!apt) return c.json({ error: "Atendimento não encontrado." }, 404);
  await gerarFilaParaAtendimento(tenant, shopName, apt, settings.lembrete_janelas);
  return c.json({ ok: true });
});

lembretesRoutes.post("/api/lembretes/:id/enviado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const result = await marcarEnviado(tenant, Number(c.req.param("id")));
  if (!result.ok) return c.json({ error: "Item não encontrado." }, 404);
  return c.json({ ok: true });
});
