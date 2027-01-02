"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "defina FIRESTORE_EMULATOR_HOST para rodar os testes públicos com Firestore Emulator";

test("fluxo público de produtos, pedido e consulta usando Firestore", { skip }, async (t) => {
  process.env.DATABASE_URL = "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.NODE_ENV = "test";
  process.env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "demo-paleta";

  const { getDb } = require("../firestore-store");
  const database = getDb();
  const productId = "900000001";
  await database.collection("products").doc(productId).set({
    id: Number(productId),
    name: "Produto Emulator",
    price: 10,
    unit: "unidade",
    emoji: "🛍️",
    category: "Teste",
    brand: "",
    sku: "EMULATOR-1",
    imageUrl: "",
    active: true,
    trackStock: true,
    stockQty: 10
  });
  await database.collection("settings").doc("whatsapp").set({ value: "5583999999999" });
  await database.collection("settings").doc("pixKey").set({ value: "teste" });
  await database.collection("settings").doc("deliveryRules").set({
    value: { zones: [], minOrder: 0, freeAbove: 0, hours: [{ from: "00:00", to: "23:59" }], acceptOutsideHours: true }
  });

  const { app } = require("../server");
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const products = await fetch(`${base}/api/products`).then((response) => response.json());
  assert.ok(products.some((product) => product.id === Number(productId)));

  const settings = await fetch(`${base}/api/settings`).then((response) => response.json());
  assert.equal(settings.whatsapp, "5583999999999");

  const createdResponse = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Cliente Emulator",
      phone: "(83) 99999-1234",
      address: "Rua do Teste 1",
      consent: true,
      items: [{ productId: Number(productId), qty: 3 }],
      payment: "Pix",
      total: 0.01
    })
  });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 201, JSON.stringify(created));
  assert.equal(created.order.total, 30);

  const stock = (await database.collection("products").doc(productId).get()).data().stockQty;
  assert.equal(stock, 7);

  const tracked = await fetch(`${base}/api/orders/${created.order.id}`, {
    headers: { "x-order-token": created.token }
  });
  assert.equal(tracked.status, 200);

  const lookupResponse = await fetch(`${base}/api/orders/lookup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: created.order.id, phone: "+55 83 99999-1234" })
  });
  const lookup = await lookupResponse.json();
  assert.equal(lookupResponse.status, 200, JSON.stringify(lookup));
  assert.equal(lookup.order.id, created.order.id);
});
