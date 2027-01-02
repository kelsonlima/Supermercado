"use strict";

require("dotenv").config();

const crypto = require("crypto");
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { pool, init } = require("./db");
const { isFirebaseConfigured } = require("./firebase");
const firestoreStore = require("./firestore-store");
const { makeAudit } = require("./audit");
const extras = require("./routes-extra");
const zlib = require("zlib");
const Rules = require("./public/rules.js");

/* ------------------------------------------------------------------ */
/* Configuração                                                        */
/* ------------------------------------------------------------------ */

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === "production";
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const TZ = Rules.TZ;
const COOKIE_NAME = "paleta_session";
const SESSION_HOURS = 12;
const USE_FIRESTORE_PUBLIC = isFirebaseConfigured();

const CONFIG_ERROR = !process.env.DATABASE_URL
  ? "Falta DATABASE_URL (endereço do banco PostgreSQL)."
  : SESSION_SECRET.length < 32
    ? "SESSION_SECRET precisa ter pelo menos 32 caracteres."
    : "";

const { CANCELLED } = Rules;
const CATEGORIES = [
  "Mercearia", "Hortifruti", "Bebidas", "Limpeza", "Frios e laticínios",
  "Açougue", "Carnes e peixes", "Biscoitos e chocolates", "Padaria e confeitaria",
  "Congelados", "Bebê", "Pet shop", "Bazar e utilidades", "Higiene e beleza", "Saudáveis"
];

// Hash falso usado para o tempo de resposta do login não revelar se o usuário existe
const DUMMY_HASH = bcrypt.hashSync("senha-falsa-para-igualar-tempo", 12);

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function cleanText(value, { min = 0, max = 200, label }) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min) throw new HttpError(400, `Preencha: ${label}.`);
  if (text.length > max) throw new HttpError(400, `${label} está muito longo (máximo ${max} caracteres).`);
  return text;
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new HttpError(400, "Identificador inválido.");
  return id;
}

const audit = makeAudit(pool);

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function mapProduct(row) {
  return {
    id: row.id,
    name: row.name,
    price: Number(row.price),
    unit: row.unit,
    emoji: row.emoji,
    category: row.category,
    brand: row.brand || "",
    sku: row.sku || "",
    imageUrl: row.image_url || "",
    active: row.active !== false,
    // O cliente só fica sabendo se esgotou; a quantidade exata é restrita ao painel
    soldOut: row.track_stock === true && Number(row.stock_qty) <= 0
  };
}

function mapStockProduct(row) {
  return {
    ...mapProduct(row),
    trackStock: row.track_stock === true,
    stockQty: Number(row.stock_qty) || 0,
    stockMin: Number(row.stock_min) || 0
  };
}

function mapMovement(row) {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name || "",
    kind: row.kind,
    delta: row.delta,
    balance: row.balance,
    note: row.note,
    username: row.username,
    orderId: row.order_id,
    date: new Date(row.created_at).toLocaleString("pt-BR", { timeZone: TZ })
  };
}

function mapTrip(row) {
  return {
    id: row.id,
    day: row.trip_date,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    distanceKm: Number(row.distance_km),
    deliveries: row.deliveries,
    source: row.source,
    fuelPrice: Number(row.fuel_price),
    kmPerLiter: Number(row.km_per_liter),
    cost: Number(row.cost),
    notes: row.notes,
    username: row.username
  };
}

function mapOrder(row, items) {
  const created = new Date(row.created_at);
  return {
    id: row.id,
    isoDate: created.toLocaleDateString("sv-SE", { timeZone: TZ }),
    date: created.toLocaleString("pt-BR", { timeZone: TZ }),
    name: row.name,
    phone: row.phone,
    address: row.address,
    payment: row.payment,
    paymentSummary: row.payment_summary,
    isPaid: row.is_paid,
    notes: row.notes,
    items: items.map((i) => ({ productId: i.product_id, name: i.name, qty: i.qty, price: Number(i.price) })),
    subtotal: row.subtotal == null ? Number(row.total) : Number(row.subtotal),
    deliveryFee: Number(row.delivery_fee) || 0,
    neighborhood: row.neighborhood || "",
    total: Number(row.total),
    status: row.status,
    paymentClaimed: row.payment_claimed === true,
    paidAt: row.paid_at || null,
    cancelReason: row.cancel_reason || "",
    cancelledAt: row.cancelled_at || null,
    refundDue: row.refund_due === true,
    refundedAt: row.refunded_at || null,
    anonymized: !!row.anonymized_at
  };
}

async function loadOrders(whereSql, params, limit) {
  const { rows } = await pool.query(
    `SELECT * FROM orders ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ${Number(limit)}`,
    params
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const { rows: itemRows } = await pool.query(
    "SELECT * FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id",
    [ids]
  );
  const byOrder = new Map();
  for (const it of itemRows) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push(it);
  }
  return rows.map((r) => mapOrder(r, byOrder.get(r.id) || []));
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Autenticação                                                        */
/* ------------------------------------------------------------------ */

async function authenticate(req) {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, SESSION_SECRET, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
  // Confere no banco: se o usuário for apagado, o acesso cai na hora
  const { rows } = await pool.query("SELECT id, username, role, password_hash FROM users WHERE id = $1", [payload.uid]);
  const user = rows[0];
  if (!user) return null;
  // Se a senha mudou depois que a sessão foi criada, a sessão antiga deixa de valer
  if (payload.ph !== pwFingerprint(user.password_hash)) return null;
  return { id: user.id, username: user.username, role: user.role };
}

function pwFingerprint(hash) {
  return crypto.createHash("sha256").update(String(hash)).digest("hex").slice(0, 16);
}

function issueSession(res, user) {
  const token = jwt.sign({ uid: user.id, ph: pwFingerprint(user.password_hash) }, SESSION_SECRET, {
    algorithm: "HS256",
    expiresIn: `${SESSION_HOURS}h`
  });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: IS_PROD,
    maxAge: SESSION_HOURS * 60 * 60 * 1000,
    path: "/"
  });
}

