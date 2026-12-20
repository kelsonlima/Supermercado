"use strict";

const { Pool, types } = require("pg");

// Colunas DATE voltam como texto "AAAA-MM-DD" (sem virar Date com fuso do servidor)
types.setTypeParser(1082, (value) => value);
const bcrypt = require("bcryptjs");
const Rules = require("./public/rules.js");

const DATABASE_URL = process.env.DATABASE_URL;

function buildPool() {
  const isLocal = /@(localhost|127\.0\.0\.1)(:|\/|$)/.test(DATABASE_URL || "");
  return new Pool({
    connectionString: DATABASE_URL,
    // Bancos online (Neon, Supabase, Render...) exigem SSL. Local não.
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 10
  });
}

const pool = buildPool();
// Conexão ociosa derrubada pelo banco (comum no Neon) não pode derrubar o servidor
pool.on("error", (err) => console.error("Erro numa conexão ociosa do banco:", err.message));

const DEFAULT_PRODUCTS = [
  ["Arroz branco 1kg", 6.49, "pacote 1kg", "🍚", "Mercearia"],
  ["Feijão carioca 1kg", 7.99, "pacote 1kg", "🫘", "Mercearia"],
  ["Óleo de soja 900ml", 6.29, "garrafa 900ml", "🫗", "Mercearia"],
  ["Açúcar cristal 1kg", 4.59, "pacote 1kg", "🧂", "Mercearia"],
  ["Banana", 4.99, "kg", "🍌", "Hortifruti"],
  ["Tomate", 5.99, "kg", "🍅", "Hortifruti"],
  ["Alface", 2.99, "unidade", "🥬", "Hortifruti"],
  ["Batata inglesa", 5.49, "kg", "🥔", "Hortifruti"],
  ["Refrigerante 2L", 8.49, "garrafa 2L", "🥤", "Bebidas"],
  ["Água mineral 1,5L", 2.49, "garrafa 1,5L", "💧", "Bebidas"],
  ["Detergente", 2.39, "unidade", "🧴", "Limpeza"],
  ["Sabão em pó 800g", 9.99, "pacote 800g", "🫧", "Limpeza"]
];


