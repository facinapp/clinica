/**
 * Seed do piloto clínica — dados de exemplo em PT-BR, sem dado real.
 *
 * Profissionais, tipos de atendimento, pacientes, leitos de observação.
 * O seed só insere quando a tabela está vazia no D1 inteiro (piloto) ou
 * quando o tenant novo não tem profissionais (seedTenant, cadastro).
 * Sample data must never fail a request; retry on the next one.
 */
import { get, query, run } from "./db.ts";

/** [id, name, email, especialidade, registro, color] */
const PROFISSIONAIS: ReadonlyArray<readonly [number, string, string, string, string, string]> = [
  [1, "Dra. Marina Oliveira", "", "Clínica Geral", "CRM 12345-PE", "#12663D"],
  [2, "Dr. Paulo Henrique Costa", "", "Pediatria", "CRM 23456-PE", "#0D4F2F"],
  [3, "Enf. Juliana Rocha", "", "Enfermagem", "COREN 34567-PE", "#78440A"],
];

/** [id, name, description, duration, price, color] */
const TIPOS: ReadonlyArray<readonly [number, string, string, number, number, string]> = [
  [1, "Consulta Geral", "Avaliação clínica geral com orientação.", 30, 150, "#12663D"],
  [2, "Retorno", "Retorno de consulta já realizada.", 20, 80, "#0D4F2F"],
  [3, "Pediatria", "Atendimento pediátrico.", 30, 180, "#78440A"],
  [4, "Avaliação", "Avaliação inicial com exame físico.", 40, 200, "#57534C"],
  [5, "Diária de observação", "Permanência em leito de observação.", 1440, 250, "#8B1D1D"],
];

/** [id, mrn, name, email, phone, genero, alergias] */
const PACIENTES: ReadonlyArray<readonly [number, string, string, string, string, string, string]> = [
  [1, "P-0001", "Ana Beatriz Souza", "", "81999112233", "feminino", "Dipirona"],
  [2, "P-0002", "Bruno Almeida", "", "81988223344", "masculino", ""],
  [3, "P-0003", "Carla Mendes", "", "81977334455", "feminino", "Penicilina"],
  [4, "P-0004", "Diego Ferreira", "", "81966445566", "masculino", ""],
];

/** [id, codigo, nome, status] */
const LEITOS: ReadonlyArray<readonly [number, string, string, string]> = [
  [1, "L-01", "Observação 1", "livre"],
  [2, "L-02", "Observação 2", "livre"],
  [3, "L-03", "Observação 3", "livre"],
  [4, "L-04", "Observação 4", "livre"],
];

async function seedIfEmpty(
  table: string,
  cols: string[],
  rows: ReadonlyArray<readonly unknown[]>,
): Promise<void> {
  const row = await get<{ count: number }>(`SELECT COUNT(*) as count FROM ${table}`);
  if ((row?.count ?? 0) > 0) return;
  const placeholders = cols.map(() => "?").join(", ");
  for (const values of rows) {
    await run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`, [...values]);
  }
}

export async function ensureSeeded(): Promise<void> {
  try {
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_prefix', 'ATD')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('patient_counter', '4')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('invoice_counter', '0')");
    await seedIfEmpty(
      "profissionais",
      ["id", "name", "email", "especialidade", "registro", "color"],
      PROFISSIONAIS,
    );
    await seedIfEmpty(
      "tipos_atendimento",
      ["id", "name", "description", "duration", "price", "color"],
      TIPOS,
    );
    await seedIfEmpty(
      "pacientes",
      ["id", "mrn", "name", "email", "phone", "genero", "alergias"],
      PACIENTES,
    );
    await seedIfEmpty("leitos", ["id", "codigo", "nome", "status"], LEITOS);
    await run(
      "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES ('default', 'Clínica Piloto', '')",
    );
  } catch {
    // Sample data must never fail a request; retry on the next one.
  }
}

/**
 * Seed de um tenant novo (cadastro): os mesmos profissionais, tipos e
 * leitos de exemplo do piloto, com o tenant_id do novo tenant.
 * Idempotente: se o tenant já tem profissionais, não faz nada.
 */
export async function seedTenant(tenant: string): Promise<void> {
  const existing = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM profissionais WHERE tenant_id = ?",
    [tenant],
  );
  if ((existing?.count ?? 0) > 0) return;
  for (const [, name, email, especialidade, registro, color] of PROFISSIONAIS) {
    await run(
      "INSERT INTO profissionais (tenant_id, name, email, especialidade, registro, color) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, name, email, especialidade, registro, color],
    );
  }
  for (const [, name, description, duration, price, color] of TIPOS) {
    await run(
      "INSERT INTO tipos_atendimento (tenant_id, name, description, duration, price, color) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, name, description, duration, price, color],
    );
  }
  for (const [, codigo, nome, status] of LEITOS) {
    await run(
      "INSERT INTO leitos (tenant_id, codigo, nome, status) VALUES (?, ?, ?, ?)",
      [tenant, codigo, nome, status],
    );
  }
  await run(
    "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES (?, '', '')",
    [tenant],
  );
  await run(
    "INSERT OR IGNORE INTO _meta (key, value) VALUES (?, '0')",
    [`booking_counter:${tenant}`],
  ).catch(() => null);
}

export async function listProfissionais(tenant: string): Promise<unknown[]> {
  return query("SELECT * FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant]);
}
