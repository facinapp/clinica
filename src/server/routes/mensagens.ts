/**
 * Mensagens do dono — avisos manuais para os pacientes via wa.me.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { renderMensagem, waMeLink } from "../../shared/mensagens.ts";

export const mensagensRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

mensagensRoutes.get("/api/mensagens", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT m.*, COUNT(e.id) as envios, SUM(CASE WHEN e.status = 'enviado' THEN 1 ELSE 0 END) as enviados
     FROM mensagens_agendadas m LEFT JOIN mensagem_envios e ON e.mensagem_id = m.id AND e.tenant_id = m.tenant_id
     WHERE m.tenant_id = ? GROUP BY m.id ORDER BY m.created_at DESC`,
    [tenant],
  );
  return c.json({ mensagens: rows });
});

mensagensRoutes.post("/api/mensagens", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    titulo?: string; mensagem?: string; paciente_id?: number; aluno_id?: number; enviar_apos?: string;
  } | null;
  const titulo = String(body?.titulo ?? "").trim();
  const mensagem = String(body?.mensagem ?? "").trim();
  if (!titulo) return c.json({ error: "Informe o título." }, 400);
  if (!mensagem) return c.json({ error: "Escreva a mensagem." }, 400);
  const enviarApos = String(body?.enviar_apos ?? "");
  const pacienteId = Number(body?.paciente_id ?? body?.aluno_id ?? 0);
  const res = await run(
    "INSERT INTO mensagens_agendadas (tenant_id, titulo, mensagem, tipo, enviar_apos) VALUES (?, ?, ?, 'manual', ?)",
    [tenant, titulo, mensagem, enviarApos],
  );
  const mensagemId = Number(res.lastInsertRowid);
  const pacientes = pacienteId > 0
    ? await query<{ id: number; name: string; phone: string }>(
        "SELECT id, name, phone FROM pacientes WHERE id = ? AND tenant_id = ? AND COALESCE(nao_receber_whatsapp, 0) = 0",
        [pacienteId, tenant],
      )
    : await query<{ id: number; name: string; phone: string }>(
        "SELECT id, name, phone FROM pacientes WHERE tenant_id = ? AND COALESCE(nao_receber_whatsapp, 0) = 0 ORDER BY name",
        [tenant],
      );
  for (const paciente of pacientes) {
    await run(
      "INSERT INTO mensagem_envios (tenant_id, mensagem_id, paciente_id) VALUES (?, ?, ?)",
      [tenant, mensagemId, paciente.id],
    );
  }
  return c.json({ ok: true, id: mensagemId, envios: pacientes.length }, 201);
});

mensagensRoutes.get("/api/mensagens/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const mensagem = await get(
    "SELECT * FROM mensagens_agendadas WHERE id = ? AND tenant_id = ?",
    [Number(c.req.param("id")), tenant],
  );
  if (!mensagem) return c.json({ error: "Mensagem não encontrada." }, 404);
  const envios = await query(
    `SELECT e.*, p.name as paciente_name, p.phone as paciente_phone
     FROM mensagem_envios e LEFT JOIN pacientes p ON p.id = e.paciente_id AND p.tenant_id = e.tenant_id
     WHERE e.tenant_id = ? AND e.mensagem_id = ? ORDER BY p.name`,
    [tenant, Number(c.req.param("id"))],
  );
  const texto = (mensagem as { mensagem: string }).mensagem;
  const lista = envios.map((e) => {
    const renderizada = renderMensagem(texto, (e as { paciente_name: string }).paciente_name ?? "");
    return {
      ...e,
      mensagem: renderizada,
      whatsapp_link: waMeLink((e as { paciente_phone: string }).paciente_phone ?? "", renderizada),
    };
  });
  return c.json({ ...mensagem, envios: lista });
});

mensagensRoutes.post("/api/mensagens/:id/envios/:envioId/enviado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const envio = await get<{ id: number }>(
    "SELECT id FROM mensagem_envios WHERE id = ? AND mensagem_id = ? AND tenant_id = ?",
    [Number(c.req.param("envioId")), Number(c.req.param("id")), tenant],
  );
  if (!envio) return c.json({ error: "Envio não encontrado." }, 404);
  await run(
    "UPDATE mensagem_envios SET status = 'enviado', enviado_em = datetime('now') WHERE id = ? AND tenant_id = ?",
    [Number(c.req.param("envioId")), tenant],
  );
  return c.json({ ok: true });
});

mensagensRoutes.delete("/api/mensagens/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  await run("DELETE FROM mensagem_envios WHERE mensagem_id = ? AND tenant_id = ?", [Number(c.req.param("id")), tenant]);
  await run("DELETE FROM mensagens_agendadas WHERE id = ? AND tenant_id = ?", [Number(c.req.param("id")), tenant]);
  return c.json({ ok: true });
});
