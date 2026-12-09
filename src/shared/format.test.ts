import test from "node:test";
import assert from "node:assert/strict";
import {
  digitsOnly, formatPhoneBR, isValidPhoneBR, formatDateBR, parseDateBR,
  formatISODateBR, formatTimeBR, isValidTimeBR, formatBRL, isValidDateBR,
  minutesToTime,
} from "./format.ts";

test("format: telefone com máscara e validação com DDD", () => {
  assert.equal(formatPhoneBR("81999998888"), "(81) 99999-8888");
  assert.equal(formatPhoneBR("8133334444"), "(81) 3333-4444");
  assert.equal(isValidPhoneBR("(81) 99999-8888"), true);
  assert.equal(isValidPhoneBR("99999-8888"), false);
  assert.equal(isValidPhoneBR("(00) 99999-8888"), false);
  assert.equal(digitsOnly("(81) 99999-8888"), "81999998888");
});

test("format: datas DD/MM/AAAA e ISO", () => {
  assert.equal(formatDateBR("15012027"), "15/01/2027");
  assert.equal(parseDateBR("15/01/2027"), "2027-01-15");
  assert.equal(parseDateBR("31/02/2027"), null);
  assert.equal(parseDateBR("15-01-2027"), null);
  assert.equal(formatISODateBR("2027-01-15"), "15/01/2027");
  assert.equal(formatISODateBR("invalida"), "");
  assert.equal(isValidDateBR("2027-01-15"), true);
  assert.equal(isValidDateBR("2027-02-31"), false);
  assert.equal(isValidDateBR("15/01/2027"), false);
});

test("format: hora 24h e minutos para HH:MM", () => {
  assert.equal(formatTimeBR("0830"), "08:30");
  assert.equal(isValidTimeBR("08:30"), true);
  assert.equal(isValidTimeBR("24:00"), false);
  assert.equal(isValidTimeBR("8:30"), false);
  assert.equal(minutesToTime(480), "08:00");
  assert.equal(minutesToTime(125), "02:05");
  assert.equal(minutesToTime(0), "00:00");
});

test("format: dinheiro em R$", () => {
  assert.equal(formatBRL(45), "R$ 45,00");
  assert.equal(formatBRL(13.5), "R$ 13,50");
  assert.equal(formatBRL(0), "R$ 0,00");
});
