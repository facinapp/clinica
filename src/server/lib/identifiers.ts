/**
 * Identificadores — ATD-N (atendimento), P-NNNN (paciente), T-NN (senha
 * do dia), FAT-NNNN (faturamento). Contadores em `_meta`.
 */
import { get, run } from "../db.ts";

async function nextCounter(key: string): Promise<number> {
  const counter = await get<{ value: string }>("SELECT value FROM _meta WHERE key = ?", [key]);
  const next = (Number(counter?.value ?? 0) || 0) + 1;
  await run(
    "INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, String(next)],
  );
  return next;
}

/** Próximo identificador de atendimento (ATD-1, ATD-2, ...). */
export async function nextAtendimentoIdentifier(): Promise<string> {
  const row = await get<{ value: string }>(
    "SELECT value FROM _meta WHERE key = 'booking_prefix'",
  );
  const prefix = row?.value || "ATD";
  const next = await nextCounter("booking_counter");
  return `${prefix}-${next}`;
}

/** Próximo MRN do paciente nesta clínica (P-0001). */
export async function nextPatientMrn(tenant: string): Promise<string> {
  const row = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM pacientes WHERE tenant_id = ?",
    [tenant],
  );
  const next = (row?.count ?? 0) + 1;
  return `P-${String(next).padStart(4, "0")}`;
}

/** Próxima senha de encaixe do dia (T-01, T-02...) para o tenant. */
export async function nextSenhaDoDia(tenant: string, dateISO: string): Promise<string> {
  const row = await get<{ count: number }>(
    `SELECT COUNT(*) as count FROM atendimentos
     WHERE tenant_id = ? AND scheduled_date = ? AND is_encaixe = 1`,
    [tenant, dateISO],
  );
  const next = (row?.count ?? 0) + 1;
  return `T-${String(next).padStart(2, "0")}`;
}

/** Próximo número de faturamento (FAT-0001). */
export async function nextFaturamentoNumero(tenant: string): Promise<string> {
  const row = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM faturamentos WHERE tenant_id = ?",
    [tenant],
  );
  const next = (row?.count ?? 0) + 1;
  return `FAT-${String(next).padStart(4, "0")}`;
}
