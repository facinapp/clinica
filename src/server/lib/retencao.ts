/**
 * Retenção — sinal via Pix e lista "Hora de voltar".
 *
 * Tudo manual: o sinal é confirmado à mão pelo dono; o lembrete de retorno
 * é uma mensagem pronta via wa.me.
 */
import { get, query } from "../db.ts";
import type { SinalTipo } from "./settings.ts";

/** Arredonda reais para centavos, sem erro de ponto flutuante. */
export function arredondarCentavos(valor: number): number {
  return Math.round(valor * 100) / 100;
}

/**
 * Valor do sinal para um total: fixo (R$) ou percentual do total, limitado
 * ao total. Tipo "nenhum" ou total zerado -> 0.
 */
export function calcularSinal(tipo: SinalTipo, valorConfig: number, total: number): number {
  if (total <= 0) return 0;
  if (tipo === "fixo") return Math.min(arredondarCentavos(valorConfig), total);
  if (tipo === "percentual") return Math.min(arredondarCentavos((total * valorConfig) / 100), total);
  return 0;
}

/** Última visita concluída de cada paciente — base da lista "Hora de voltar". */
export interface RetornoRow {
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  ultima_visita: string;
  dias_sem_visita: number;
}

export async function listarRetorno(tenant: string, retornoDias: number, hojeISO: string): Promise<RetornoRow[]> {
  const rows = await query<{
    paciente_id: number; paciente_name: string; paciente_phone: string; ultima_visita: string;
  }>(
    `SELECT p.id as paciente_id, p.name as paciente_name, p.phone as paciente_phone,
            MAX(a.scheduled_date) as ultima_visita
     FROM pacientes p
     JOIN atendimentos a ON a.paciente_id = p.id AND a.tenant_id = p.tenant_id
     WHERE p.tenant_id = ? AND a.status = 'concluido'
       AND COALESCE(p.nao_receber_whatsapp, 0) = 0
     GROUP BY p.id
     HAVING ultima_visita <= date(?, '-' || ? || ' days')
     ORDER BY ultima_visita ASC`,
    [tenant, hojeISO, retornoDias],
  );
  return rows.map((r) => {
    const [y, m, d] = r.ultima_visita.split("-").map(Number);
    const [hy, hm, hd] = hojeISO.split("-").map(Number);
    const dias = Math.floor(
      (new Date(hy, hm - 1, hd).getTime() - new Date(y, m - 1, d).getTime()) / (24 * 3600 * 1000),
    );
    return { ...r, dias_sem_visita: dias };
  });
}

export async function confirmarSinal(tenant: string, atendimentoId: number): Promise<boolean> {
  const row = await get<{ id: number; sinal_status: string; sinal_valor: number }>(
    "SELECT id, sinal_status, sinal_valor FROM atendimentos WHERE id = ? AND tenant_id = ?",
    [atendimentoId, tenant],
  );
  if (!row || row.sinal_status !== "pendente" || row.sinal_valor <= 0) return false;
  const { run } = await import("../db.ts");
  await run(
    "UPDATE atendimentos SET sinal_status = 'confirmado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [atendimentoId, tenant],
  );
  return true;
}