function requireAuth(...roles) {
  return wrap(async (req, res, next) => {
    const user = await authenticate(req);
    if (!user) throw new HttpError(401, "Sessão expirada. Entre novamente.");
    if (roles.length && !roles.includes(user.role)) throw new HttpError(403, "Sem permissão para esta ação.");
    req.user = user;
    next();
  });
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // necessário atrás do Render/Railway/Heroku para o limite por IP funcionar

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        // Fotos de produtos vêm de endereços HTTPS informados pelo dono
        "img-src": ["'self'", "data:", "https:"],
        // Em http://localhost esta diretiva quebra o carregamento dos arquivos em alguns navegadores
        "upgrade-insecure-requests": IS_PROD ? [] : null
      }
    }
  })
);

app.get("/healthz", (req, res) => res.json({ ok: true }));

// Respostas JSON grandes (catálogo, pedidos) saem compactadas — sem dependência extra
app.use("/api", (req, res, next) => {
  res.json = (obj) => {
    const body = JSON.stringify(obj);
    if (body.length < 1024 || !/\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
      res.type("json");
      return res.send(body);
    }
    zlib.gzip(body, (err, buf) => {
      res.type("json");
      if (err) return res.send(body);
      res.set("Content-Encoding", "gzip");
      res.append("Vary", "Accept-Encoding");
      res.send(buf);
    });
    return res;
  };
  next();
});

app.use("/api", express.json({ limit: "8mb" }));

// Proteção extra contra requisições vindas de outros sites
app.use("/api", (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      /* origem inválida */
    }
    if (host !== req.headers.host) return next(new HttpError(403, "Origem não permitida."));
  }
  next();
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Muitas tentativas de login. Aguarde alguns minutos e tente de novo." }
});

const lookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Muitas consultas. Aguarde alguns minutos e tente de novo." }
});

const orderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Muitos pedidos enviados em pouco tempo. Tente novamente mais tarde." }
});

/* ---------- Login / sessão ---------- */

app.post(
  "/api/login",
  loginLimiter,
  wrap(async (req, res) => {
    const username = cleanText(req.body.user, { min: 1, max: 60, label: "Usuário" }).toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!password || password.length > 200) throw new HttpError(400, "Preencha: Senha.");

    const { rows } = await pool.query("SELECT id, password_hash, role FROM users WHERE username = $1", [username]);
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) {
      await audit(req, "login.falha", username, "", username);
      throw new HttpError(401, "Usuário ou senha inválidos.");
    }
    await audit(req, "login", username, "", username);

    issueSession(res, user);
    res.json({ role: user.role });
  })
);

app.post("/api/logout", (req, res) => {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: "strict", secure: IS_PROD, path: "/" });
  res.json({ ok: true });
});

app.get(
  "/api/me",
  wrap(async (req, res) => {
    const user = await authenticate(req);
    res.json({ role: user ? user.role : null });
  })
);

/* ---------- Público: catálogo e configurações ---------- */

// Regras de entrega (bairros e taxas, pedido mínimo, frete grátis, horários) guardadas no banco
async function loadRules() {
  if (USE_FIRESTORE_PUBLIC) {
    const settings = await firestoreStore.loadSettings();
    return Rules.normalizeRules(settings.rules);
  }
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'deliveryRules'");
  let raw = null;
  try {
    raw = rows[0] ? JSON.parse(rows[0].value) : null;
  } catch {
    raw = null;
  }
  return Rules.normalizeRules(raw);
}

// Erros de regra (módulo compartilhado) viram resposta HTTP 400 com a mensagem pronta
function ruleError(fn) {
  try {
    return fn();
  } catch (err) {
    if (err && err.isRulesError) throw new HttpError(400, err.message);
    throw err;
  }
}

app.get(
  "/api/products",
  wrap(async (req, res) => {
    // O cliente só enxerga o que está à venda; a equipe logada vê tudo (inclusive inativos)
    const isStaff = readCookie(req, COOKIE_NAME) ? !!(await authenticate(req)) : false;
    const rows = USE_FIRESTORE_PUBLIC
      ? await firestoreStore.listProducts(isStaff)
      : (await pool.query(`SELECT * FROM products ${isStaff ? "" : "WHERE active = true"} ORDER BY id`)).rows;
    // no-cache + ETag: o navegador sempre confere, mas só baixa de novo se mudou
    res.set("Cache-Control", "no-cache");
    res.set("Vary", "Cookie");
    res.json(rows.map(mapProduct));
  })
);

app.get(
  "/api/settings",
  wrap(async (req, res) => {
    let out = { whatsapp: "", pixKey: "" };
    if (USE_FIRESTORE_PUBLIC) {
      const settings = await firestoreStore.loadSettings();
      out = { whatsapp: settings.whatsapp, pixKey: settings.pixKey };
    } else {
      const { rows } = await pool.query("SELECT key, value FROM settings WHERE key IN ('whatsapp', 'pixKey')");
      for (const r of rows) out[r.key] = r.value;
    }
    out.rules = await loadRules();
    res.set("Cache-Control", "no-store");
    res.json(out);
  })
);

/* ---------- Público: criar e acompanhar pedido ---------- */

