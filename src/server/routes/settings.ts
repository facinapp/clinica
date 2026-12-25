/**
 * Configurações da clínica — horários, antecedência, lembretes, sinal e retorno.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import {
  getSettings, saveSettings, defaultSettings, parseHorarios,
  parseLembreteJanelas, parseSinalTipo, DIAS_SEMANA, chavePixValida,
} from "../lib/settings.ts";

export const settingsRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

settingsRoutes.get("/api/settings", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ ...settings, dias_semana: DIAS_SEMANA });
});

settingsRoutes.put("/api/settings", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const current = await getSettings(tenant);
  const next = { ...current };
  if (typeof body.nome === "string") next.nome = body.nome.slice(0, 120);
  if (typeof body.whatsapp === "string") next.whatsapp = body.whatsapp.slice(0, 20);
  if (typeof body.endereco === "string") next.endereco = body.endereco.slice(0, 200);
  if (typeof body.antecedencia_minima_min === "number" && body.antecedencia_minima_min >= 0 && body.antecedencia_minima_min <= 60 * 24) {
    next.antecedencia_minima_min = Math.floor(body.antecedencia_minima_min);
  }
  if (typeof body.intervalo_min === "number" && body.intervalo_min >= 15 && body.intervalo_min <= 120) {
    next.intervalo_min = Math.floor(body.intervalo_min);
  }
  if (body.horarios !== undefined) {
    const parsed = parseHorarios(body.horarios);
    if (!parsed) return c.json({ error: "Horários inválidos." }, 400);
    next.horarios = parsed;
  }
  if (body.lembrete_janelas !== undefined) {
    const parsed = parseLembreteJanelas(body.lembrete_janelas);
    if (!parsed) return c.json({ error: "Janelas de lembrete inválidas." }, 400);
    next.lembrete_janelas = parsed;
  }
  if (typeof body.retorno_dias === "number" && body.retorno_dias >= 1 && body.retorno_dias <= 365) {
    next.retorno_dias = Math.floor(body.retorno_dias);
  }
  if (body.sinal_tipo !== undefined) {
    const parsed = parseSinalTipo(body.sinal_tipo);
    if (!parsed) return c.json({ error: "Tipo de sinal inválido." }, 400);
    next.sinal_tipo = parsed;
  }
  if (typeof body.sinal_valor === "number" && body.sinal_valor >= 0) next.sinal_valor = body.sinal_valor;
  // Pix da própria clínica: CPF/CNPJ, celular +55, e-mail ou chave aleatória.
  if (body.pix_chave !== undefined) {
    const chave = String(body.pix_chave ?? "").trim();
    if (!chavePixValida(chave)) {
      return c.json({ error: "Chave Pix inválida. Use CPF ou CNPJ (só números), celular com +55, e-mail ou a chave aleatória." }, 400);
    }
    next.pix_chave = chave;
  }
  if (typeof body.pix_nome === "string") next.pix_nome = body.pix_nome.trim().slice(0, 25);
  if (typeof body.pix_cidade === "string") next.pix_cidade = body.pix_cidade.trim().slice(0, 15);
  await saveSettings(tenant, next);
  return c.json({ ok: true, settings: next });
});

settingsRoutes.get("/api/settings/folgas", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, profissional_id, dia_semana FROM folgas_profissional WHERE tenant_id = ? ORDER BY profissional_id, dia_semana",
    [tenant],
  );
  return c.json({ folgas: rows });
});

settingsRoutes.post("/api/settings/folgas", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { profissional_id?: number; dia_semana?: number } | null;
  const profissionalId = Number(body?.profissional_id ?? 0);
  const dia = Number(body?.dia_semana ?? -1);
  if (!Number.isInteger(profissionalId) || profissionalId <= 0) return c.json({ error: "Escolha o profissional." }, 400);
  if (!Number.isInteger(dia) || dia < 0 || dia > 6) return c.json({ error: "Dia inválido." }, 400);
  const profissional = await get<{ id: number }>(
    "SELECT id FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
  );
  if (!profissional) return c.json({ error: "Profissional não encontrado." }, 404);
  await run(
    "INSERT OR IGNORE INTO folgas_profissional (tenant_id, profissional_id, dia_semana) VALUES (?, ?, ?)",
    [tenant, profissionalId, dia],
  );
  return c.json({ ok: true }, 201);
});

settingsRoutes.delete("/api/settings/folgas/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  await run("DELETE FROM folgas_profissional WHERE id = ? AND tenant_id = ?", [Number(c.req.param("id")), tenant]);
  return c.json({ ok: true });
});

export { defaultSettings };
