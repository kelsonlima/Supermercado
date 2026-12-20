// API simulada em memória: replica as regras do server.js para testar a interface sem PostgreSQL.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const PUB = process.env.PUB;
const R = require(path.join(PUB, "rules.js"));

const db = {
  products: [
    { id: 1, name: "Arroz branco 1kg", price: 6.49, unit: "pacote 1kg", emoji: "🍚", category: "Mercearia", brand: "", sku: "A1", imageUrl: "", active: true, soldOut: false },
    { id: 2, name: "Feijão carioca 1kg", price: 7.99, unit: "pacote 1kg", emoji: "🫘", category: "Mercearia", brand: "", sku: "A2", imageUrl: "", active: true, soldOut: false },
    { id: 3, name: "Carne bovina para bife", price: 36.9, unit: "kg", emoji: "🥩", category: "Açougue", brand: "", sku: "A3", imageUrl: "", active: true, soldOut: false },
    { id: 4, name: "Refrigerante 2L", price: 8.49, unit: "garrafa 2L", emoji: "🥤", category: "Bebidas", brand: "", sku: "A4", imageUrl: "", active: true, soldOut: false }
  ],
  stock: { 4: { track: true, qty: 10 } },
  rules: R.normalizeRules(null),
  orders: [], tokens: [], nextId: 1,
  users: [{ id: 1, username: "admin", role: "owner", createdAt: new Date().toISOString() }, { id: 2, username: "maria", role: "company", createdAt: new Date().toISOString() }],
  whatsapp: "5583993685861", pixKey: "83993685861", sessionRole: null
};
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const pub = (o) => ({ ...o, tokenHash: undefined });
function send(res, code, body) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); }
function err(res, code, error) { send(res, code, { error }); }
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (!url.pathname.startsWith("/api/")) {
    let f = path.join(PUB, url.pathname === "/" ? "index.html" : url.pathname);
    if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.writeHead(404); return res.end("nf"); }
    res.writeHead(200, { "Content-Type": mime[path.extname(f)] || "application/octet-stream" });
    return res.end(fs.readFileSync(f));
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch {}
    const p = url.pathname.replace(/^\/api/, "");
    const m = req.method;
    const admin = () => (db.sessionRole ? true : (err(res, 401, "Sessão expirada. Entre novamente."), false));
    let mt;
    if (m === "GET" && p === "/products") return send(res, 200, db.products.map((x) => ({ ...x, soldOut: db.stock[x.id] ? db.stock[x.id].qty <= 0 : false })));
    if (m === "GET" && p === "/settings") return send(res, 200, { whatsapp: db.whatsapp, pixKey: db.pixKey, rules: db.rules });
    if (m === "GET" && p === "/me") return send(res, 200, { role: db.sessionRole });
    if (m === "POST" && p === "/login") { db.sessionRole = body.user === "maria" ? "company" : "owner"; return send(res, 200, { role: db.sessionRole }); }
    if (m === "POST" && p === "/logout") { db.sessionRole = null; return send(res, 200, { ok: true }); }

    if (m === "POST" && p === "/orders") {
      if (body.consent !== true) return err(res, 400, "Para enviar o pedido, aceite a Política de Privacidade.");
      if (!db.rules.acceptOutsideHours && !R.isOpenAt(db.rules.hours, R.minutesNow(new Date(), R.TZ))) return err(res, 409, `Estamos fechados agora. Atendemos ${R.describeHours(db.rules.hours)}.`);
      let sub = 0; const items = [];
      for (const l of body.items) {
        const pr = db.products.find((x) => x.id === l.productId);
        if (!pr) return err(res, 409, "Algum produto do carrinho não está mais disponível.");
        const st = db.stock[pr.id];
        if (st && st.track && st.qty < l.qty) return err(res, 409, `${pr.name}: só restam ${st.qty} em estoque. Ajuste a quantidade.`);
        sub += Math.round(pr.price * 100) * l.qty; items.push({ productId: pr.id, name: pr.name, qty: l.qty, price: pr.price });
      }
      const t = R.calcTotals(sub, db.rules, body.neighborhood);
      if (!t.ok) return err(res, 409, t.error);
      let pay; try { pay = R.resolvePayment(body, t.totalCents); } catch (e) { return err(res, 400, e.message); }
      for (const it of items) { const st = db.stock[it.productId]; if (st && st.track) st.qty -= it.qty; }
      const token = crypto.randomBytes(12).toString("hex");
      const o = { id: db.nextId++, date: new Date().toLocaleString("pt-BR"), isoDate: new Date().toLocaleDateString("sv-SE"), name: body.name, phone: body.phone, address: body.address, payment: pay.payment, paymentSummary: pay.summary, isPaid: false, paymentClaimed: pay.claimed, notes: body.notes, items, subtotal: t.subtotalCents / 100, deliveryFee: t.feeCents / 100, neighborhood: t.zone ? t.zone.name : "", total: t.totalCents / 100, status: "Pedido enviado", cancelReason: "", tokenHash: sha(token) };
      db.orders.unshift(o); db.tokens.push({ id: o.id, hash: sha(token) });
      return send(res, 201, { order: pub(o), token });
    }
    if (m === "POST" && p === "/orders/lookup") {
      const o = db.orders.find((x) => x.id === Number(String(body.id).replace(/\D/g, "")));
      if (!o || R.phoneKey(o.phone) !== R.phoneKey(body.phone)) return err(res, 404, "Não encontramos um pedido com esse número e WhatsApp.");
      const token = crypto.randomBytes(12).toString("hex"); db.tokens.push({ id: o.id, hash: sha(token) });
      return send(res, 200, { order: pub(o), token });
    }
    if (m === "GET" && (mt = /^\/orders\/(\d+)$/.exec(p))) {
      const id = Number(mt[1]); const tok = req.headers["x-order-token"];
      if (!tok || !db.tokens.some((t) => t.id === id && t.hash === sha(tok))) return err(res, 404, "Pedido não encontrado.");
      return send(res, 200, pub(db.orders.find((o) => o.id === id)));
    }

    if (!admin()) return;
    if (m === "GET" && p === "/admin/orders") return send(res, 200, db.orders.map(pub));
    if (m === "GET" && p === "/admin/alerts") return send(res, 200, {
      lowStock: [{ id: 4, name: "Refrigerante 2L", qty: 1, min: 5 }],
      newOrders: db.orders.filter((o) => o.status === "Pedido enviado").length,
      paymentsToCheck: db.orders.filter((o) => o.paymentClaimed && !o.isPaid && o.status !== R.CANCELLED).length,
      pendingRefunds: db.orders.filter((o) => o.refundDue && !o.refundedAt).length });
    if (m === "GET" && p === "/admin/reports/summary") {
      const valid = db.orders.filter((o) => o.status !== R.CANCELLED); const total = valid.reduce((a, o) => a + o.total, 0);
      const paid = valid.filter((o) => o.isPaid).reduce((a, o) => a + o.total, 0);
      const bm = { Pix: { count: 0, total: 0 }, "Cartão": { count: 0, total: 0 }, "Dinheiro físico": { count: 0, total: 0 } };
      for (const o of valid) { const k = bm[o.payment] ? o.payment : "Dinheiro físico"; bm[k].count++; bm[k].total += o.total; }
      // simula histórico antigo que NÃO está na lista dos pedidos recentes
      return send(res, 200, { count: valid.length + 500, total: total + 99999.5, paidTotal: paid, pendingDeliveryTotal: total - paid, avgTicket: 10, deliveryFees: 0,
        cancelledCount: db.orders.length - valid.length, cancelledTotal: 0, byMethod: bm, topProducts: [{ name: "Produto do histórico antigo", qty: 321, revenue: 1234.5 }] });
    }
    if (m === "PATCH" && (mt = /^\/admin\/orders\/(\d+)\/refund$/.exec(p))) {
      const o = db.orders.find((x) => x.id === Number(mt[1])); if (!o) return err(res, 404, "Pedido não encontrado.");
      if (!o.refundDue) return err(res, 409, "Este pedido não tem devolução pendente.");
      o.refundedAt = body.refunded ? new Date().toISOString() : null; return send(res, 200, pub(o));
    }
    if (m === "POST" && (mt = /^\/admin\/orders\/(\d+)\/anonymize$/.exec(p))) {
      const o = db.orders.find((x) => x.id === Number(mt[1])); if (!o) return err(res, 404, "Pedido não encontrado.");
      if (o.status !== "Entregue" && o.status !== R.CANCELLED) return err(res, 409, "Só dá para remover os dados de pedidos entregues ou cancelados.");
      Object.assign(o, { name: "Cliente removido", phone: "", address: "", notes: "", anonymized: true }); return send(res, 200, pub(o));
    }
    if (m === "GET" && p === "/admin/privacy") return send(res, 200, { retentionMonths: db.retention || 0 });
    if (m === "PUT" && p === "/admin/privacy") { db.retention = Number(body.retentionMonths); return send(res, 200, { retentionMonths: db.retention }); }
    if (m === "GET" && p === "/admin/audit") return send(res, 200, [{ id: 1, date: "19/12/2026 10:00:00", username: "admin", action: "pedido.cancelar", target: "#1", detail: "teste" }]);
    if (m === "PATCH" && (mt = /^\/admin\/orders\/(\d+)\/status$/.exec(p))) {
      const o = db.orders.find((x) => x.id === Number(mt[1])); if (!o) return err(res, 404, "Pedido não encontrado.");
      if (!R.ALL_STATUSES.includes(body.status)) return err(res, 400, "Status inválido.");
      if (o.status === R.CANCELLED) return err(res, 409, "Pedido cancelado não pode ser reaberto. Peça ao cliente para fazer um novo pedido.");
      if (body.status === R.CANCELLED) {
        if (o.status === "Entregue") return err(res, 409, "Pedido já entregue não pode ser cancelado.");
        for (const it of o.items) { const st = db.stock[it.productId]; if (st && st.track) st.qty += it.qty; }
        o.cancelReason = body.reason || "";
        o.refundDue = o.isPaid === true || o.paymentClaimed === true;
      }
      o.status = body.status; return send(res, 200, pub(o));
    }
    if (m === "PATCH" && (mt = /^\/admin\/orders\/(\d+)\/payment$/.exec(p))) {
      const o = db.orders.find((x) => x.id === Number(mt[1])); if (!o) return err(res, 404, "Pedido não encontrado.");
      if (o.status === R.CANCELLED) return err(res, 409, "Pedido cancelado não pode ter o pagamento alterado.");
      o.isPaid = body.paid === true; return send(res, 200, pub(o));
    }
    if (m === "DELETE" && (mt = /^\/admin\/orders\/(\d+)$/.exec(p))) {
      const o = db.orders.find((x) => x.id === Number(mt[1])); if (!o) return err(res, 404, "Pedido não encontrado.");
      if (o.status !== R.CANCELLED) return err(res, 409, "Só dá para excluir pedidos cancelados. Cancele primeiro (o estoque volta sozinho).");
      if (o.refundDue && !o.refundedAt) return err(res, 409, "Este pedido tem devolução pendente. Marque como devolvido antes de excluir.");
      db.orders = db.orders.filter((x) => x !== o); return send(res, 200, { ok: true });
    }
    if (m === "PUT" && p === "/admin/delivery-rules") {
      try { db.rules = R.normalizeRules(body, { strict: true }); } catch (e) { return err(res, 400, e.message); }
      return send(res, 200, db.rules);
    }
    if (m === "PUT" && p === "/me/password") return body.current === "senhaAtual1" ? send(res, 200, { ok: true }) : err(res, 403, "A senha atual está incorreta.");
    if (m === "GET" && p === "/admin/stock") return send(res, 200, { products: db.products.map((x) => ({ ...x, trackStock: !!db.stock[x.id], stockQty: db.stock[x.id] ? db.stock[x.id].qty : 0, stockMin: 0 })), movements: [] });
    if (db.sessionRole !== "owner" && p.startsWith("/admin/users")) return err(res, 403, "Sem permissão para esta ação.");
    if (m === "GET" && p === "/admin/users") return send(res, 200, db.users.map((u) => ({ ...u, isMe: u.id === 1 })));
    if (m === "POST" && p === "/admin/users") {
      if (db.users.some((u) => u.username === body.username)) return err(res, 409, "Esse usuário já existe.");
      const u = { id: db.users.length + 1, username: body.username, role: body.role, createdAt: new Date().toISOString(), isMe: false }; db.users.push(u); return send(res, 201, u);
    }
    if (m === "PATCH" && (mt = /^\/admin\/users\/(\d+)$/.exec(p))) return send(res, 200, { ok: true });
    if (m === "DELETE" && (mt = /^\/admin\/users\/(\d+)$/.exec(p))) { db.users = db.users.filter((u) => u.id !== Number(mt[1])); return send(res, 200, { ok: true }); }
    if (m === "PUT" && p === "/admin/settings") return send(res, 200, { whatsapp: body.whatsapp, pixKey: body.pixKey });
    return err(res, 404, "Rota não encontrada.");
  });
}).listen(Number(process.env.PORT || 4010), () => console.log("mock up"));