app.post(
  "/api/orders",
  orderLimiter,
  wrap(async (req, res) => {
    const body = req.body || {};
    const name = cleanText(body.name, { min: 2, max: 100, label: "Seu nome" });
    const phone = cleanText(body.phone, { min: 10, max: 30, label: "Seu WhatsApp" });
    const address = cleanText(body.address, { min: 5, max: 300, label: "Endereço de entrega" });
    const notes = cleanText(body.notes, { max: 500, label: "Observações" });
    const neighborhoodInput = cleanText(body.neighborhood, { max: 60, label: "Bairro" });
    if (phone.replace(/\D/g, "").length < 10) throw new HttpError(400, "Informe o WhatsApp com DDD.");
    if (body.consent !== true) {
      throw new HttpError(400, "Para enviar o pedido, aceite a Política de Privacidade.");
    }

    if (!Array.isArray(body.items) || body.items.length === 0) throw new HttpError(400, "Seu carrinho está vazio.");
    if (body.items.length > 100) throw new HttpError(400, "Itens demais no mesmo pedido.");

    // Junta linhas repetidas do mesmo produto
    const wanted = new Map();
    for (const line of body.items) {
      const productId = parseId(line && line.productId);
      const qty = Number(line.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new HttpError(400, "Quantidade inválida.");
      wanted.set(productId, (wanted.get(productId) || 0) + qty);
    }

    const rules = await loadRules();
    if (!rules.acceptOutsideHours && !Rules.isOpenAt(rules.hours, Rules.minutesNow(new Date(), TZ))) {
      throw new HttpError(409, `Estamos fechados agora. Atendemos ${Rules.describeHours(rules.hours)}.`);
    }

    if (USE_FIRESTORE_PUBLIC) {
      const token = crypto.randomBytes(24).toString("hex");
      const result = await firestoreStore.createOrder({
        customer: { name, phone, address, notes, neighborhood: neighborhoodInput },
        wanted,
        rules,
        body,
        tokenHash: sha256(token),
        now: new Date()
      });
      res.status(201).json({ order: mapOrder(result.order, result.lines), token });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Os preços vêm sempre do banco, nunca do navegador do cliente
      // FOR UPDATE + ORDER BY id: trava as linhas na mesma ordem, evitando vender o mesmo estoque duas vezes
      const { rows: products } = await client.query(
        "SELECT id, name, price, active, track_stock, stock_qty FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE",
        [[...wanted.keys()]]
      );
      if (products.length !== wanted.size) {
        throw new HttpError(409, "Algum produto do carrinho não está mais disponível. Atualize a página.");
      }

      let subtotalCents = 0;
      const lines = products.map((p) => {
        if (p.active === false) throw new HttpError(409, `${p.name} está indisponível no momento.`);
        if (Number(p.price) <= 0) throw new HttpError(409, `Atualize o preço de ${p.name} antes de finalizar o pedido.`);
        const qty = wanted.get(p.id);
        if (p.track_stock === true && Number(p.stock_qty) < qty) {
          throw new HttpError(
            409,
            Number(p.stock_qty) <= 0
              ? `${p.name} esgotou. Remova do carrinho para continuar.`
              : `${p.name}: só restam ${p.stock_qty} em estoque. Ajuste a quantidade.`
          );
        }
        subtotalCents += Math.round(Number(p.price) * 100) * qty;
        return { id: p.id, product_id: p.id, name: p.name, price: p.price, qty, tracked: p.track_stock === true };
      });

      // Taxa por bairro, pedido mínimo e frete grátis: sempre calculados aqui, no servidor
      const totals = Rules.calcTotals(subtotalCents, rules, neighborhoodInput);
      if (!totals.ok) throw new HttpError(409, totals.error);

      // O cliente só declara que pagou; quem confirma o pagamento é a equipe, pelo painel
      const pay = ruleError(() => Rules.resolvePayment(body, totals.totalCents));
      const token = crypto.randomBytes(24).toString("hex");
      const neighborhood = totals.zone ? totals.zone.name : neighborhoodInput;

      const { rows: created } = await client.query(
        `INSERT INTO orders (token_hash, name, phone, address, notes, payment, payment_summary,
                             is_paid, payment_claimed, total, subtotal, delivery_fee, neighborhood, consent_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8, $9, $10, $11, $12, now())
         RETURNING *`,
        [
          sha256(token), name, phone, address, notes, pay.payment, pay.summary,
          pay.claimed, totals.totalCents / 100, totals.subtotalCents / 100, totals.feeCents / 100, neighborhood
        ]
      );
      const orderRow = created[0];

      for (const l of lines) {
        await client.query(
          "INSERT INTO order_items (order_id, product_id, name, price, qty) VALUES ($1, $2, $3, $4, $5)",
          [orderRow.id, l.id, l.name, l.price, l.qty]
        );
        if (l.tracked) {
          // Baixa automática do estoque (as linhas já estão travadas acima)
          const { rows: after } = await client.query(
            "UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2 RETURNING stock_qty",
            [l.qty, l.id]
          );
          await client.query(
            `INSERT INTO stock_movements (product_id, kind, delta, balance, note, username, order_id)
             VALUES ($1, 'venda', $2, $3, $4, 'loja', $5)`,
            [l.id, -l.qty, after[0].stock_qty, `Pedido #${orderRow.id}`, orderRow.id]
          );
        }
      }
      await client.query("COMMIT");

      res.status(201).json({ order: mapOrder(orderRow, lines), token });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Acesso ao pedido: o token do aparelho que fez o pedido, ou um token gerado pela consulta número + WhatsApp
async function hasOrderAccess(orderId, token) {
  if (typeof token !== "string" || !token || token.length > 200) return false;
  const hash = sha256(token);
  if (USE_FIRESTORE_PUBLIC) return firestoreStore.hasOrderAccess(orderId, hash);
  const { rows } = await pool.query(
    `SELECT 1 FROM orders WHERE id = $1 AND token_hash = $2
     UNION ALL
     SELECT 1 FROM order_access_tokens WHERE order_id = $1 AND token_hash = $2
     LIMIT 1`,
    [orderId, hash]
  );
  return rows.length > 0;
}

app.get(
  "/api/orders/:id",
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!(await hasOrderAccess(id, req.headers["x-order-token"]))) throw new HttpError(404, "Pedido não encontrado.");
    if (USE_FIRESTORE_PUBLIC) {
      const storedOrder = await firestoreStore.getOrder(id);
      if (!storedOrder) throw new HttpError(404, "Pedido não encontrado.");
      res.set("Cache-Control", "no-store");
      res.json(mapOrder(storedOrder, storedOrder.items));
      return;
    }
    const [order] = await loadOrders("WHERE id = $1", [id], 1);
    if (!order) throw new HttpError(404, "Pedido não encontrado.");
    res.set("Cache-Control", "no-store");
    res.json(order);
  })
);

// "Perdi o acompanhamento": o cliente informa o número do pedido e o WhatsApp usado nele
app.post(
  "/api/orders/lookup",
  lookupLimiter,
  wrap(async (req, res) => {
    const body = req.body || {};
    const digits = String(body.id == null ? "" : body.id).replace(/\D/g, "");
    if (!digits) throw new HttpError(400, "Informe o número do pedido.");
    const id = parseId(digits);
    const key = Rules.phoneKey(body.phone);
    if (!key) throw new HttpError(400, "Informe o WhatsApp usado no pedido.");

    const storedOrder = USE_FIRESTORE_PUBLIC ? await firestoreStore.getOrder(id) : null;
    if (USE_FIRESTORE_PUBLIC) {
      if (!storedOrder || Rules.phoneKey(storedOrder.phone) !== key) {
        throw new HttpError(404, "Não encontramos um pedido com esse número e WhatsApp.");
      }
    } else {
      const { rows } = await pool.query("SELECT phone FROM orders WHERE id = $1", [id]);
      if (!rows[0] || Rules.phoneKey(rows[0].phone) !== key) {
        throw new HttpError(404, "Não encontramos um pedido com esse número e WhatsApp.");
      }
    }

    const token = crypto.randomBytes(24).toString("hex");
    if (USE_FIRESTORE_PUBLIC) {
      await firestoreStore.createLookupToken(id, sha256(token));
      res.set("Cache-Control", "no-store");
      res.json({ order: mapOrder(storedOrder, storedOrder.items), token });
      return;
    }
    await pool.query("INSERT INTO order_access_tokens (token_hash, order_id) VALUES ($1, $2)", [sha256(token), id]);
    // Mantém só os 10 acessos mais recentes de cada pedido
    await pool.query(
      `DELETE FROM order_access_tokens
        WHERE order_id = $1 AND token_hash NOT IN (
          SELECT token_hash FROM order_access_tokens WHERE order_id = $1 ORDER BY created_at DESC LIMIT 10
        )`,
      [id]
    );
    const [order] = await loadOrders("WHERE id = $1", [id], 1);
    res.set("Cache-Control", "no-store");
    res.json({ order, token });
  })
);

/* ---------- Painel (exige login) ---------- */

const staff = requireAuth("owner", "company");
const ownerOnly = requireAuth("owner");

app.get(
  "/api/admin/orders",
  staff,
  wrap(async (req, res) => {
    const day = req.query.date;
    let orders;
    if (day !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || Number.isNaN(Date.parse(day))) throw new HttpError(400, "Data inválida. Use AAAA-MM-DD.");
      orders = await loadOrders("WHERE (created_at AT TIME ZONE $1)::date = $2::date", [TZ, String(day)], 2000);
    } else {
      orders = await loadOrders("", [], 1000);
    }
    res.set("Cache-Control", "no-store");
    res.json(orders);
  })
);

// Cancela o pedido e devolve ao estoque exatamente o que a venda online tirou
async function cancelOrder(id, reason, username) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT id, status, is_paid, payment_claimed FROM orders WHERE id = $1 FOR UPDATE", [id]);
    if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
    if (rows[0].status === CANCELLED) throw new HttpError(409, "Este pedido já está cancelado.");
    if (rows[0].status === "Entregue") throw new HttpError(409, "Pedido já entregue não pode ser cancelado.");

    const { rows: sold } = await client.query(
      "SELECT product_id, -delta AS qty FROM stock_movements WHERE order_id = $1 AND kind = 'venda' ORDER BY product_id",
      [id]
    );
    for (const m of sold) {
      const { rows: after } = await client.query(
        "UPDATE products SET stock_qty = stock_qty + $1 WHERE id = $2 RETURNING stock_qty",
        [m.qty, m.product_id]
      );
      if (!after[0]) continue; // produto removido do catálogo depois da venda
      await client.query(
        `INSERT INTO stock_movements (product_id, kind, delta, balance, note, username, order_id)
         VALUES ($1, 'estorno', $2, $3, $4, $5, $6)`,
        [m.product_id, m.qty, after[0].stock_qty, `Cancelamento do pedido #${id}`, username, id]
      );
    }
    await client.query(
      "UPDATE orders SET status = $1, cancel_reason = $2, cancelled_at = now(), refund_due = $4 WHERE id = $3",
      [CANCELLED, reason, id, rows[0].is_paid === true || rows[0].payment_claimed === true]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const [order] = await loadOrders("WHERE id = $1", [id], 1);
  return order;
}

app.patch(
  "/api/admin/orders/:id/status",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const status = req.body && req.body.status;
    if (!Rules.ALL_STATUSES.includes(status)) throw new HttpError(400, "Status inválido.");

    if (status === CANCELLED) {
      const reason = cleanText(req.body.reason, { max: 200, label: "Motivo do cancelamento" });
      const cancelled = await cancelOrder(id, reason, req.user.username);
      await audit(req, "pedido.cancelar", `#${id}`, reason + (cancelled.refundDue ? " (devolução pendente)" : ""));
      return res.json(cancelled);
    }

    // Pedido cancelado é definitivo (o estoque já voltou): o cliente refaz o pedido
    const { rowCount } = await pool.query(
      "UPDATE orders SET status = $1 WHERE id = $2 AND status <> $3",
      [status, id, CANCELLED]
    );
    if (!rowCount) {
      const { rows } = await pool.query("SELECT 1 FROM orders WHERE id = $1", [id]);
      if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
      throw new HttpError(409, "Pedido cancelado não pode ser reaberto. Peça ao cliente para fazer um novo pedido.");
    }
    await audit(req, "pedido.status", `#${id}`, status);
    const [order] = await loadOrders("WHERE id = $1", [id], 1);
    res.json(order);
  })
);

