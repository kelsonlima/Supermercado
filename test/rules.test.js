"use strict";
// Testes das regras de negócio compartilhadas (public/rules.js). Rodam sem banco e sem internet: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../public/rules.js");

const rules = (extra = {}) =>
  R.normalizeRules(
    {
      zones: [{ name: "Centro", fee: "5,00" }, { name: "Jardim", fee: 8 }, { name: "Vizinho", fee: 0 }],
      minOrder: 30,
      freeAbove: 100,
      ...extra
    },
    { strict: true }
  );

test("pedido mínimo: bloqueia abaixo e diz quanto falta", () => {
  const r = R.calcTotals(2500, rules(), "Centro");
  assert.equal(r.ok, false);
  assert.match(r.error, /Pedido mínimo de R\$\s30,00/);
  assert.match(r.error, /Faltam R\$\s5,00/);
});

test("taxa vem do bairro e é somada ao total, em centavos", () => {
  const r = R.calcTotals(5000, rules(), "Centro");
  assert.deepEqual([r.ok, r.subtotalCents, r.feeCents, r.totalCents], [true, 5000, 500, 5500]);
});

test("bairro é reconhecido sem diferenciar maiúsculas e espaços", () => {
  assert.equal(R.calcTotals(5000, rules(), "  jardim ").feeCents, 800);
});

test("bairro obrigatório e bairro fora da lista são recusados", () => {
  assert.match(R.calcTotals(5000, rules(), "").error, /Escolha o bairro/);
  assert.match(R.calcTotals(5000, rules(), "Lua").error, /Ainda não entregamos/);
});

test("frete grátis vale a partir do valor configurado (inclusive no valor exato)", () => {
  const exact = R.calcTotals(10000, rules(), "Jardim");
  assert.equal(exact.freeShipping, true);
  assert.equal(exact.feeCents, 0);
  assert.equal(R.calcTotals(9999, rules(), "Jardim").feeCents, 800);
});

test("sem bairros cadastrados: atende qualquer endereço sem taxa", () => {
  const open = R.normalizeRules(null);
  const r = R.calcTotals(1234, open, "");
  assert.deepEqual([r.ok, r.feeCents, r.totalCents], [true, 0, 1234]);
});

test("carrinho vazio ou valor inválido não passa", () => {
  assert.equal(R.calcTotals(0, rules(), "Centro").ok, false);
  assert.equal(R.calcTotals(12.5, rules(), "Centro").ok, false);
});

test("normalizeRules (estrito) recusa dados quebrados com mensagem clara", () => {
  assert.throws(() => R.normalizeRules({ zones: [{ name: "A", fee: "abc" }] }, { strict: true }), /Taxa inválida/);
  assert.throws(() => R.normalizeRules({ zones: [{ name: "A", fee: 1 }, { name: "a", fee: 2 }] }, { strict: true }), /repetido/);
  assert.throws(() => R.normalizeRules({ minOrder: -1 }, { strict: true }), /mínimo inválido/);
  assert.throws(() => R.normalizeRules({ hours: [{ from: "10:00", to: "09:00" }] }, { strict: true }), /Horário inválido/);
  assert.throws(() => R.normalizeRules({ hours: [{ from: "08:00", to: "11:00" }, { from: "10:00", to: "12:00" }] }, { strict: true }), /sobrepor/);
  assert.throws(() => R.normalizeRules({ hours: [] }, { strict: true }), /pelo menos um horário/);
});

test("normalizeRules (leitura do banco) nunca quebra: cai no padrão", () => {
  const r = R.normalizeRules({ zones: "lixo", minOrder: "x", hours: [{ from: "25:00", to: "26:00" }] });
  assert.deepEqual(r.zones, []);
  assert.equal(r.minOrder, 0);
  assert.deepEqual(r.hours, R.DEFAULT_RULES.hours);
  assert.deepEqual(R.normalizeRules(null).hours, R.DEFAULT_RULES.hours);
});

test("horários: aberto/fechado, próximo horário e texto", () => {
  const h = R.DEFAULT_RULES.hours; // 08:00-11:30 e 14:00-16:30
  const at = (hh, mm) => hh * 60 + mm;
  assert.equal(R.isOpenAt(h, at(8, 0)), true);
  assert.equal(R.isOpenAt(h, at(11, 29)), true);
  assert.equal(R.isOpenAt(h, at(11, 30)), false); // o fim é exclusivo
  assert.equal(R.isOpenAt(h, at(12, 0)), false);
  assert.equal(R.nextOpening(h, at(12, 0)), "às 14h");
  assert.equal(R.nextOpening(h, at(17, 0)), "às 8h de amanhã");
  assert.equal(R.describeHours(h), "8h às 11h30 e 14h às 16h30");
});

test("hora da loja segue o fuso de Fortaleza, não o do aparelho", () => {
  assert.equal(R.minutesNow(new Date("2026-12-19T12:00:00Z"), R.TZ), 9 * 60);
  assert.equal(R.minutesNow(new Date("2026-12-19T02:30:00Z"), R.TZ), 23 * 60 + 30); // ainda é dia 18 lá
});

test("pagamento: o cliente só declara, nunca marca como pago", () => {
  const pix = R.resolvePayment({ payment: "Pix", pixPaid: true }, 5000);
  assert.equal(pix.claimed, true);
  assert.match(pix.summary, /conferir/);
  assert.equal("isPaid" in pix, false);
  assert.equal(R.resolvePayment({ payment: "Pix" }, 5000).claimed, false);
  const card = R.resolvePayment({ payment: "Cartão", cardType: R.CARD_TYPES[0], cardAlreadyPaid: true }, 5000);
  assert.equal(card.claimed, false);
  assert.equal(card.summary, R.CARD_TYPES[0]);
});

test("pagamento: troco só aparece quando o valor passa do total (que inclui a taxa)", () => {
  assert.match(R.resolvePayment({ payment: "Dinheiro físico", cashChange: 100 }, 5500).summary, /Troco para R\$\s100,00/);
  assert.match(R.resolvePayment({ payment: "Dinheiro físico", cashChange: 50 }, 5500).summary, /Sem troco/);
});

test("pagamento: forma desconhecida é recusada", () => {
  assert.throws(() => R.resolvePayment({ payment: "Cheque" }, 100), (e) => e.isRulesError === true);
});

test("telefone: compara pelos últimos 9 dígitos, com ou sem DDI e máscara", () => {
  const a = R.phoneKey("(83) 99368-5861");
  assert.equal(a, R.phoneKey("+55 83 993685861"));
  assert.equal(a, R.phoneKey("083993685861"));
  assert.notEqual(a, R.phoneKey("(83) 99368-5862"));
  assert.equal(R.phoneKey("123"), ""); // curto demais não serve para consulta
});

test("número do WhatsApp ganha o 55 uma única vez", () => {
  assert.equal(R.whatsappNumber("(83) 99368-5861"), "5583993685861");
  assert.equal(R.whatsappNumber("5583993685861"), "5583993685861");
  assert.equal(R.whatsappNumber("123", "5500000000000"), "5500000000000");
});

test("mensagem de cancelamento leva o motivo; entrega leva endereço e pagamento", () => {
  const order = { id: 128, name: "Ana", address: "Rua A, 1", paymentSummary: "Pix", total: 30.96, cancelReason: "sem estoque" };
  assert.match(R.customerMessage(order, R.CANCELLED), /cancelado: sem estoque/);
  const go = R.customerMessage(order, "A caminho (Delivery)");
  assert.match(go, /Rua A, 1/);
  assert.match(go, /R\$\s30,96/);
});
