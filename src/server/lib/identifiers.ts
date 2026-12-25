/**
 * Identificadores — ATD-N (atendimento), P-NNNN (paciente), T-NN (senha
 * do dia), FAT-NNNN (faturamento). Contadores em `_meta`.
 *
 * Todo número sai de um contador incrementado numa instrução só
 * (`UPDATE ... RETURNING`), sem corrida entre dois pedidos. Antes era ler e
 * depois gravar (ou `COUNT(*) + 1`): dois atendimentos ao mesmo tempo pegavam
 * o mesmo número e um deles falhava com erro 500 no índice único; e depois
 * de apagar um paciente, o `COUNT(*) + 1` repetia o prontuário de outro.
 *
 *  - ATD-N: um contador só para o D1 inteiro (`booking_counter`).
 *  - P-NNNN e FAT-NNNN: um contador por clínica (`mrn:<tenant>`,
 *    `fat:<tenant>`), porque o número é da clínica. A troca de endereço move
 *    essas chaves junto (routes/auth.ts).
 *
 * Cada contador é alinhado ao maior número já usado antes do primeiro uso,
 * para nunca repetir um identificador emitido pelo contador antigo.
 */
import { get, run } from "../db.ts";

let atdAlinhado = false;

async function alinharAtd(): Promise<void> {
  await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
  const maior = await get<{ n: number | null }>(
    "SELECT MAX(CAST(SUBSTR(identifier, INSTR(identifier, '-') + 1) AS INTEGER)) as n FROM atendimentos",
  );
  const n = Number(maior?.n ?? 0);
  if (Number.isFinite(n) && n > 0) {
    await run(
      "UPDATE _meta SET value = CAST(? AS TEXT) WHERE key = 'booking_counter' AND CAST(value AS INTEGER) < ?",
      [n, n],
    );
  }
  atdAlinhado = true;
}

async function incrementar(key: string): Promise<number | null> {
  const row = await get<{ value: string }>(
    "UPDATE _meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = ? RETURNING value",
    [key],
  );
  const next = parseInt(row?.value ?? "", 10);
  return Number.isFinite(next) ? next : null;
}

/** Próximo identificador de atendimento (ATD-1, ATD-2, ...), único no D1 inteiro. */
export async function nextAtendimentoIdentifier(): Promise<string> {
  if (!atdAlinhado) await alinharAtd();
  let next = await incrementar("booking_counter");
  if (next === null) {
    // Banco sem a linha do contador (ex.: D1 recém-criado): cria, alinha e tenta de novo.
    await alinharAtd();
    next = await incrementar("booking_counter");
  }
  if (next === null) throw new Error("Contador de atendimentos indisponível.");
  const prefix = await get<{ value: string }>("SELECT value FROM _meta WHERE key = 'booking_prefix'");
  return `${prefix?.value || "ATD"}-${next}`;
}

/**
 * Contador por clínica. Na primeira vez a linha nasce com o maior número já
 * usado na tabela (INSERT OR IGNORE: dois pedidos juntos não duplicam).
 */
async function proximoDaClinica(key: string, maiorSql: string, tenant: string): Promise<number> {
  await run(
    `INSERT OR IGNORE INTO _meta (key, value) SELECT ?, CAST(COALESCE((${maiorSql}), 0) AS TEXT)`,
    [key, tenant],
  );
  const next = await incrementar(key);
  if (next === null) throw new Error("Contador indisponível.");
  return next;
}

/** Próximo MRN do paciente nesta clínica (P-0001). */
export async function nextPatientMrn(tenant: string): Promise<string> {
  const next = await proximoDaClinica(
    `mrn:${tenant}`,
    "SELECT MAX(CAST(SUBSTR(mrn, 3) AS INTEGER)) FROM pacientes WHERE tenant_id = ? AND mrn LIKE 'P-%'",
    tenant,
  );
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
  const next = await proximoDaClinica(
    `fat:${tenant}`,
    "SELECT MAX(CAST(SUBSTR(numero, 5) AS INTEGER)) FROM faturamentos WHERE tenant_id = ? AND numero LIKE 'FAT-%'",
    tenant,
  );
  return `FAT-${String(next).padStart(4, "0")}`;
}

/** Chaves de `_meta` que pertencem a uma clínica (a troca de endereço move). */
export function chavesDoTenant(tenant: string): string[] {
  return [`mrn:${tenant}`, `fat:${tenant}`, `booking_counter:${tenant}`];
}
