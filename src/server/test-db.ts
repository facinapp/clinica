/**
 * Adaptador SQLite em memória — SÓ para testes (`node --test`).
 *
 * Nunca é importado pelo Worker: o `node:sqlite` não existe no workerd.
 * Implementa a mesma interface `Database` de `db.ts`, então as rotas
 * rodam de verdade nos testes, contra o schema.sql real.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Comando, Database, DbRunResult } from "./db.ts";

export function makeTestDb(): { db: Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  const here = dirname(fileURLToPath(import.meta.url));
  const schema = readFileSync(join(here, "schema.sql"), "utf-8");
  sqlite.exec(schema);
  const db: Database = {
    async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async get<T>(sql: string, params: unknown[] = []): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...params) as T | undefined;
      return row ?? null;
    },
    async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
      const info = sqlite.prepare(sql).run(...params);
      return { lastInsertRowid: info.lastInsertRowid, changes: info.changes };
    },
    async exec(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
    // Igual ao D1: tudo numa transação, sem await no meio.
    async batch(comandos: Comando[]): Promise<void> {
      sqlite.exec("BEGIN");
      try {
        for (const cmd of comandos) sqlite.prepare(cmd.sql).run(...((cmd.params ?? []) as never[]));
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { db, sqlite };
}