// Confirmação de pagamento pela equipe (Pix conferido no banco, dinheiro recebido na entrega etc.)
app.patch(
  "/api/admin/orders/:id/payment",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const paid = req.body && req.body.paid === true;
    const { rowCount } = await pool.query(
      `UPDATE orders SET is_paid = $1, paid_at = CASE WHEN $1::boolean THEN now() ELSE NULL END
        WHERE id = $2 AND status <> $3`,
      [paid, id, CANCELLED]
    );
    if (!rowCount) {
      const { rows } = await pool.query("SELECT 1 FROM orders WHERE id = $1", [id]);
      if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
      throw new HttpError(409, "Pedido cancelado não pode ter o pagamento alterado.");
    }
    await audit(req, paid ? "pedido.pago" : "pedido.pago_desfeito", `#${id}`);
    const [order] = await loadOrders("WHERE id = $1", [id], 1);
    res.json(order);
  })
);

// Só pedidos cancelados podem ser apagados: o histórico financeiro dos demais é preservado
app.delete(
  "/api/admin/orders/:id",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const { rowCount } = await pool.query(
      "DELETE FROM orders WHERE id = $1 AND status = $2 AND (refund_due = false OR refunded_at IS NOT NULL)",
      [id, CANCELLED]
    );
    if (!rowCount) {
      const { rows } = await pool.query("SELECT status, refund_due, refunded_at FROM orders WHERE id = $1", [id]);
      if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
      if (rows[0].status === CANCELLED && rows[0].refund_due && !rows[0].refunded_at) {
        throw new HttpError(409, "Este pedido tem devolução pendente. Marque como devolvido antes de excluir.");
      }
      throw new HttpError(409, "Só dá para excluir pedidos cancelados. Cancele primeiro (o estoque volta sozinho).");
    }
    await audit(req, "pedido.excluir", `#${id}`);
    res.json({ ok: true });
  })
);

