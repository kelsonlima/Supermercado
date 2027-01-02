"use strict";

const { getFirebaseApp } = require("./firebase");
const Rules = require("./public/rules");

let db;

function getDb() {
  if (db) return db;
  const app = getFirebaseApp();
  if (!app) throw new Error("Firebase não está configurado no servidor.");
  db = app.firestore();
  return db;
}

function normalizeProduct(doc) {
  const data = doc.data();
  const id = Number(data.id == null ? doc.id : data.id);
  return {
    id,
    name: data.name,
    price: Number(data.price),
    unit: data.unit || "unidade",
    emoji: data.emoji || "🛍️",
    category: data.category || "Mercearia",
    brand: data.brand || "",
    sku: data.sku || "",
    image_url: data.imageUrl || data.image_url || "",
    active: data.active !== false,
    track_stock: data.trackStock === true || data.track_stock === true,
    stock_qty: Number(data.stockQty ?? data.stock_qty ?? 0),
    stock_min: Number(data.stockMin ?? data.stock_min ?? 0)
  };
}

async function listProducts(includeInactive) {
  const snapshot = await getDb().collection("products").get();
  const products = snapshot.docs.map(normalizeProduct);
  return includeInactive ? products : products.filter((product) => product.active);
}

async function loadSettings() {
  const database = getDb();
  const refs = ["whatsapp", "pixKey", "deliveryRules"].map((key) => database.collection("settings").doc(key));
  const snapshots = await database.getAll(...refs);
  const out = { whatsapp: "", pixKey: "", rules: null };
  for (const snapshot of snapshots) {
    if (!snapshot.exists) continue;
    const data = snapshot.data();
    const value = data.value !== undefined ? data.value : data;
    if (snapshot.id === "deliveryRules") out.rules = typeof value === "string" ? JSON.parse(value) : value;
    else out[snapshot.id] = String(value == null ? "" : value);
  }
  return out;
}

async function createOrder({ customer, wanted, rules, body, tokenHash, now }) {
  const database = getDb();
  const productRefs = [...wanted.keys()].map((id) => database.collection("products").doc(String(id)));
  const counterRef = database.collection("counters").doc("orders");

  return database.runTransaction(async (transaction) => {
    const productSnapshots = await transaction.getAll(...productRefs);
    const counterSnapshot = await transaction.get(counterRef);
    const products = productSnapshots.map(normalizeProduct);
    const byId = new Map(products.map((product) => [product.id, product]));

    const lines = [];
    let subtotalCents = 0;
    for (const [id, qty] of wanted) {
      const product = byId.get(id);
      if (!product) throw Object.assign(new Error("Algum produto do carrinho não está mais disponível. Atualize a página."), { status: 409 });
      if (product.active === false) throw Object.assign(new Error(`${product.name} está indisponível no momento.`), { status: 409 });
      if (Number(product.price) <= 0) throw Object.assign(new Error(`Atualize o preço de ${product.name} antes de finalizar o pedido.`), { status: 409 });
      if (product.track_stock && product.stock_qty < qty) {
        throw Object.assign(new Error(product.stock_qty <= 0
          ? `${product.name} esgotou. Remova do carrinho para continuar.`
          : `${product.name}: só restam ${product.stock_qty} em estoque. Ajuste a quantidade.`), { status: 409 });
      }
      subtotalCents += Math.round(Number(product.price) * 100) * qty;
      lines.push({ id, product_id: id, name: product.name, price: Number(product.price), qty, tracked: product.track_stock });
    }

    const totals = Rules.calcTotals(subtotalCents, rules, customer.neighborhood);
    if (!totals.ok) throw Object.assign(new Error(totals.error), { status: 409 });
    let payment;
    try {
      payment = Rules.resolvePayment(body, totals.totalCents);
    } catch (error) {
      if (error && error.isRulesError) throw Object.assign(error, { status: 400 });
      throw error;
    }
    const nextId = Number(counterSnapshot.exists ? counterSnapshot.data().nextId : 1);
    const orderId = Number.isInteger(nextId) && nextId > 0 ? nextId : 1;
    const orderRef = database.collection("orders").doc(String(orderId));
    const orderItems = lines.map((line) => ({
      product_id: line.id,
      name: line.name,
      price: line.price,
      qty: line.qty
    }));
    const order = {
      id: orderId,
      token_hash: tokenHash,
      name: customer.name,
      phone: customer.phone,
      address: customer.address,
      notes: customer.notes,
      payment: payment.payment,
      payment_summary: payment.summary,
      is_paid: false,
      payment_claimed: payment.claimed,
      total: totals.totalCents / 100,
      subtotal: totals.subtotalCents / 100,
      delivery_fee: totals.feeCents / 100,
      neighborhood: totals.zone ? totals.zone.name : customer.neighborhood,
      consent_at: now,
      status: "Pedido enviado",
      created_at: now,
      items: orderItems
    };

    transaction.set(orderRef, order);
    transaction.set(counterRef, { nextId: orderId + 1 });
    for (const line of lines) {
      const product = byId.get(line.id);
      if (product.track_stock) {
        transaction.update(database.collection("products").doc(String(line.id)), { stockQty: product.stock_qty - line.qty });
      }
    }

    return { order, lines: orderItems };
  });
}

async function getOrder(id) {
  const snapshot = await getDb().collection("orders").doc(String(id)).get();
  if (!snapshot.exists) return null;
  const order = snapshot.data();
  return {
    id: Number(order.id),
    token_hash: order.token_hash,
    name: order.name,
    phone: order.phone,
    address: order.address,
    notes: order.notes || "",
    payment: order.payment,
    payment_summary: order.payment_summary,
    is_paid: order.is_paid,
    payment_claimed: order.payment_claimed,
    total: order.total,
    subtotal: order.subtotal,
    delivery_fee: order.delivery_fee,
    neighborhood: order.neighborhood || "",
    consent_at: order.consent_at,
    status: order.status,
    created_at: order.created_at && typeof order.created_at.toDate === "function"
      ? order.created_at.toDate()
      : order.created_at,
    items: Array.isArray(order.items) ? order.items : []
  };
}

async function hasOrderAccess(id, tokenHash) {
  const database = getDb();
  const order = await getOrder(id);
  if (order && order.token_hash === tokenHash) return true;
  const snapshot = await database.collection("orderAccessTokens").doc(tokenHash).get();
  return snapshot.exists && Number(snapshot.data().orderId) === Number(id);
}

async function createLookupToken(id, tokenHash) {
  const database = getDb();
  await database.collection("orderAccessTokens").doc(tokenHash).set({
    orderId: Number(id),
    createdAt: new Date()
  });
  const recent = await database.collection("orderAccessTokens")
    .where("orderId", "==", Number(id))
    .orderBy("createdAt", "desc")
    .limit(11)
    .get();
  if (recent.size > 10) {
    const batch = database.batch();
    recent.docs.slice(10).forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
}

module.exports = { getDb, listProducts, loadSettings, createOrder, getOrder, hasOrderAccess, createLookupToken };
