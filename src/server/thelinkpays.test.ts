import assert from "node:assert/strict";
import { test } from "node:test";
import { bindDatabase } from "./db.ts";
import { makeTestDb } from "./test-db.ts";
import { configurarThelinkpays, linkDeUpgrade, sincronizarPlano } from "./lib/thelinkpays.ts";

// Plano pago vendido no thelinkpays: a linha local do tenant segue o que o
// thelinkpays diz. O thelinkpays aqui é um fetch falso.
const TABELA = "tenant_plano";
const ENV = { THELINKPAYS_SECRET: "tlp_sk_teste_123", THELINKPAYS_URL: "https://thelinkpays.test" };

let n = 0;
function preparar(t: { after: (fn: () => void) => void }, responder: (url: string) => { status: number; body: unknown }) {
  const { db, sqlite } = makeTestDb();
  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${TABELA} (tenant_id TEXT PRIMARY KEY, plano TEXT NOT NULL DEFAULT 'gratis', origem TEXT NOT NULL DEFAULT 'manual')`);
  bindDatabase(db);
  const chamadas: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    chamadas.push(url);
    const r = responder(url);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = original; sqlite.close(); });
  // Chave nova a cada teste: cliente (e cache) novo.
  configurarThelinkpays({ ...ENV, THELINKPAYS_SECRET: `tlp_sk_teste_${n++}` });
  const linha = (tenant: string) => {
    const row = sqlite.prepare(`SELECT plano, origem FROM ${TABELA} WHERE tenant_id = ?`).get(tenant) as { plano: string; origem: string } | undefined;
    return row ? { plano: row.plano, origem: row.origem } : undefined;
  };
  return { chamadas, linha, sqlite };
}

const pago = (account: string) => ({ account, plan: "paid", state: "ACTIVE", validUntil: null, limits: null });
const gratis = (account: string) => ({ account, plan: "free", state: null, validUntil: null, limits: { uso: 30 } });

test("pago no thelinkpays vira plano pago local", async (t) => {
  const { linha, chamadas } = preparar(t, () => ({ status: 200, body: pago("loja-a") }));
  const r = await sincronizarPlano("loja-a");
  assert.deepEqual(r, { ligado: true, plano: "pago", origem: "thelinkpays" });
  assert.deepEqual(linha("loja-a"), { plano: "pago", origem: "thelinkpays" });
  assert.match(chamadas[0], /\/api\/sdk\/v1\/plan\?account=loja-a$/);
});

test("assinatura que acabou volta ao grátis; ativação manual não é desfeita", async (t) => {
  const { linha, sqlite } = preparar(t, (url) => ({ status: 200, body: gratis(new URL(url).searchParams.get("account") ?? "") }));
  sqlite.prepare(`INSERT INTO ${TABELA} (tenant_id, plano, origem) VALUES ('loja-b', 'pago', 'thelinkpays')`).run();
  sqlite.prepare(`INSERT INTO ${TABELA} (tenant_id, plano, origem) VALUES ('loja-c', 'pago', 'manual')`).run();
  assert.equal((await sincronizarPlano("loja-b")).plano, "gratis");
  assert.equal(linha("loja-b")?.plano, "gratis");
  assert.equal((await sincronizarPlano("loja-c")).plano, "pago");
  assert.deepEqual(linha("loja-c"), { plano: "pago", origem: "manual" });
});

test("thelinkpays fora do ar não mexe no plano", async (t) => {
  const { linha, sqlite } = preparar(t, () => ({ status: 503, body: { error: { code: "DOWN", message: "fora" } } }));
  sqlite.prepare(`INSERT INTO ${TABELA} (tenant_id, plano, origem) VALUES ('loja-d', 'pago', 'thelinkpays')`).run();
  assert.equal((await sincronizarPlano("loja-d")).plano, "pago");
  assert.equal(linha("loja-d")?.plano, "pago");
});

test("atualizar=1 ignora a resposta guardada (volta do pagamento)", async (t) => {
  let pagou = false;
  preparar(t, (url) => {
    const account = new URL(url).searchParams.get("account") ?? "";
    return { status: 200, body: pagou ? pago(account) : gratis(account) };
  });
  assert.equal((await sincronizarPlano("loja-e")).plano, "gratis");
  pagou = true;
  assert.equal((await sincronizarPlano("loja-e")).plano, "gratis", "cache de 60 s");
  assert.equal((await sincronizarPlano("loja-e", true)).plano, "pago");
});

test("link de assinatura vem do thelinkpays", async (t) => {
  preparar(t, () => ({ status: 200, body: { url: "https://thelinkpays.test/upgrade/abc", expiresAt: "2030-01-01T00:00:00Z" } }));
  assert.equal(await linkDeUpgrade("loja-f", "https://app.test/painel?upgrade=voltou"), "https://thelinkpays.test/upgrade/abc");
});

test("sem a chave no Worker nada é chamado", async (t) => {
  const { chamadas } = preparar(t, () => ({ status: 200, body: pago("x") }));
  configurarThelinkpays({});
  assert.deepEqual(await sincronizarPlano("loja-g"), { ligado: false, plano: "gratis", origem: "" });
  assert.equal(await linkDeUpgrade("loja-g", "https://app.test/"), null);
  assert.equal(chamadas.length, 0);
});