app.put(
  "/api/admin/delivery-rules",
  staff,
  wrap(async (req, res) => {
    const rules = ruleError(() => Rules.normalizeRules(req.body, { strict: true }));
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('deliveryRules', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(rules)]
    );
    await audit(req, "regras.entrega", "", "taxas, horários e pedido mínimo");
    res.json(rules);
  })
);

/* ---------- Usuários e senhas ---------- */

function parsePassword(value, username) {
  const password = typeof value === "string" ? value : "";
  if (password.length < 8) throw new HttpError(400, "A senha precisa ter pelo menos 8 caracteres.");
  if (password.length > 200) throw new HttpError(400, "Senha longa demais.");
  if (username && password.toLowerCase() === username.toLowerCase()) {
    throw new HttpError(400, "A senha não pode ser igual ao nome de usuário.");
  }
  return password;
}

async function ownerCount(client = pool) {
  const { rows } = await client.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner'");
  return rows[0].n;
}

app.get(
  "/api/admin/users",
  ownerOnly,
  wrap(async (req, res) => {
    const { rows } = await pool.query("SELECT id, username, role, created_at FROM users ORDER BY username");
    res.set("Cache-Control", "no-store");
    res.json(rows.map((u) => ({ id: u.id, username: u.username, role: u.role, createdAt: u.created_at, isMe: u.id === req.user.id })));
  })
);

app.post(
  "/api/admin/users",
  ownerOnly,
  wrap(async (req, res) => {
    const username = cleanText(req.body && req.body.username, { min: 3, max: 40, label: "Usuário" }).toLowerCase();
    if (!/^[a-z0-9._-]+$/.test(username)) {
      throw new HttpError(400, "Use só letras minúsculas, números, ponto, hífen ou sublinhado no usuário.");
    }
    const role = req.body.role;
    if (!["owner", "company"].includes(role)) throw new HttpError(400, "Perfil inválido.");
    const password = parsePassword(req.body.password, username);
    const hash = await bcrypt.hash(password, 12);
    try {
      const { rows } = await pool.query(
        "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id, username, role, created_at",
        [username, hash, role]
      );
      await audit(req, "usuario.criar", username, role);
      res.status(201).json({ id: rows[0].id, username: rows[0].username, role: rows[0].role, createdAt: rows[0].created_at, isMe: false });
    } catch (err) {
      if (err.code === "23505") throw new HttpError(409, "Esse usuário já existe.");
      throw err;
    }
  })
);

app.patch(
  "/api/admin/users/:id",
  ownerOnly,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await pool.query("SELECT id, username, role FROM users WHERE id = $1", [id]);
    const target = rows[0];
    if (!target) throw new HttpError(404, "Usuário não encontrado.");

    if (req.body.role !== undefined) {
      if (!["owner", "company"].includes(req.body.role)) throw new HttpError(400, "Perfil inválido.");
      if (target.role === "owner" && req.body.role !== "owner" && (await ownerCount()) <= 1) {
        throw new HttpError(409, "Precisa existir pelo menos um dono. Crie outro dono antes de mudar este perfil.");
      }
      await pool.query("UPDATE users SET role = $1 WHERE id = $2", [req.body.role, id]);
      await audit(req, "usuario.perfil", target.username, req.body.role);
    }
    if (req.body.password !== undefined) {
      const hash = await bcrypt.hash(parsePassword(req.body.password, target.username), 12);
      await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, id]);
      await audit(req, "usuario.senha", target.username);
    }
    res.json({ ok: true });
  })
);

