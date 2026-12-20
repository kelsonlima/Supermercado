"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { csvText, csvNum } = require("../routes-extra");

test("CSV: texto que começa com = + - @ é neutralizado (fórmula no Excel)", () => {
  assert.equal(csvText("=1+1"), "'=1+1");
  assert.equal(csvText("+5511999999999"), "'+5511999999999");
  assert.equal(csvText("-cmd"), "'-cmd");
  assert.equal(csvText("@SOMA(A1)"), "'@SOMA(A1)");
  assert.equal(csvText("Maria"), "Maria");
});

test("CSV: separador ; aspas e quebra de linha ficam protegidos", () => {
  assert.equal(csvText('Rua A; casa "B"'), '"Rua A; casa ""B"""');
  assert.equal(csvText("linha1\nlinha2"), "linha1 linha2");
  assert.equal(csvText(null), "");
});

test("CSV: números em formato brasileiro (vírgula decimal)", () => {
  assert.equal(csvNum(36.9), "36,90");
  assert.equal(csvNum("5"), "5,00");
  assert.equal(csvNum(null), "0,00");
});
