/**
 * Plano da clínica, relatórios e caixa por período.
 * Leitura do uso é sempre aberta. Relatório, caixa avançado e a fila
 * unificada de mensagens só no plano pago. Ativação é manual, sem cobrança.
 */
import { Hono } from "hono";
import { query } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { listarFila } from "../lib/lembretes.ts";
import { listarRetorno } from "../lib/retencao.ts";
import { getSettings } from "../lib/settings.ts";
import { retornoMessage, waMeLink } from "../../shared/mensagens.ts";
import {
  definirPlano, definirProfissionaisExtras, lerPlano, mesSaoPaulo, type PlanoNome,
} from "../lib/plg.ts";

export const planoRoutes = new Hono();

async function guard(c: Parameters<typeof requireOwner>[0]) {
  return (await requireOwner(c)) !== null;
}

function periodo(c: { req: { query: (name: string) => string | undefined } }, mes: string) {
  const de = c.req.query("de") || `${mes}-01`;
  const ate = c.req.query("ate") || `${mes}-31`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
    return null;
  }
  return { de, ate };
}

planoRoutes.get("/api/owner/plano", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  return c.json(await lerPlano(tenantId(c)));
});

planoRoutes.post("/api/owner/plano", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { plano?: string } | null;
  const plano = body?.plano === "pago" || body?.plano === "gratis" ? body.plano as PlanoNome : null;
  if (!plano) return c.json({ error: "Informe o plano: grátis ou pago." }, 400);
  const estado = await definirPlano(tenantId(c), plano);
  return c.json({ ok: true, ...estado });
});

planoRoutes.post("/api/owner/plano/extras", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { profissionais_extras?: number } | null;
  const n = Number(body?.profissionais_extras);
  if (!Number.isFinite(n) || n < 0) return c.json({ error: "Informe a quantidade de profissionais extras." }, 400);
  const estado = await definirProfissionaisExtras(tenantId(c), n);
  return c.json({ ok: true, ...estado });
});

planoRoutes.get("/api/owner/relatorios", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const plano = await lerPlano(tenant);
  if (!plano.recursos.relatorios) {
    return c.json({ error: "Os relatórios entram no plano pago." }, 403);
  }
  const janela = periodo(c, plano.mes);
  if (!janela) return c.json({ error: "Informe o período com datas válidas." }, 400);
  const porProfissional = await query(
    `SELECT COALESCE(pr.name, 'Sem profissional') as profissional,
            SUM(CASE WHEN a.status = 'concluido' THEN 1 ELSE 0 END) as concluidos,
            SUM(CASE WHEN a.status = 'faltou' THEN 1 ELSE 0 END) as faltas,
            SUM(CASE WHEN a.status = 'concluido' THEN a.total ELSE 0 END) as receita
     FROM atendimentos a
     LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     WHERE a.tenant_id = ? AND a.scheduled_date >= ? AND a.scheduled_date <= ?
     GROUP BY a.profissional_id
     ORDER BY concluidos DESC, profissional`,
    [tenant, janela.de, janela.ate],
  );
  const porTipo = await query(
    `SELECT COALESCE(t.name, 'Sem tipo') as tipo,
            SUM(CASE WHEN a.status = 'concluido' THEN 1 ELSE 0 END) as concluidos,
            SUM(CASE WHEN a.status = 'concluido' THEN a.total ELSE 0 END) as receita
     FROM atendimentos a
     LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
     WHERE a.tenant_id = ? AND a.scheduled_date >= ? AND a.scheduled_date <= ?
     GROUP BY a.tipo_id
     ORDER BY concluidos DESC, tipo`,
    [tenant, janela.de, janela.ate],
  );
  const totais = await query<{ concluidos: number; faltas: number; minutos: number | null }>(
    `SELECT
       SUM(CASE WHEN status = 'concluido' THEN 1 ELSE 0 END) as concluidos,
       SUM(CASE WHEN status = 'faltou' THEN 1 ELSE 0 END) as faltas,
       AVG(CASE WHEN status = 'concluido' AND created_at != '' AND updated_at != ''
         THEN (julianday(updated_at) - julianday(created_at)) * 24 * 60 END) as minutos
     FROM atendimentos
     WHERE tenant_id = ? AND scheduled_date >= ? AND scheduled_date <= ?`,
    [tenant, janela.de, janela.ate],
  );
  const leitos = await query<{ internacoes: number; diarias: number }>(
    `SELECT COUNT(*) as internacoes, COALESCE(SUM(diaria_valor), 0) as diarias
     FROM internacoes
     WHERE tenant_id = ? AND date(admitido_em) >= ? AND date(admitido_em) <= ?`,
    [tenant, janela.de, janela.ate],
  );
  const linha = totais[0] ?? { concluidos: 0, faltas: 0, minutos: null };
  const base = Number(linha.concluidos ?? 0) + Number(linha.faltas ?? 0);
  return c.json({
    de: janela.de,
    ate: janela.ate,
    por_profissional: porProfissional,
    por_tipo: porTipo,
    taxa_falta: base === 0 ? 0 : Number(linha.faltas ?? 0) / base,
    faltas: Number(linha.faltas ?? 0),
    concluidos: Number(linha.concluidos ?? 0),
    minutos_ate_conclusao: linha.minutos == null ? null : Math.round(Number(linha.minutos)),
    leitos: leitos[0] ?? { internacoes: 0, diarias: 0 },
  });
});

