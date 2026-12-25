import test from "node:test";
import assert from "node:assert/strict";
import { buildPixPayload, crc16ccitt, validatePixPayload } from "./core/pix.ts";

test("Pix: CRC16-CCITT bate no payload gerado", () => {
  const payload = buildPixPayload({
    chave: "teste@facin.app",
    nome: "Clinica Piloto",
    cidade: "RECIFE",
    valor: 50,
    txid: "ATD1",
  });
  assert.ok(payload.startsWith("000201"));
  assert.ok(payload.includes("br.gov.bcb.pix"));
  assert.ok(validatePixPayload(payload));
  const body = payload.slice(0, -4);
  assert.equal(payload.slice(-4), crc16ccitt(body));
});

test("Pix: valor zero omite o campo 54", () => {
  const payload = buildPixPayload({
    chave: "chave",
    nome: "Nome",
    cidade: "CIDADE",
    valor: 0,
  });
  assert.ok(!payload.includes("540"));
  assert.ok(validatePixPayload(payload));
});
