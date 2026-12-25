/**
 * Testes do núcleo comum (src/server/core/), iguais nos 20 apps.
 *
 * O primeiro teste confere que os arquivos deste app são exatamente os do
 * MANIFEST.json gerado na barbearia. Se falhar, alguém editou o núcleo neste
 * app: desfaça e edite na barbearia, depois rode
 * `node scripts/sincronizar-core.mjs <pasta-do-app>`.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { hashPin, verifyPin, hashLegado, signOwnerToken, verifyOwnerToken, isValidPin } from "./cripto.ts";
import { buildPixPayload, validatePixPayload, chavePixValida } from "./pix.ts";
import { verificarIdTokenGoogle } from "./google.ts";

const PASTA = new URL("./", import.meta.url);

test("núcleo: os arquivos batem com o MANIFEST.json (sem edição local)", () => {
  const manifesto = JSON.parse(readFileSync(new URL("MANIFEST.json", PASTA), "utf8")) as { arquivos: Record<string, string> };
  const locais = readdirSync(PASTA).filter((f) => f !== "MANIFEST.json").sort();
  assert.deepEqual(locais, Object.keys(manifesto.arquivos).sort(), "arquivos a mais ou a menos no núcleo");
  for (const arquivo of locais) {
    const hash = createHash("sha256").update(readFileSync(new URL(arquivo, PASTA))).digest("hex");
    assert.equal(hash, manifesto.arquivos[arquivo], `${arquivo} foi editado neste app; edite na barbearia e sincronize`);
  }
});

test("cripto: PIN e senha em PBKDF2; hash antigo ainda entra e é marcado para troca", async () => {
  const novo = await hashPin("1234");
  assert.match(novo, /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPin("1234", novo), true);
  assert.equal(await verifyPin("4321", novo), false);
  assert.equal(hashLegado(novo), false);
  const legado = "ab$" + createHash("sha256").update("ab:1234").digest("hex");
  assert.equal(await verifyPin("1234", legado), true);
  assert.equal(hashLegado(legado), true);
  // Iterações acima do teto não são aceitas (evita custo arbitrário).
  assert.equal(await verifyPin("1234", novo.replace("$100000$", "$9999999$")), false);
  assert.equal(isValidPin("12"), false);
  assert.equal(isValidPin("12345678"), true);
});

test("cripto: token só vale para o tenant e o segredo dele", async () => {
  const token = await signOwnerToken("segredo-a", "loja-a");
  assert.equal(await verifyOwnerToken(token, "segredo-a", "loja-a"), true);
  assert.equal(await verifyOwnerToken(token, "segredo-a", "loja-b"), false);
  assert.equal(await verifyOwnerToken(token, "segredo-b", "loja-a"), false);
  const vencido = await signOwnerToken("segredo-a", "loja-a", -10);
  assert.equal(await verifyOwnerToken(vencido, "segredo-a", "loja-a"), false);
});

test("pix: chave validada e BR Code com CRC certo", () => {
  for (const ok of ["", "12345678901", "12345678000199", "+5511999998888", "dono@loja.com", "123e4567-e89b-12d3-a456-426614174000"]) {
    assert.equal(chavePixValida(ok), true, ok);
  }
  for (const ruim of ["abc", "5511999998888", "123.456.789-01", "x".repeat(78)]) {
    assert.equal(chavePixValida(ruim), false, ruim);
  }
  const payload = buildPixPayload({ chave: "dono@loja.com", nome: "Loja", valor: 10, txid: "APT1" });
  assert.equal(validatePixPayload(payload), true);
});

test("google: só aceita token do nosso Client ID, válido, com e-mail verificado", async () => {
  const resposta = (dados: Record<string, unknown>, ok = true) =>
    (async () => ({ ok, json: async () => dados })) as unknown as typeof fetch;
  const bom = { aud: "meu-client", iss: "https://accounts.google.com", email: "Dono@Loja.com", email_verified: "true", exp: String(Math.floor(Date.now() / 1000) + 600), sub: "123", name: "Dono" };
  assert.deepEqual(await verificarIdTokenGoogle("meu-client", "t", resposta(bom)), { email: "dono@loja.com", nome: "Dono", sub: "123" });
  assert.equal(await verificarIdTokenGoogle("", "t", resposta(bom)), null, "sem Client ID não entra");
  assert.equal(await verificarIdTokenGoogle("meu-client", "t", resposta({ ...bom, aud: "outro-app" })), null);
  assert.equal(await verificarIdTokenGoogle("meu-client", "t", resposta({ ...bom, iss: "https://evil.example" })), null);
  assert.equal(await verificarIdTokenGoogle("meu-client", "t", resposta({ ...bom, email_verified: "false" })), null);
  assert.equal(await verificarIdTokenGoogle("meu-client", "t", resposta({ ...bom, exp: "1" })), null);
  assert.equal(await verificarIdTokenGoogle("meu-client", "t", resposta(bom, false)), null, "Google recusou o token");
});