planoRoutes.get("/api/owner/caixa-avancado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const plano = await lerPlano(tenant);
  if (!plano.recursos.caixa_avancado) {
    return c.json({ error: "O caixa por período entra no plano pago." }, 403);
  }
  const janela = periodo(c, plano.mes);
  if (!janela) return c.json({ error: "Informe o período com datas válidas." }, 400);
  const porProfissional = await query(
    `SELECT COALESCE(pr.name, 'Sem profissional') as profissional,
            COALESCE(SUM(f.pago), 0) as recebido,
            COUNT(f.id) as lancamentos
     FROM faturamentos f
     JOIN atendimentos a ON a.id = f.atendimento_id AND a.tenant_id = f.tenant_id
     LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     WHERE f.tenant_id = ? AND f.anulado = 0
       AND date(f.created_at) >= ? AND date(f.created_at) <= ?
     GROUP BY a.profissional_id
     ORDER BY recebido DESC`,
    [tenant, janela.de, janela.ate],
  );
  const abertos = await query(
    `SELECT f.numero, f.total, f.pago, f.saldo, f.status, f.created_at,
            CAST(julianday('now') - julianday(f.created_at) AS INTEGER) as idade_dias,
            p.name as paciente_name
     FROM faturamentos f
     LEFT JOIN pacientes p ON p.id = f.paciente_id AND p.tenant_id = f.tenant_id
     WHERE f.tenant_id = ? AND f.anulado = 0 AND f.status IN ('em_aberto', 'parcial')
     ORDER BY f.created_at ASC`,
    [tenant],
  );
  const resumo = await query<{ total: number; pago: number; saldo: number; lancamentos: number }>(
    `SELECT COALESCE(SUM(total), 0) as total, COALESCE(SUM(pago), 0) as pago,
            COALESCE(SUM(saldo), 0) as saldo, COUNT(*) as lancamentos
     FROM faturamentos
     WHERE tenant_id = ? AND anulado = 0
       AND date(created_at) >= ? AND date(created_at) <= ?`,
    [tenant, janela.de, janela.ate],
  );
  return c.json({
    de: janela.de,
    ate: janela.ate,
    resumo: resumo[0] ?? { total: 0, pago: 0, saldo: 0, lancamentos: 0 },
    por_profissional: porProfissional,
    em_aberto: abertos,
  });
});

planoRoutes.get("/api/owner/caixa-avancado/export", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const plano = await lerPlano(tenant);
  if (!plano.recursos.caixa_avancado) {
    return c.json({ error: "A exportação do caixa entra no plano pago." }, 403);
  }
  const janela = periodo(c, plano.mes);
  if (!janela) return c.json({ error: "Informe o período com datas válidas." }, 400);
  const linhas = await query<{
    numero: string; created_at: string; paciente_name: string; status: string;
    total: number; pago: number; saldo: number;
  }>(
    `SELECT f.numero, f.created_at, COALESCE(p.name, '') as paciente_name, f.status, f.total, f.pago, f.saldo
     FROM faturamentos f
     LEFT JOIN pacientes p ON p.id = f.paciente_id AND p.tenant_id = f.tenant_id
     WHERE f.tenant_id = ? AND f.anulado = 0
       AND date(f.created_at) >= ? AND date(f.created_at) <= ?
     ORDER BY f.created_at`,
    [tenant, janela.de, janela.ate],
  );
  const csv = ["numero;data;paciente;situacao;total;pago;saldo"];
  for (const linha of linhas) {
    csv.push([
      linha.numero,
      String(linha.created_at ?? "").slice(0, 10),
      String(linha.paciente_name ?? "").replaceAll(";", ","),
      linha.status,
      linha.total,
      linha.pago,
      linha.saldo,
    ].join(";"));
  }
  return c.json({
    nome: `caixa-${janela.de}-a-${janela.ate}.csv`,
    conteudo: csv.join("\n"),
  });
});

planoRoutes.get("/api/owner/fila-mensagens", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const plano = await lerPlano(tenant);
  if (!plano.recursos.fila_unificada) {
    return c.json({ error: "A fila única de mensagens entra no plano pago. O envio continua manual." }, 403);
  }
  const settings = await getSettings(tenant);
  const shopName = (c.env?.FACIN_SHOP_NAME as string) || settings.nome || "Clínica";
  const hoje = new Date().toISOString().slice(0, 10);
  const fila = await listarFila(tenant);
  const retornos = await listarRetorno(tenant, settings.retorno_dias, hoje);
  const voltar = retornos.map((r) => {
    const mensagem = retornoMessage({
      shopName,
      clientName: r.paciente_name,
      diasSemVisita: r.dias_sem_visita,
    });
    return { ...r, mensagem, whatsapp_link: waMeLink(r.paciente_phone, mensagem) };
  });
  return c.json({ confirmacoes: fila, hora_de_voltar: voltar });
});

export { mesSaoPaulo };
