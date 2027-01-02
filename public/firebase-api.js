"use strict";

(function () {
  const CONFIG = window.PALETA_FIREBASE_CONFIG;
  const ADMIN_EMAIL = window.PALETA_ADMIN_EMAIL;

  firebase.initializeApp(CONFIG);
  const auth = firebase.auth();
  const db = firebase.firestore();

  const jsonResponse = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });

  function requireAdmin() {
    const user = auth.currentUser;
    if (!user || user.email !== ADMIN_EMAIL) throw Object.assign(new Error("Sessão expirada. Entre novamente."), { status: 401 });
  }

  async function sha256(value) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function normalizeProduct(doc) {
    const data = doc.data();
    return {
      id: Number(data.id == null ? doc.id : data.id),
      name: data.name || "",
      price: Number(data.price || 0),
      unit: data.unit || "unidade",
      emoji: data.emoji || "🛍️",
      category: data.category || "Mercearia",
      brand: data.brand || "",
      sku: data.sku || "",
      imageUrl: data.imageUrl || data.image_url || "",
      active: data.active !== false,
      trackStock: data.trackStock === true || data.track_stock === true,
      stockQty: Number(data.stockQty ?? data.stock_qty ?? 0),
      stockMin: Number(data.stockMin ?? data.stock_min ?? 0)
    };
  }

  function mapOrder(data) {
    const created = data.createdAt && data.createdAt.toDate ? data.createdAt.toDate() : new Date(data.createdAt || Date.now());
    return {
      id: Number(data.id),
      isoDate: created.toISOString().slice(0, 10),
      date: created.toLocaleString("pt-BR"),
      name: data.name || "",
      phone: data.phone || "",
      address: data.address || "",
      payment: data.payment || "",
      paymentSummary: data.paymentSummary || data.payment_summary || "",
      isPaid: data.isPaid === true,
      notes: data.notes || "",
      items: Array.isArray(data.items) ? data.items : [],
      subtotal: Number(data.subtotal ?? data.total ?? 0),
      deliveryFee: Number(data.deliveryFee ?? data.delivery_fee ?? 0),
      neighborhood: data.neighborhood || "",
      total: Number(data.total || 0),
      status: data.status || "Pedido enviado",
      paymentClaimed: data.paymentClaimed === true,
      paidAt: data.paidAt || null,
      cancelReason: data.cancelReason || "",
      cancelledAt: data.cancelledAt || null,
      refundDue: data.refundDue === true,
      refundedAt: data.refundedAt || null,
      anonymized: data.anonymized === true
    };
  }

  async function getSettings() {
    const snapshot = await db.collection("settings").get();
    const settings = { whatsapp: "", pixKey: "", rules: {} };
    snapshot.forEach((doc) => {
      const data = doc.data();
      const value = data.value !== undefined ? data.value : data;
      if (doc.id === "deliveryRules") settings.rules = typeof value === "string" ? JSON.parse(value) : value;
      else settings[doc.id] = String(value == null ? "" : value);
    });
    return settings;
  }

  async function getProducts(includeInactive) {
    const query = includeInactive
      ? db.collection("products")
      : db.collection("products").where("active", "==", true);
    const snapshot = await query.get();
    return snapshot.docs
      .map(normalizeProduct)
      .filter((product) => includeInactive || product.active)
      .sort((a, b) => a.id - b.id);
  }

  async function createOrder(body) {
    const settings = await getSettings();
    const rules = window.PaletaRules.normalizeRules(settings.rules);
    const entries = new Map();
    for (const line of body.items || []) {
      const id = Number(line.productId);
      const qty = Number(line.qty);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 99) {
        throw Object.assign(new Error("Produto ou quantidade inválida."), { status: 400 });
      }
      entries.set(id, (entries.get(id) || 0) + qty);
    }
    if (!entries.size) throw Object.assign(new Error("Seu carrinho está vazio."), { status: 400 });

    const refs = [...entries.keys()].map((id) => db.collection("products").doc(String(id)));
    const snapshots = await Promise.all(refs.map((ref) => ref.get()));
    let subtotalCents = 0;
    const items = [];
    for (const [index, snapshot] of snapshots.entries()) {
      if (!snapshot.exists) throw Object.assign(new Error("Algum produto não está mais disponível."), { status: 409 });
      const product = normalizeProduct(snapshot);
      const qty = entries.get(product.id);
      if (!product.active) throw Object.assign(new Error(`${product.name} está indisponível.`), { status: 409 });
      if (product.price <= 0) throw Object.assign(new Error(`Atualize o preço de ${product.name}.`), { status: 409 });
      subtotalCents += Math.round(product.price * 100) * qty;
      items.push({ productId: product.id, name: product.name, price: product.price, qty });
      if (product.trackStock && product.stockQty < qty) {
        throw Object.assign(new Error(`${product.name}: estoque insuficiente.`), { status: 409 });
      }
    }

    const totals = window.PaletaRules.calcTotals(subtotalCents, rules, body.neighborhood || "");
    if (!totals.ok) throw Object.assign(new Error(totals.error), { status: 409 });
    const payment = window.PaletaRules.resolvePayment(body, totals.totalCents);
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((v) => v.toString(16).padStart(2, "0")).join("");
    const tokenHash = await sha256(token);
    const lookupHash = await sha256(`${id}|${String(body.phone || "").replace(/\D/g, "")}`);
    const now = new Date();
    const order = {
      id,
      name: body.name,
      phone: body.phone,
      address: body.address,
      neighborhood: totals.zone ? totals.zone.name : body.neighborhood || "",
      notes: body.notes || "",
      payment: payment.payment,
      paymentSummary: payment.summary,
      paymentClaimed: payment.claimed,
      isPaid: false,
      subtotal: totals.subtotalCents / 100,
      deliveryFee: totals.feeCents / 100,
      total: totals.totalCents / 100,
      status: "Pedido enviado",
      consentAt: now,
      createdAt: now,
      items
    };

    await db.runTransaction(async (transaction) => {
      transaction.set(db.collection("orders").doc(String(id)), order);
      transaction.set(db.collection("orderAccessTokens").doc(tokenHash), { orderId: id, order, createdAt: now });
      transaction.set(db.collection("orderLookupKeys").doc(lookupHash), { orderId: id, order, tokenHash, createdAt: now });
      for (const [index, snapshot] of snapshots.entries()) {
        const product = normalizeProduct(snapshot);
        if (product.trackStock) {
          transaction.update(refs[index], { stockQty: firebase.firestore.FieldValue.increment(-entries.get(product.id)) });
        }
      }
    });
    return { order: mapOrder(order), token };
  }

  async function getOrderByToken(id, token) {
    const tokenHash = await sha256(token);
    const snapshot = await db.collection("orderAccessTokens").doc(tokenHash).get();
    if (!snapshot.exists || Number(snapshot.data().orderId) !== Number(id)) throw Object.assign(new Error("Pedido não encontrado."), { status: 404 });
    return mapOrder(snapshot.data().order);
  }

  async function lookupOrder(id, phone) {
    const key = await sha256(`${Number(id)}|${String(phone || "").replace(/\D/g, "")}`);
    const snapshot = await db.collection("orderLookupKeys").doc(key).get();
    if (!snapshot.exists) throw Object.assign(new Error("Não encontramos um pedido com esse número e WhatsApp."), { status: 404 });
    const data = snapshot.data();
    return { order: mapOrder(data.order), token: data.tokenHash };
  }

  async function getAdminOrders() {
    requireAdmin();
    const snapshot = await db.collection("orders").orderBy("createdAt", "desc").get();
    return snapshot.docs.map((doc) => mapOrder(doc.data()));
  }

  async function updateOrder(id, patch) {
    requireAdmin();
    const ref = db.collection("orders").doc(String(id));
    const snapshot = await ref.get();
    if (!snapshot.exists) throw Object.assign(new Error("Pedido não encontrado."), { status: 404 });
    await ref.update(patch);
    return mapOrder((await ref.get()).data());
  }

  async function saveProduct(id, body) {
    requireAdmin();
    const product = {
      id: id || Date.now(),
      name: String(body.name || "").trim(),
      price: Number(body.price),
      unit: String(body.unit || "unidade"),
      emoji: String(body.emoji || "🛍️"),
      category: String(body.category || "Mercearia"),
      brand: String(body.brand || ""),
      sku: String(body.sku || ""),
      imageUrl: String(body.imageUrl || ""),
      active: body.active !== false && Number(body.price) > 0,
      trackStock: body.trackStock === true,
      stockQty: Number(body.stockQty || 0),
      stockMin: Number(body.stockMin || 0)
    };
    if (!product.name || !Number.isFinite(product.price) || product.price < 0) {
      throw Object.assign(new Error("Dados do produto inválidos."), { status: 400 });
    }
    await db.collection("products").doc(String(product.id)).set(product, { merge: true });
    return normalizeProduct(await db.collection("products").doc(String(product.id)).get());
  }

  async function getStock() {
    requireAdmin();
    const snapshot = await db.collection("products").get();
    const movements = await db.collection("stockMovements").orderBy("createdAt", "desc").limit(500).get();
    return {
      products: snapshot.docs.map(normalizeProduct),
      movements: movements.docs.map((doc) => {
        const data = doc.data();
        return {
          id: doc.id,
          productId: data.productId,
          productName: data.productName || "",
          kind: data.kind,
          delta: Number(data.delta || 0),
          balance: Number(data.balance || 0),
          note: data.note || "",
          username: data.username || "",
          orderId: data.orderId || null,
          date: data.createdAt && data.createdAt.toDate ? data.createdAt.toDate().toLocaleString("pt-BR") : ""
        };
      })
    };
  }

  async function getUsers() {
    requireAdmin();
    const snapshot = await db.collection("users").get();
    return snapshot.docs.map((doc) => ({ id: doc.id, username: doc.data().username, role: doc.data().role, createdAt: doc.data().createdAt }));
  }

  async function getAudit() {
    requireAdmin();
    const snapshot = await db.collection("audit").orderBy("createdAt", "desc").limit(300).get();
    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  async function moveStock(id, body) {
    requireAdmin();
    const ref = db.collection("products").doc(String(id));
    const snapshot = await ref.get();
    if (!snapshot.exists) throw Object.assign(new Error("Produto não encontrado."), { status: 404 });
    const product = normalizeProduct(snapshot);
    const delta = Number(body.delta);
    const kind = String(body.kind || "");
    if (!Number.isInteger(delta) || delta === 0 || !["entrada", "saida", "ajuste"].includes(kind)) {
      throw Object.assign(new Error("Movimentação inválida."), { status: 400 });
    }
    const nextQty = kind === "ajuste" ? delta : product.stockQty + delta;
    if (nextQty < 0) throw Object.assign(new Error("O estoque não pode ficar negativo."), { status: 409 });
    const movementId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const movement = {
      productId: Number(id),
      productName: product.name,
      kind,
      delta: kind === "ajuste" ? nextQty - product.stockQty : delta,
      balance: nextQty,
      note: String(body.note || ""),
      username: auth.currentUser.email,
      createdAt: new Date()
    };
    await db.runTransaction(async (transaction) => {
      transaction.update(ref, { trackStock: true, stockQty: nextQty });
      transaction.set(db.collection("stockMovements").doc(movementId), movement);
    });
    return normalizeProduct(await ref.get());
  }

  async function saveStockSettings(id, body) {
    requireAdmin();
    const ref = db.collection("products").doc(String(id));
    const snapshot = await ref.get();
    if (!snapshot.exists) throw Object.assign(new Error("Produto não encontrado."), { status: 404 });
    await ref.update({
      trackStock: body.trackStock === true,
      stockMin: Math.max(0, Number(body.stockMin || 0))
    });
    return normalizeProduct(await ref.get());
  }

  async function apiRequest(path, options) {
    if (path === "/products") return getProducts(false);
    if (path === "/settings") return getSettings();
    if (path === "/login") {
      const username = String(options.body.user || "").trim().toLowerCase();
      const password = String(options.body.password || "");
      if (username !== "admin" && username !== "kelson") throw Object.assign(new Error("Usuário ou senha inválidos."), { status: 401 });
      await auth.signInWithEmailAndPassword(ADMIN_EMAIL, password);
      return { role: "owner" };
    }
    if (path === "/logout") {
      await auth.signOut();
      return { ok: true };
    }
    if (path === "/me") return { role: auth.currentUser ? "owner" : null };
    if (path === "/orders" && options.method === "POST") return createOrder(options.body);
    if (path === "/orders/lookup") return lookupOrder(options.body.id, options.body.phone);
    if (path.startsWith("/orders/") && options.method === "GET") {
      const id = path.split("/")[2];
      return getOrderByToken(id, options.headers["X-Order-Token"]);
    }
    if (path === "/admin/orders") return getAdminOrders();
    if (/^\/admin\/orders\/\d+\/status$/.test(path)) {
      const id = path.split("/")[3];
      return updateOrder(id, { status: options.body.status, cancelReason: options.body.reason || "" });
    }
    if (/^\/admin\/orders\/\d+\/payment$/.test(path)) {
      const id = path.split("/")[3];
      return updateOrder(id, { isPaid: options.body.paid === true, paidAt: options.body.paid ? new Date() : null });
    }
    if (/^\/admin\/orders\/\d+$/.test(path) && options.method === "DELETE") {
      requireAdmin();
      await db.collection("orders").doc(String(path.split("/")[3])).delete();
      return { ok: true };
    }
    if (path === "/admin/products" && options.method === "POST") return saveProduct(null, options.body);
    if (/^\/admin\/products\/\d+$/.test(path) && options.method === "PUT") {
      return saveProduct(Number(path.split("/")[3]), options.body);
    }
    if (/^\/admin\/products\/\d+$/.test(path) && options.method === "DELETE") {
      requireAdmin();
      await db.collection("products").doc(path.split("/")[3]).delete();
      return { ok: true };
    }
    if (path === "/admin/products/import") {
      requireAdmin();
      let inserted = 0;
      for (const item of options.body.products || []) {
        const existing = item.sku
          ? await db.collection("products").where("sku", "==", item.sku).limit(1).get()
          : null;
        if (existing && !existing.empty) {
          await saveProduct(Number(existing.docs[0].id), item);
        } else {
          await saveProduct(null, item);
          inserted += 1;
        }
      }
      return { ok: true, inserted, updated: (options.body.products || []).length - inserted };
    }
    if (path === "/admin/delivery-rules" && options.method === "PUT") {
      requireAdmin();
      await db.collection("settings").doc("deliveryRules").set({ value: options.body });
      return options.body;
    }
    if (path === "/admin/settings" && options.method === "PUT") {
      requireAdmin();
      const batch = db.batch();
      for (const [key, value] of Object.entries(options.body)) {
        batch.set(db.collection("settings").doc(key), { value });
      }
      await batch.commit();
      return options.body;
    }
    if (path === "/me/password" && options.method === "PUT") {
      requireAdmin();
      const user = auth.currentUser;
      const credential = firebase.auth.EmailAuthProvider.credential(user.email, options.body.current);
      await user.reauthenticateWithCredential(credential);
      await user.updatePassword(options.body.password);
      return { ok: true };
    }
    if (path === "/admin/users") return getUsers();
    if (path === "/admin/audit") return getAudit();
    if (path === "/admin/stock") return getStock();
    if (/^\/admin\/stock\/\d+\/move$/.test(path) && options.method === "POST") {
      return moveStock(Number(path.split("/")[3]), options.body);
    }
    if (/^\/admin\/stock\/\d+\/settings$/.test(path) && options.method === "PUT") {
      return saveStockSettings(Number(path.split("/")[3]), options.body);
    }
    if (path === "/admin/privacy" && options.method !== "PUT") {
      requireAdmin();
      const snapshot = await db.collection("settings").doc("retentionMonths").get();
      return { retentionMonths: snapshot.exists ? Number(snapshot.data().value || 0) : 0 };
    }
    if (path === "/admin/privacy" && options.method === "PUT") {
      requireAdmin();
      await db.collection("settings").doc("retentionMonths").set({ value: options.body.retentionMonths });
      return { retentionMonths: options.body.retentionMonths };
    }
    if (path.startsWith("/admin/")) {
      requireAdmin();
      throw Object.assign(new Error("Esta ação administrativa não está disponível nesta versão."), { status: 503 });
    }
    throw Object.assign(new Error("Rota não encontrada."), { status: 404 });
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    if (!url.startsWith("/api")) return nativeFetch(input, init);
    const path = url.slice(4).split("?")[0];
    let body;
    try {
      if (init && init.body) body = JSON.parse(init.body);
      const data = await apiRequest(path, { ...(init || {}), body, headers: (init && init.headers) || {} });
      return jsonResponse(data);
    } catch (error) {
      return jsonResponse({ error: error.message || "Erro interno." }, error.status || 500);
    }
  };
})();
