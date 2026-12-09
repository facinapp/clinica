import test from "node:test";
import assert from "node:assert/strict";
import { canTransition, ALLOWED_TRANSITIONS } from "./lib/atendimentos.ts";
import { calcularSinal, arredondarCentavos } from "./lib/retencao.ts";
import { statusFromTotais } from "./lib/faturamento.ts";
import { isValidPin, hashPin, verifyPin, signOwnerToken, verifyOwnerToken } from "./lib/owner-crypto.ts";
import { dueISO, janelaVencida } from "./lib/lembretes.ts";

test("fila: transições permitidas da máquina de status", () => {
  assert.equal(canTransition("agendado", "aguardando"), true);
  assert.equal(canTransition("aguardando", "em_atendimento"), true);
  assert.equal(canTransition("em_atendimento", "concluido"), true);
  assert.equal(canTransition("agendado", "faltou"), true);
  assert.equal(canTransition("agendado", "concluido"), false);
  assert.equal(canTransition("concluido", "aguardando"), false);
  assert.deepEqual(ALLOWED_TRANSITIONS.aguardando, ["em_atendimento", "faltou", "cancelado"]);
});

test("faturamento: status derivado em_aberto, parcial e pago", () => {
  assert.equal(statusFromTotais(100, 0), "em_aberto");
  assert.equal(statusFromTotais(100, 40), "parcial");
  assert.equal(statusFromTotais(100, 100), "pago");
});

test("sinal: cálculo fixo e percentual", () => {
  assert.equal(calcularSinal("nenhum", 50, 150), 0);
  assert.equal(calcularSinal("fixo", 30, 150), 30);
  assert.equal(calcularSinal("fixo", 200, 150), 150);
  assert.equal(calcularSinal("percentual", 20, 150), 30);
  assert.equal(arredondarCentavos(10.005), 10.01);
});

test("PIN: hash e verificação", async () => {
  assert.equal(isValidPin("12"), false);
  assert.equal(isValidPin("1234"), true);
  const hash = await hashPin("4321");
  assert.ok(hash.includes("$"));
  assert.equal(await verifyPin("4321", hash), true);
  assert.equal(await verifyPin("0000", hash), false);
});

test("PIN: token JWT do dono", async () => {
  const token = await signOwnerToken("segredo-de-teste-longo", "default", 60);
  assert.equal(await verifyOwnerToken(token, "segredo-de-teste-longo", "default"), true);
  assert.equal(await verifyOwnerToken(token, "outro", "default"), false);
  assert.equal(await verifyOwnerToken(token, "segredo-de-teste-longo", "outro"), false);
});

test("lembretes: dueISO e janela vencida", () => {
  const due = dueISO("2027-01-15", "10:00", 120);
  assert.equal(due, "2027-01-15T08:00");
  assert.equal(janelaVencida("2027-01-15T08:00", new Date(2027, 0, 15, 9, 0)), true);
  assert.equal(janelaVencida("2027-01-15T08:00", new Date(2027, 0, 15, 7, 0)), false);
});
