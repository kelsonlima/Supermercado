"use strict";
// Testes de integração: servidor + SQL de verdade contra um PostgreSQL.
// Só rodam se TEST_DATABASE_URL estiver definida (o CI do GitHub já cria esse banco).
// ATENÇÃO: o teste grava dados no banco informado. Use um banco de teste, nunca o da loja.
//   TEST_DATABASE_URL=postgres://user:senha@localhost:5432/paleta_test npm test

const test = require("node:test");
const assert = require("node:assert/strict");

const DB = process.env.TEST_DATABASE_URL;
const skip = DB ? false : "defina TEST_DATABASE_URL para rodar os testes com PostgreSQL";

test("integração com PostgreSQL", { skip }, async (t) => {
  process.env.DATABASE_URL = DB;
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ADMIN_USER = "dono";
  process.env.ADMIN_PASSWORD = "SenhaDeTeste#2026";
  process.env.NODE_ENV = "test";

  const { pool, init } = require("../db");
  const { app } = require("../server");
  await init();
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  let cookie = "";
  async function call(method, path, { body, token, auth = true, raw = false } = {}) {
    const headers = { "content-type": "application/json" };
    if (auth && cookie) headers.cookie = cookie;
    if (token) headers["x-order-token"] = token;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set && /paleta_session=/.test(set)) cookie = set.split(";")[0];
    // raw: devolve os bytes (res.text() esconderia o BOM do CSV)
    const data = raw ? Buffer.from(await res.arrayBuffer()) : await res.json().catch(() => null);
    return { status: res.status, data, res };
  }

  await t.test("login: senha errada é recusada, certa libera o painel", async () => {
    const bad = await call("POST", "/api/login", { body: { user: "dono", password: "errada123" }, auth: false });
    assert.equal(bad.status, 401);
    const ok = await call("POST", "/api/login", { body: { user: "dono", password: process.env.ADMIN_PASSWORD }, auth: false });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.role, "owner");
    assert.equal((await call("GET", "/api/me")).data.role, "owner");
    assert.equal((await call("GET", "/api/admin/orders", { auth: false })).status, 401);
  });

  let prodId;
  let inactiveId;
  await t.test("catálogo: cliente só vê produto ativo, equipe vê todos", async () => {
    const sku = "T-" + Date.now();
    const a = await call("POST", "/api/admin/products", { body: { name: "Produto Teste Ativo", price: 10, sku, category: "Frios e laticínios" } });
    assert.equal(a.status, 201);
    prodId = a.data.id;
    assert.equal(a.data.category, "Frios e laticínios");
    const b = await call("POST", "/api/admin/products", { body: { name: "Produto Teste Inativo", price: 0 } });
    inactiveId = b.data.id;
    assert.equal(b.data.active, false);

    const pub = await call("GET", "/api/products", { auth: false });
    assert.ok(pub.data.some((p) => p.id === prodId));
    assert.ok(!pub.data.some((p) => p.id === inactiveId), "produto inativo não pode aparecer ao cliente");
    const staff = await call("GET", "/api/products");
    assert.ok(staff.data.some((p) => p.id === inactiveId));
  });

  await t.test("importação por planilha atualiza por SKU", async () => {
    const sku = "IMP-" + Date.now();
    const first = await call("POST", "/api/admin/products/import", { body: { products: [{ name: "Importado", price: 3, sku }] } });
    assert.equal(first.data.inserted, 1);
    const second = await call("POST", "/api/admin/products/import", { body: { products: [{ name: "Importado v2", price: 4, sku }] } });
    assert.equal(second.data.updated, 1);
  });

  let orderId;
  let orderToken;
  const customer = { name: "Maria Teste", phone: "(83) 99999-1234", address: "Rua das Flores 100", consent: true };

  await t.test("pedido: baixa estoque, calcula total no servidor e exige consentimento", async () => {
    const mv = await call("POST", `/api/admin/stock/${prodId}/move`, { body: { kind: "entrada", qty: 10, note: "teste" } });
    assert.equal(mv.status, 200);
    assert.equal(mv.data.stockQty, 10);

    const noConsent = await call("POST", "/api/orders", { auth: false, body: { ...customer, consent: false, items: [{ productId: prodId, qty: 1 }], payment: "Dinheiro físico" } });
    assert.equal(noConsent.status, 400);

    const r = await call("POST", "/api/orders", { auth: false, body: { ...customer, items: [{ productId: prodId, qty: 4 }], payment: "Pix", pixPaid: true, total: 0.01 } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.order.total, 40); // preço vem do banco, não do navegador
    assert.equal(r.data.order.isPaid, false); // cliente só declara; equipe confirma
    assert.equal(r.data.order.paymentClaimed, true);
    orderId = r.data.order.id;
    orderToken = r.data.token;

    const stock = await call("GET", "/api/admin/stock");
    assert.equal(stock.data.products.find((p) => p.id === prodId).stockQty, 6);

    const tooMany = await call("POST", "/api/orders", { auth: false, body: { ...customer, items: [{ productId: prodId, qty: 7 }], payment: "Pix" } });
    assert.equal(tooMany.status, 409);
    const inactive = await call("POST", "/api/orders", { auth: false, body: { ...customer, items: [{ productId: inactiveId, qty: 1 }], payment: "Pix" } });
    assert.ok([409, 400].includes(inactive.status));
  });

  await t.test("acompanhamento: token do aparelho e consulta por número + WhatsApp", async () => {
    assert.equal((await call("GET", `/api/orders/${orderId}`, { auth: false })).status, 404);
    assert.equal((await call("GET", `/api/orders/${orderId}`, { auth: false, token: orderToken })).status, 200);
    const wrong = await call("POST", "/api/orders/lookup", { auth: false, body: { id: orderId, phone: "83 98888-0000" } });
    assert.equal(wrong.status, 404);
    const ok = await call("POST", "/api/orders/lookup", { auth: false, body: { id: orderId, phone: "+55 83 99999-1234" } });
    assert.equal(ok.status, 200);
    assert.equal((await call("GET", `/api/orders/${orderId}`, { auth: false, token: ok.data.token })).status, 200);
  });

  await t.test("relatórios, alertas e comparação de totais vêm do banco", async () => {
    const sum = await call("GET", "/api/admin/reports/summary");
    assert.equal(sum.status, 200);
    assert.ok(sum.data.count >= 1);
    assert.ok(sum.data.topProducts.some((p) => p.name === "Produto Teste Ativo"));
    const alerts = await call("GET", "/api/admin/alerts");
    assert.ok(alerts.data.paymentsToCheck >= 1);
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Fortaleza" });
    const day = await call("GET", `/api/admin/orders?date=${today}`);
    assert.ok(day.data.some((o) => o.id === orderId));
    assert.equal((await call("GET", "/api/admin/orders?date=ontem")).status, 400);
  });

  await t.test("confirmar pagamento e exportar CSV (com proteção contra fórmulas)", async () => {
    const paid = await call("PATCH", `/api/admin/orders/${orderId}/payment`, { body: { paid: true } });
    assert.equal(paid.data.isPaid, true);
    const csv = await call("GET", "/api/admin/export/orders.csv", { raw: true });
    assert.equal(csv.status, 200);
    assert.deepEqual([...csv.data.subarray(0, 3)], [0xef, 0xbb, 0xbf], "CSV precisa do BOM para o Excel abrir os acentos");
    const csvText = csv.data.toString("utf8");
    assert.ok(csvText.startsWith("\uFEFFPedido;"));
    assert.ok(csvText.includes("Maria Teste"));
    const p = await call("POST", "/api/admin/products", { body: { name: "=HYPERLINK(\"http://x\")", price: 1 } });
    const prodCsv = await call("GET", "/api/admin/export/products.csv", { raw: true });
    assert.ok(prodCsv.data.toString("utf8").includes("'=HYPERLINK"), "texto iniciando com = deve ser neutralizado");
    await call("DELETE", `/api/admin/products/${p.data.id}`);
  });

  await t.test("cancelamento: estoque volta, devolução fica pendente e bloqueia exclusão", async () => {
    const c = await call("PATCH", `/api/admin/orders/${orderId}/status`, { body: { status: "Cancelado", reason: "cliente desistiu" } });
    assert.equal(c.status, 200);
    assert.equal(c.data.status, "Cancelado");
    assert.equal(c.data.refundDue, true);
    const stock = await call("GET", "/api/admin/stock");
    assert.equal(stock.data.products.find((p) => p.id === prodId).stockQty, 10);
    assert.equal((await call("PATCH", `/api/admin/orders/${orderId}/status`, { body: { status: "Cancelado" } })).status, 409);
    assert.equal((await call("PATCH", `/api/admin/orders/${orderId}/status`, { body: { status: "Entregue" } })).status, 409);

    assert.equal((await call("DELETE", `/api/admin/orders/${orderId}`)).status, 409);
    const refunded = await call("PATCH", `/api/admin/orders/${orderId}/refund`, { body: { refunded: true } });
    assert.ok(refunded.data.refundedAt);
    const sum = await call("GET", "/api/admin/reports/summary");
    assert.ok(sum.data.cancelledCount >= 1);
  });

  await t.test("LGPD: anonimizar apaga dados pessoais e corta o acesso por WhatsApp", async () => {
    const a = await call("POST", `/api/admin/orders/${orderId}/anonymize`);
    assert.equal(a.status, 200);
    assert.equal(a.data.name, "Cliente removido");
    assert.equal(a.data.phone, "");
    assert.equal(a.data.anonymized, true);
    assert.equal((await call("POST", `/api/admin/orders/${orderId}/anonymize`)).status, 409);
    assert.equal((await call("POST", "/api/orders/lookup", { auth: false, body: { id: orderId, phone: "83999991234" } })).status, 404);
    assert.equal((await call("GET", `/api/orders/${orderId}`, { auth: false, token: orderToken })).status, 200); // token do aparelho segue valendo, mas sem dados pessoais
    const del = await call("DELETE", `/api/admin/orders/${orderId}`);
    assert.equal(del.status, 200);
    assert.equal((await call("PUT", "/api/admin/privacy", { body: { retentionMonths: 3 } })).status, 400);
    assert.equal((await call("PUT", "/api/admin/privacy", { body: { retentionMonths: 12 } })).status, 200);
    await call("PUT", "/api/admin/privacy", { body: { retentionMonths: 0 } });
  });

  await t.test("LGPD: rotina de prazo remove só pedidos antigos já encerrados", async () => {
    const { runRetention } = require("../server");
    const mk = async (status, months) =>
      (await pool.query(
        `INSERT INTO orders (token_hash, name, phone, address, payment, payment_summary, total, status, created_at)
         VALUES ('h', 'Cliente Antigo', '83999990000', 'Rua X', 'Pix', 'Pix', 10, $1, now() - make_interval(months => $2::int)) RETURNING id`,
        [status, months]
      )).rows[0].id;
    const oldDone = await mk("Entregue", 14);
    const oldOpen = await mk("Preparando produtos", 14); // ainda em andamento: nunca é apagado
    const recent = await mk("Entregue", 1);
    assert.equal(await runRetention(), 0, "sem prazo definido, nada é apagado");
    await call("PUT", "/api/admin/privacy", { body: { retentionMonths: 12 } });
    assert.equal(await runRetention(), 1);
    const name = async (id) => (await pool.query("SELECT name FROM orders WHERE id = $1", [id])).rows[0].name;
    assert.equal(await name(oldDone), "Cliente removido");
    assert.equal(await name(oldOpen), "Cliente Antigo");
    assert.equal(await name(recent), "Cliente Antigo");
    await call("PUT", "/api/admin/privacy", { body: { retentionMonths: 0 } });
    await pool.query("DELETE FROM orders WHERE id = ANY($1::int[])", [[oldDone, oldOpen, recent]]);
  });

  await t.test("regras de entrega: bairro, taxa e pedido mínimo", async () => {
    const put = await call("PUT", "/api/admin/delivery-rules", {
      body: { zones: [{ name: "Centro", fee: 5 }], minOrder: 20, freeAbove: 100, hours: [{ from: "00:00", to: "23:59" }], acceptOutsideHours: true }
    });
    assert.equal(put.status, 200);
    const base = { ...customer, items: [{ productId: prodId, qty: 3 }], payment: "Dinheiro físico" };
    const ok = await call("POST", "/api/orders", { auth: false, body: { ...base, neighborhood: "Centro" } });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.order.total, 35); // 30 + taxa 5
    assert.equal((await call("POST", "/api/orders", { auth: false, body: { ...base, neighborhood: "Outro lugar" } })).status, 409);
    assert.equal((await call("POST", "/api/orders", { auth: false, body: { ...base, items: [{ productId: prodId, qty: 1 }], neighborhood: "Centro" } })).status, 409); // abaixo do mínimo
    await call("PUT", "/api/admin/delivery-rules", { body: { zones: [], minOrder: 0, freeAbove: 0, hours: [{ from: "08:00", to: "11:30" }], acceptOutsideHours: true } });
  });

  await t.test("usuários e senha: trocar a senha derruba as outras sessões", async () => {
    const newUser = await call("POST", "/api/admin/users", { body: { username: "atendente" + (Date.now() % 100000), password: "SenhaAtend#2026", role: "company" } });
    assert.equal(newUser.status, 201);
    const owner = cookie;
    cookie = "";
    const login = await call("POST", "/api/login", { auth: false, body: { user: newUser.data.username, password: "SenhaAtend#2026" } });
    assert.equal(login.data.role, "company");
    assert.equal((await call("GET", "/api/admin/users")).status, 403); // atendimento não gerencia usuários
    const oldSession = cookie;
    const change = await call("PUT", "/api/me/password", { body: { current: "SenhaAtend#2026", password: "OutraSenha#2026" } });
    assert.equal(change.status, 200);
    const fresh = cookie; // sessão renovada na própria troca
    const probe = "/api/admin/orders?date=2000-01-01";
    assert.equal((await call("GET", probe)).status, 200, "a sessão renovada continua valendo");
    cookie = oldSession;
    assert.equal((await call("GET", probe)).status, 401, "sessão antiga deve cair após trocar a senha");
    cookie = owner;
    await call("DELETE", `/api/admin/users/${newUser.data.id}`);
    assert.notEqual(fresh, oldSession);
  });

  await t.test("histórico de ações registra o que foi feito", async () => {
    const audit = await call("GET", "/api/admin/audit?limit=500");
    assert.equal(audit.status, 200);
    const actions = new Set(audit.data.map((r) => r.action));
    for (const a of ["login", "login.falha", "pedido.cancelar", "pedido.pago", "lgpd.anonimizar", "produto.criar"]) {
      assert.ok(actions.has(a), `faltou registrar: ${a}`);
    }
  });

  await t.test("limpeza dos dados criados pelo teste", async () => {
    await call("DELETE", `/api/admin/products/${prodId}`);
    await call("DELETE", `/api/admin/products/${inactiveId}`);
  });
});