app.delete(
  "/api/admin/users/:id",
  ownerOnly,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (id === req.user.id) throw new HttpError(409, "Você não pode excluir o próprio usuário.");
    const { rows } = await pool.query("SELECT role FROM users WHERE id = $1", [id]);
    if (!rows[0]) throw new HttpError(404, "Usuário não encontrado.");
    if (rows[0].role === "owner" && (await ownerCount()) <= 1) {
      throw new HttpError(409, "Não dá para excluir o único dono do sistema.");
    }
    await pool.query("DELETE FROM users WHERE id = $1", [id]);
    await audit(req, "usuario.excluir", `id ${id}`);
    res.json({ ok: true });
  })
);

// Qualquer usuário do painel troca a própria senha
app.put(
  "/api/me/password",
  staff,
  wrap(async (req, res) => {
    const current = typeof req.body.current === "string" ? req.body.current : "";
    const { rows } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
    const ok = await bcrypt.compare(current, rows[0] ? rows[0].password_hash : DUMMY_HASH);
    if (!rows[0] || !ok) throw new HttpError(403, "A senha atual está incorreta.");
    const hash = await bcrypt.hash(parsePassword(req.body.password, req.user.username), 12);
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, req.user.id]);
    issueSession(res, { id: req.user.id, password_hash: hash }); // mantém esta sessão; as outras caem
    await audit(req, "senha.trocar", req.user.username);
    res.json({ ok: true });
  })
);

function parseProductBody(body) {
  const name = cleanText(body && body.name, { min: 1, max: 100, label: "Nome do produto" });
  const price = Number(body && body.price);
  if (!Number.isFinite(price) || price < 0 || price > 100000) throw new HttpError(400, "Preço inválido.");
  const unit = cleanText(body.unit, { max: 40, label: "Unidade" }) || "unidade";
  const emoji = cleanText(body.emoji, { max: 16, label: "Emoji" }) || "🛍️";
  const category = CATEGORIES.includes(body.category) ? body.category : "Mercearia";
  const brand = cleanText(body.brand, { max: 80, label: "Marca" }) || "";
  const sku = cleanText(body.sku, { max: 80, label: "Código/SKU" }) || "";
  const imageUrl = cleanText(body.imageUrl, { max: 1000, label: "URL da imagem" }) || "";
  if (imageUrl && !/^(https:\/\/|\/images\/)/i.test(imageUrl)) throw new HttpError(400, "A imagem precisa usar um endereço HTTPS.");
  const active = price > 0 && body.active !== false;
  return { name, price: Math.round(price * 100) / 100, unit, emoji, category, brand, sku, imageUrl, active };
}

app.post(
  "/api/admin/products",
  staff,
  wrap(async (req, res) => {
    const p = parseProductBody(req.body);
    const { rows } = await pool.query(
      "INSERT INTO products (name, price, unit, emoji, category, brand, sku, image_url, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
      [p.name, p.price, p.unit, p.emoji, p.category, p.brand, p.sku || null, p.imageUrl, p.active]
    );
    await audit(req, "produto.criar", `#${rows[0].id}`, p.name);
    res.status(201).json(mapProduct(rows[0]));
  })
);

app.put(
  "/api/admin/products/:id",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const p = parseProductBody(req.body);
    const { rows } = await pool.query(
      "UPDATE products SET name=$1, price=$2, unit=$3, emoji=$4, category=$5, brand=$6, sku=$7, image_url=$8, active=$9 WHERE id=$10 RETURNING *",
      [p.name, p.price, p.unit, p.emoji, p.category, p.brand, p.sku || null, p.imageUrl, p.active, id]
    );
    if (!rows[0]) throw new HttpError(404, "Produto não encontrado.");
    await audit(req, "produto.editar", `#${id}`, `${p.name} — R$ ${p.price.toFixed(2)}${p.active ? "" : " (inativo)"}`);
    res.json(mapProduct(rows[0]));
  })
);