const EXTRA_PRODUCTS = [
  ["Cebola roxa", 5.49, "bandeja 250g", "🧅", "Hortifruti", "Hortifruti", "PA-CEB-001", "https://images.unsplash.com/photo-1508747703725-719777637510?auto=format&fit=crop&w=640&q=85"],
  ["Mirtilo", 19.90, "bandeja 125g", "🫐", "Hortifruti", "Seleção especial", "PA-HOR-002", "https://images.unsplash.com/photo-1498557850523-fd3d118b962e?auto=format&fit=crop&w=640&q=85"],
  ["Maçã vermelha", 8.99, "kg", "🍎", "Hortifruti", "Hortifruti", "PA-HOR-003", "https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?auto=format&fit=crop&w=640&q=85"],
  ["Banana prata", 5.99, "kg", "🍌", "Hortifruti", "Hortifruti", "PA-HOR-004", "https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?auto=format&fit=crop&w=640&q=85"],
  ["Laranja pera", 4.49, "kg", "🍊", "Hortifruti", "Hortifruti", "PA-HOR-005", "https://images.unsplash.com/photo-1547514701-42782101795e?auto=format&fit=crop&w=640&q=85"],
  ["Carne bovina para bife", 36.90, "kg", "🥩", "Açougue", "Açougue Paleta", "PA-ACO-001", "https://images.unsplash.com/photo-1607623814075-e51df1bdc82f?auto=format&fit=crop&w=640&q=85"],
  ["Peito de frango", 17.90, "kg", "🍗", "Açougue", "Açougue Paleta", "PA-ACO-002", "https://images.unsplash.com/photo-1604503468506-a8da13d82791?auto=format&fit=crop&w=640&q=85"],
  ["Carne moída", 29.90, "kg", "🥩", "Açougue", "Açougue Paleta", "PA-ACO-003", "https://images.unsplash.com/photo-1588347818036-3c6e5a1e5e0b?auto=format&fit=crop&w=640&q=85"],
  ["Leite integral", 5.49, "litro", "🥛", "Laticínios", "Marca selecionada", "PA-LAT-001", "https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=640&q=85"],
  ["Queijo muçarela", 9.90, "bandeja 200g", "🧀", "Laticínios", "Laticínios", "PA-LAT-002", "https://images.unsplash.com/photo-1486297678162-eb2a19b0a32d?auto=format&fit=crop&w=640&q=85"],
  ["Iogurte natural", 4.79, "unidade 170g", "🥣", "Laticínios", "Laticínios", "PA-LAT-003", "https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=640&q=85"],
  ["Refrigerante cola", 8.99, "garrafa 2L", "🥤", "Bebidas", "Marca selecionada", "PA-BEB-001", "https://images.unsplash.com/photo-1629203851122-3726ecdf080e?auto=format&fit=crop&w=640&q=85"],
  ["Suco de laranja", 7.49, "garrafa 1L", "🧃", "Bebidas", "Bebidas", "PA-BEB-002", "https://images.unsplash.com/photo-1600271886742-f049cd451bba?auto=format&fit=crop&w=640&q=85"],
  ["Pão francês", 0.80, "unidade", "🥖", "Padaria", "Padaria Paleta", "PA-PAD-001", "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=640&q=85"],
  ["Pão de forma", 7.99, "pacote", "🍞", "Padaria", "Padaria", "PA-PAD-002", "https://images.unsplash.com/photo-1598373182133-52452f7691ef?auto=format&fit=crop&w=640&q=85"],
  ["Detergente neutro", 2.49, "unidade 500ml", "🧴", "Limpeza", "Limpeza", "PA-LIM-001", "https://images.unsplash.com/photo-1585421514738-01798e348b17?auto=format&fit=crop&w=640&q=85"],
  ["Água sanitária", 4.99, "litro", "🧼", "Limpeza", "Limpeza", "PA-LIM-002", "https://images.unsplash.com/photo-1583947215259-38e31be8751f?auto=format&fit=crop&w=640&q=85"],
  ["Sabonete", 2.99, "unidade", "🧼", "Higiene pessoal", "Higiene", "PA-HIG-001", "https://images.unsplash.com/photo-1600857544200-b2f666a9a2ec?auto=format&fit=crop&w=640&q=85"],
  ["Creme dental", 5.99, "unidade 90g", "🪥", "Higiene pessoal", "Higiene", "PA-HIG-002", "https://images.unsplash.com/photo-1609840114035-3c981b782dfe?auto=format&fit=crop&w=640&q=85"],
  ["Pizza congelada", 14.90, "unidade", "🍕", "Congelados", "Congelados", "PA-CON-001", "https://images.unsplash.com/photo-1513104890138-7c749659a591?auto=format&fit=crop&w=640&q=85"],
  ["Batata congelada", 12.90, "pacote 400g", "🍟", "Congelados", "Congelados", "PA-CON-002", "https://images.unsplash.com/photo-1573080496219-bb080dd4f877?auto=format&fit=crop&w=640&q=85"],
  ["Ração para cães", 18.90, "pacote 1kg", "🐶", "Pet shop", "Pet", "PA-PET-001", "https://images.unsplash.com/photo-1589924691995-400dc9ed5d9c?auto=format&fit=crop&w=640&q=85"]
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('owner', 'company')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  price      NUMERIC(10,2) NOT NULL CHECK (price >= 0),
  unit       TEXT NOT NULL DEFAULT 'unidade',
  emoji      TEXT NOT NULL DEFAULT '🛍️',
  category   TEXT NOT NULL DEFAULT 'Mercearia',
  brand      TEXT NOT NULL DEFAULT '',
  sku        TEXT,
  image_url  TEXT NOT NULL DEFAULT '',
  active     BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  token_hash      TEXT NOT NULL,
  name            TEXT NOT NULL,
  phone           TEXT NOT NULL,
  address         TEXT NOT NULL,
  notes           TEXT NOT NULL DEFAULT '',
  payment         TEXT NOT NULL,
  payment_summary TEXT NOT NULL,
  is_paid         BOOLEAN NOT NULL DEFAULT false,
  total           NUMERIC(10,2) NOT NULL,
  status          TEXT NOT NULL DEFAULT 'Pedido enviado',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id         SERIAL PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER,
  name       TEXT NOT NULL,
  price      NUMERIC(10,2) NOT NULL,
  qty        INTEGER NOT NULL CHECK (qty > 0)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id         SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('entrada', 'saida', 'ajuste', 'venda')),
  delta      INTEGER NOT NULL,
  balance    INTEGER NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  username   TEXT NOT NULL DEFAULT '',
  order_id   INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS delivery_trips (
  id            SERIAL PRIMARY KEY,
  trip_date     DATE NOT NULL,
  started_at    TIMESTAMPTZ,
  ended_at      TIMESTAMPTZ,
  distance_km   NUMERIC(8,2) NOT NULL CHECK (distance_km >= 0),
  deliveries    INTEGER NOT NULL DEFAULT 0 CHECK (deliveries >= 0),
  source        TEXT NOT NULL DEFAULT 'gps' CHECK (source IN ('gps', 'manual')),
  fuel_price    NUMERIC(6,2) NOT NULL,
  km_per_liter  NUMERIC(6,2) NOT NULL,
  cost          NUMERIC(10,2) NOT NULL,
  notes         TEXT NOT NULL DEFAULT '',
  username      TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS delivery_trips_date_idx ON delivery_trips (trip_date DESC);
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_id);
`;

function checkPassword(password, label) {
  if (typeof password !== "string" || password.length < 8) {
    throw new Error(`${label}: a senha precisa ter pelo menos 8 caracteres.`);
  }
}

async function upsertUser(username, password, role) {
  checkPassword(password, `Usuário "${username}"`);
  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users (username, password_hash, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
    [username.trim().toLowerCase(), hash, role]
  );
}

async function init() {
  await pool.query(SCHEMA);
  // Migração aditiva: preserva os produtos já cadastrados.
  await pool.query(`
    ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS sku TEXT;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS track_stock BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_qty INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_min INTEGER NOT NULL DEFAULT 0;
    CREATE UNIQUE INDEX IF NOT EXISTS products_sku_unique ON products (sku) WHERE sku IS NOT NULL AND sku <> '';
    CREATE INDEX IF NOT EXISTS products_name_idx ON products (name);
    CREATE INDEX IF NOT EXISTS products_category_idx ON products (category);
  `);

  // Migração aditiva dos pedidos: taxa de entrega, bairro, confirmação de pagamento,
  // cancelamento e consentimento (LGPD). Pedidos antigos continuam válidos.
  await pool.query(`
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal NUMERIC(10,2);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(10,2) NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS neighborhood TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_claimed BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
    UPDATE orders SET subtotal = total WHERE subtotal IS NULL;

    -- Acesso ao pedido em outro aparelho (consulta por número + WhatsApp gera um token novo)
    CREATE TABLE IF NOT EXISTS order_access_tokens (
      token_hash TEXT PRIMARY KEY,
      order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS order_access_tokens_order_idx ON order_access_tokens (order_id, created_at);

    -- Reembolso de pedido cancelado e remoção de dados pessoais (LGPD)
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_due BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status);

    -- Histórico de ações feitas no painel
    CREATE TABLE IF NOT EXISTS audit_log (
      id         SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      username   TEXT NOT NULL DEFAULT '',
      action     TEXT NOT NULL,
      target     TEXT NOT NULL DEFAULT '',
      detail     TEXT NOT NULL DEFAULT '',
      ip         TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at DESC);

    -- Estorno de estoque quando um pedido é cancelado: novo tipo de movimentação
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'stock_movements'::regclass AND contype = 'c'
           AND pg_get_constraintdef(oid) LIKE '%estorno%'
      ) THEN
        ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_kind_check;
        ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_kind_check
          CHECK (kind IN ('entrada', 'saida', 'ajuste', 'venda', 'estorno'));
      END IF;
    END $$;
  `);

  // Configurações padrão (só inserem se ainda não existirem)
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('whatsapp', $1), ('pixKey', $2)
     ON CONFLICT (key) DO NOTHING`,
    [process.env.DEFAULT_WHATSAPP || "5583993685861", process.env.DEFAULT_PIX_KEY || "83993685861"]
  );
  // Valores iniciais do GPS de gasolina (ajustáveis no painel)
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('fuelPrice', '6.20'), ('kmPerLiter', '12'), ('vehicle', 'Moto/Carro de entrega')
     ON CONFLICT (key) DO NOTHING`
  );
  // Regras de entrega (bairros e taxas, pedido mínimo, horários): editáveis no painel
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('deliveryRules', $1)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify(Rules.DEFAULT_RULES)]
  );

  // Produtos de exemplo na primeira execução
  const { rows: prodCount } = await pool.query("SELECT count(*)::int AS n FROM products");
  if (prodCount[0].n === 0) {
    for (const [name, price, unit, emoji, category] of DEFAULT_PRODUCTS) {
      await pool.query(
        "INSERT INTO products (name, price, unit, emoji, category) VALUES ($1, $2, $3, $4, $5)",
        [name, price, unit, emoji, category]
      );
    }
  }

  // Catálogo demonstrativo ampliado: adiciona apenas SKUs que ainda não existem.
  // Assim, uma atualização do sistema não apaga nem sobrescreve produtos do supermercado.
  for (const [name, price, unit, emoji, category, brand, sku, imageUrl] of EXTRA_PRODUCTS) {
    await pool.query(
      `INSERT INTO products (name, price, unit, emoji, category, brand, sku, image_url, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
       ON CONFLICT (sku) WHERE sku IS NOT NULL AND sku <> '' DO NOTHING`,
      [name, price, unit, emoji, category, brand, sku, imageUrl]
    );
  }

  // Usuários iniciais: só criados se a tabela estiver vazia
  const { rows: userCount } = await pool.query("SELECT count(*)::int AS n FROM users");
  if (userCount[0].n === 0) {
    const adminUser = process.env.ADMIN_USER;
    const adminPass = process.env.ADMIN_PASSWORD;
    if (!adminUser || !adminPass) {
      throw new Error(
        "Nenhum usuário cadastrado. Defina ADMIN_USER e ADMIN_PASSWORD no .env para criar o primeiro acesso."
      );
    }
    await upsertUser(adminUser, adminPass, "owner");
    console.log(`Usuário dono "${adminUser.toLowerCase()}" criado.`);

    if (process.env.EMPRESA_USER && process.env.EMPRESA_PASSWORD) {
      await upsertUser(process.env.EMPRESA_USER, process.env.EMPRESA_PASSWORD, "company");
      console.log(`Usuário de atendimento "${process.env.EMPRESA_USER.toLowerCase()}" criado.`);
    }
  }
}

module.exports = { pool, init, upsertUser };
