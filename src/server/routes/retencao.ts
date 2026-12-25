/**
 * Retenção — lista "Hora de voltar" com mensagem pronta via wa.me.
 */
import { Hono } from "hono";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { listarRetorno } from "../lib/retencao.ts";
import { retornoMessage, waMeLink } from "../../shared/mensagens.ts";
import { lerPlano } from "../lib/plg.ts";

export const retencaoRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

retencaoRoutes.get("/api/retencao/retorno", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const plano = await lerPlano(tenant);
  if (!plano.recursos.hora_de_voltar) {
    return c.json({ error: "A lista Hora de voltar entra no plano pago." }, 403);
  }
  const settings = await getSettings(tenant);
  const shopName = nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const rows = await listarRetorno(tenant, settings.retorno_dias, todayISO());
  const lista = rows.map((r) => {
    const mensagem = retornoMessage({
      shopName,
      clientName: r.paciente_name,
      diasSemVisita: r.dias_sem_visita,
    });
    return { ...r, mensagem, whatsapp_link: waMeLink(r.paciente_phone, mensagem) };
  });
  return c.json({ retorno_dias: settings.retorno_dias, lista });
});