app.post(
  "/api/admin/products/import",
  staff,
  wrap(async (req, res) => {
    const items = req.body && req.body.products;
    if (!Array.isArray(items) || items.length < 1 || items.length > 5000) {
      throw new HttpError(400, "Envie uma lista com 1 a 5.000 produtos por importação.");
    }
    const client = await pool.connect();
    let inserted = 0, updated = 0;
    try {
      await client.query("BEGIN");
      for (const item of items) {
        const p = parseProductBody(item);
        if (p.sku) {
          const result = await client.query(
            `INSERT INTO products (name,price,unit,emoji,category,brand,sku,image_url,active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (sku) WHERE sku IS NOT NULL AND sku <> ''
             DO UPDATE SET name=EXCLUDED.name, price=EXCLUDED.price, unit=EXCLUDED.unit,
               emoji=EXCLUDED.emoji, category=EXCLUDED.category, brand=EXCLUDED.brand,
               image_url=EXCLUDED.image_url, active=EXCLUDED.active
             RETURNING (xmax = 0) AS was_inserted`,
            [p.name,p.price,p.unit,p.emoji,p.category,p.brand,p.sku,p.imageUrl,p.active]
          );
          if (result.rows[0].was_inserted) inserted++; else updated++;
        } else {
          await client.query(
            `INSERT INTO products (name,price,unit,emoji,category,brand,image_url,active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [p.name,p.price,p.unit,p.emoji,p.category,p.brand,p.imageUrl,p.active]
          );
          inserted++;
        }
      }
      await client.query("COMMIT");
      await audit(req, "produto.importar", "", `${inserted} novo(s), ${updated} atualizado(s)`);
      res.json({ ok: true, inserted, updated, total: items.length });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.code === "23505") throw new HttpError(409, "Código SKU duplicado. Confira a planilha.");
      throw err;
    } finally {
      client.release();
    }
  })
);

app.delete(
  "/api/admin/products/:id",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const { rowCount } = await pool.query("DELETE FROM products WHERE id = $1", [id]);
    if (!rowCount) throw new HttpError(404, "Produto não encontrado.");
    await audit(req, "produto.excluir", `#${id}`);
    res.json({ ok: true });
  })
);

app.put(
  "/api/admin/settings",
  staff,
  wrap(async (req, res) => {
    const whatsapp = String((req.body && req.body.whatsapp) || "").replace(/\D/g, "");
    if (whatsapp.length < 10 || whatsapp.length > 15) {
      throw new HttpError(400, "WhatsApp inválido. Use DDI 55 + DDD + número.");
    }
    const pixKey = cleanText(req.body.pixKey, { min: 1, max: 120, label: "Chave Pix" });
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('whatsapp', $1), ('pixKey', $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [whatsapp, pixKey]
    );
    await audit(req, "config.loja", "", "WhatsApp / chave Pix");
    res.json({ whatsapp, pixKey });
  })
);

/* ---------- Relatórios, alertas, CSV, reembolso, LGPD, histórico ---------- */

const extra = extras.mount(app, { pool, staff, ownerOnly, wrap, HttpError, parseId, cleanText, loadOrders, Rules, TZ, audit });

/* ---------- Estoque ---------- */

app.get(
  "/api/admin/stock",
  staff,
  wrap(async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM products ORDER BY name");
    const { rows: moves } = await pool.query(
      `SELECT m.*, p.name AS product_name
         FROM stock_movements m JOIN products p ON p.id = m.product_id
        ORDER BY m.created_at DESC, m.id DESC LIMIT 60`
    );
    res.set("Cache-Control", "no-store");
    res.json({ products: rows.map(mapStockProduct), movements: moves.map(mapMovement) });
  })
);

app.post(
  "/api/admin/stock/:id/move",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const kind = req.body && req.body.kind;
    if (!["entrada", "saida", "ajuste"].includes(kind)) throw new HttpError(400, "Tipo de movimentação inválido.");
    const qty = Number(req.body.qty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 1000000 || (kind !== "ajuste" && qty < 1)) {
      throw new HttpError(400, kind === "ajuste" ? "Informe o estoque contado (0 ou mais)." : "Informe uma quantidade inteira maior que zero.");
    }
    const note = cleanText(req.body.note, { max: 200, label: "Observação" });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query("SELECT id, stock_qty FROM products WHERE id = $1 FOR UPDATE", [id]);
      if (!rows[0]) throw new HttpError(404, "Produto não encontrado.");
      const current = Number(rows[0].stock_qty);
      const next = kind === "entrada" ? current + qty : kind === "saida" ? current - qty : qty;
      if (next < 0) throw new HttpError(409, `Saída maior que o estoque atual (${current}).`);
      if (next > 100000000) throw new HttpError(400, "Quantidade grande demais.");
      // Movimentar já liga o controle de estoque do produto
      await client.query("UPDATE products SET stock_qty = $1, track_stock = true WHERE id = $2", [next, id]);
      await client.query(
        "INSERT INTO stock_movements (product_id, kind, delta, balance, note, username) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, kind, next - current, next, note, req.user.username]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const { rows } = await pool.query("SELECT * FROM products WHERE id = $1", [id]);
    await audit(req, "estoque." + kind, `#${id}`, `${rows[0].name}: ${kind === "ajuste" ? "contado " : ""}${qty}${note ? " — " + note : ""}`);
    res.json(mapStockProduct(rows[0]));
  })
);

app.delete(
  "/api/admin/stock/movements/:movementId",
  staff,
  wrap(async (req, res) => {
    const movementId = parseId(req.params.movementId);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: found } = await client.query(
        "SELECT id, product_id, kind, delta FROM stock_movements WHERE id = $1 FOR UPDATE",
        [movementId]
      );
      const movement = found[0];
      if (!movement) throw new HttpError(404, "Movimentação não encontrada.");
      if (movement.kind === "venda" || movement.kind === "estorno") throw new HttpError(409, "Movimentações geradas por vendas e cancelamentos não podem ser excluídas por aqui.");

      await client.query("SELECT id FROM products WHERE id = $1 FOR UPDATE", [movement.product_id]);
      const { rows: latestRows } = await client.query(
        "SELECT id FROM stock_movements WHERE product_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
        [movement.product_id]
      );
      if (!latestRows[0] || Number(latestRows[0].id) !== Number(movement.id)) {
        throw new HttpError(409, "Só é possível excluir a movimentação manual mais recente deste produto. Isso evita alterar o histórico de saldos.");
      }
      const { rows: productRows } = await client.query(
        "SELECT stock_qty FROM products WHERE id = $1",
        [movement.product_id]
      );
      const next = Number(productRows[0].stock_qty) - Number(movement.delta);
      if (next < 0) throw new HttpError(409, "Não foi possível reverter esta movimentação sem deixar o estoque negativo.");
      await client.query("UPDATE products SET stock_qty = $1 WHERE id = $2", [next, movement.product_id]);
      await client.query("DELETE FROM stock_movements WHERE id = $1", [movementId]);
      await client.query("COMMIT");
      await audit(req, "estoque.excluir_mov", `#${movementId}`);
      res.json({ ok: true, stockQty: next });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

app.put(
  "/api/admin/stock/:id/settings",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const stockMin = Number(req.body && req.body.stockMin);
    if (!Number.isInteger(stockMin) || stockMin < 0 || stockMin > 1000000) throw new HttpError(400, "Estoque mínimo inválido.");
    const trackStock = req.body.trackStock === true;
    const { rows } = await pool.query(
      "UPDATE products SET track_stock = $1, stock_min = $2 WHERE id = $3 RETURNING *",
      [trackStock, stockMin, id]
    );
    if (!rows[0]) throw new HttpError(404, "Produto não encontrado.");
    await audit(req, "estoque.config", `#${id}`, `mínimo ${stockMin}, controle ${trackStock ? "ligado" : "desligado"}`);
    res.json(mapStockProduct(rows[0]));
  })
);

/* ---------- GPS e gasolina do delivery ---------- */

async function loadDeliveryConfig() {
  const { rows } = await pool.query("SELECT key, value FROM settings WHERE key IN ('fuelPrice','kmPerLiter','vehicle')");
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    fuelPrice: Number(map.fuelPrice) > 0 ? Number(map.fuelPrice) : 6.2,
    kmPerLiter: Number(map.kmPerLiter) > 0 ? Number(map.kmPerLiter) : 12,
    vehicle: map.vehicle || ""
  };
}

app.get(
  "/api/admin/delivery",
  staff,
  wrap(async (req, res) => {
    const config = await loadDeliveryConfig();
    const { rows } = await pool.query(
      `SELECT * FROM delivery_trips
        WHERE trip_date >= (now() AT TIME ZONE $1)::date - 90
        ORDER BY trip_date DESC, created_at DESC LIMIT 500`,
      [TZ]
    );
    res.set("Cache-Control", "no-store");
    res.json({ config, trips: rows.map(mapTrip) });
  })
);

app.put(
  "/api/admin/delivery/config",
  staff,
  wrap(async (req, res) => {
    const fuelPrice = Number(req.body && req.body.fuelPrice);
    const kmPerLiter = Number(req.body && req.body.kmPerLiter);
    if (!Number.isFinite(fuelPrice) || fuelPrice <= 0 || fuelPrice > 50) throw new HttpError(400, "Preço da gasolina inválido.");
    if (!Number.isFinite(kmPerLiter) || kmPerLiter <= 0 || kmPerLiter > 100) throw new HttpError(400, "Consumo (km por litro) inválido.");
    const vehicle = cleanText(req.body.vehicle, { max: 60, label: "Veículo" });
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('fuelPrice', $1), ('kmPerLiter', $2), ('vehicle', $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [(Math.round(fuelPrice * 100) / 100).toFixed(2), String(Math.round(kmPerLiter * 100) / 100), vehicle]
    );
    res.json(await loadDeliveryConfig());
  })
);

app.post(
  "/api/admin/delivery/trips",
  staff,
  wrap(async (req, res) => {
    const body = req.body || {};
    const distanceKm = Number(body.distanceKm);
    if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 1000) {
      throw new HttpError(400, "Distância inválida (use de 0,1 a 1.000 km).");
    }
    const deliveries = body.deliveries === undefined || body.deliveries === "" ? 0 : Number(body.deliveries);
    if (!Number.isInteger(deliveries) || deliveries < 0 || deliveries > 500) throw new HttpError(400, "Número de entregas inválido.");
    const source = body.source === "manual" ? "manual" : "gps";
    const notes = cleanText(body.notes, { max: 300, label: "Observações" });

    const parseDate = (v) => {
      if (!v) return null;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const startedAt = parseDate(body.startedAt);
    const endedAt = parseDate(body.endedAt);

    let day = typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : null;
    if (day && Number.isNaN(new Date(`${day}T00:00:00Z`).getTime())) day = null;
    if (!day) day = (startedAt || new Date()).toLocaleDateString("sv-SE", { timeZone: TZ });

    // O custo usa o preço e o consumo de agora e fica gravado: mudar a gasolina depois não altera o histórico
    const cfg = await loadDeliveryConfig();
    const km = Math.round(distanceKm * 100) / 100;
    const cost = Math.round((km / cfg.kmPerLiter) * cfg.fuelPrice * 100) / 100;

    const { rows } = await pool.query(
      `INSERT INTO delivery_trips (trip_date, started_at, ended_at, distance_km, deliveries, source, fuel_price, km_per_liter, cost, notes, username)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [day, startedAt, endedAt, km, deliveries, source, cfg.fuelPrice, cfg.kmPerLiter, cost, notes, req.user.username]
    );
    res.status(201).json(mapTrip(rows[0]));
  })
);

app.delete(
  "/api/admin/delivery/trips/:id",
  staff,
  wrap(async (req, res) => {
    const id = parseId(req.params.id);
    const { rowCount } = await pool.query("DELETE FROM delivery_trips WHERE id = $1", [id]);
    if (!rowCount) throw new HttpError(404, "Percurso não encontrado.");
    res.json({ ok: true });
  })
);

/* ---------- Arquivos do site, 404 e erros ---------- */

app.use("/api", (req, res) => res.status(404).json({ error: "Rota não encontrada." }));

app.use(
  express.static(path.join(__dirname, "public"), {
    setHeaders(res, file) {
      // Páginas e scripts: sempre conferem se mudou. Imagens e ícones: ficam 7 dias no aparelho.
      res.setHeader("Cache-Control", /\.(png|jpe?g|webp|svg|ico)$/i.test(file) ? "public, max-age=604800" : "no-cache");
    }
  })
);

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Dados inválidos." });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Pedido grande demais." });
  console.error(err);
  res.status(500).json({ error: "Erro interno no servidor. Tente novamente em instantes." });
});

/* ------------------------------------------------------------------ */

function start() {
  if (CONFIG_ERROR) {
    console.error(CONFIG_ERROR);
    process.exit(1);
  }
  return init()
    .then(() => {
      // Remoção automática de dados antigos (só age se o dono definiu um prazo nas configurações)
      const job = () => extra.runRetention().catch((e) => console.error("Retenção LGPD:", e.message));
      setTimeout(job, 30 * 1000).unref();
      setInterval(job, 24 * 60 * 60 * 1000).unref();
      return app.listen(PORT, () => console.log(`Paleta rodando em http://localhost:${PORT}`));
    })
    .catch((err) => {
      console.error("Não foi possível iniciar:", err.message);
      process.exit(1);
    });
}

module.exports = {
  app,
  start,
  init,
  configError: CONFIG_ERROR,
  runRetention: () => extra.runRetention()
};

if (require.main === module) start();
