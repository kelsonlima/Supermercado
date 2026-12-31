"use strict";

const admin = require("firebase-admin");
const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ID = "supermercado-paleta";
const COLLECTION = "products";
const EXPECTED_ROWS = 5139;
const EXPECTED_ACTIVE = 4707;
const EXPECTED_INACTIVE = 432;
const PRODUCT_ID_BASE = 1000000000;
const BATCH_SIZE = 450;

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
    } else if (char === '"' && value.length === 0) {
      quoted = true;
    } else if (char === ";") {
      row.push(value);
      value = "";
    } else if (char === "\n") {
      row.push(value.replace(/\r$/, ""));
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      value = "";
    } else {
      value += char;
    }
  }

  if (quoted) throw new Error("CSV inválido: aspas sem fechamento.");
  if (value.length > 0 || row.length > 0) {
    row.push(value.replace(/\r$/, ""));
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function normalizeHeader(value) {
  return String(value || "")
    .replace(/^\uFEFF/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function parsePrice(value, rowNumber) {
  const text = String(value || "").trim();
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : text;
  const price = Number(normalized);
  if (!Number.isFinite(price) || price < 0) throw new Error(`Preço inválido na linha ${rowNumber}.`);
  return price;
}

function readProducts(csvPath, publicDir) {
  const rows = parseCsv(fs.readFileSync(csvPath, "utf8"));
  if (rows.length < 2) throw new Error("A planilha não contém produtos.");

  const headerIndexes = new Map(rows[0].map((header, index) => [normalizeHeader(header), index]));
  const get = (row, name) => {
    const index = headerIndexes.get(name);
    if (index === undefined) throw new Error(`Coluna obrigatória ausente: ${name}.`);
    return row[index] || "";
  };
  const seenSkus = new Set();

  const products = rows.slice(1).map((row, index) => {
    const rowNumber = index + 2;
    const name = get(row, "nome");
    const unit = get(row, "unidade");
    const category = get(row, "categoria");
    const sku = get(row, "sku");
    const imageUrl = get(row, "imagem_url");
    const activeText = normalizeHeader(get(row, "ativo"));
    if (!name.trim() || !unit.trim() || !category.trim() || !sku.trim()) {
      throw new Error(`Nome, unidade, categoria ou SKU ausente na linha ${rowNumber}.`);
    }

    const skuKey = sku.trim().toLowerCase();
    if (seenSkus.has(skuKey)) throw new Error(`SKU repetido na planilha: ${sku}.`);
    seenSkus.add(skuKey);

    if (!/^\/images\/produtos\/[^/]+\.webp$/i.test(imageUrl)) {
      throw new Error(`Caminho de imagem inválido na linha ${rowNumber}.`);
    }
    const imagePath = path.join(publicDir, imageUrl.replace(/^\/+/, "").split("/").join(path.sep));
    if (!fs.existsSync(imagePath)) throw new Error(`Imagem ausente na linha ${rowNumber}: ${imageUrl}.`);

    const active = ["sim", "true", "1", "ativo"].includes(activeText);
    return {
      id: PRODUCT_ID_BASE + rowNumber - 1,
      name,
      price: parsePrice(get(row, "preco"), rowNumber),
      unit,
      category,
      brand: get(row, "marca"),
      sku,
      imageUrl,
      emoji: get(row, "emoji") || "🛍️",
      active
    };
  });

  const activeCount = products.filter((product) => product.active).length;
  if (products.length !== EXPECTED_ROWS || activeCount !== EXPECTED_ACTIVE || products.length - activeCount !== EXPECTED_INACTIVE) {
    throw new Error(`Contagem do catálogo mudou: ${products.length} total, ${activeCount} ativos e ${products.length - activeCount} inativos.`);
  }
  return products;
}

function matchesProduct(existing, expected) {
  return ["id", "name", "price", "unit", "category", "brand", "sku", "imageUrl", "emoji", "active"]
    .every((field) => existing[field] === expected[field]);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const csvPath = path.join(root, "products-import.csv");
  const products = readProducts(csvPath, path.join(root, "public"));
  const dryRun = process.argv.includes("--dry-run");
  const app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: PROJECT_ID
  });

  try {
    const collection = admin.firestore(app).collection(COLLECTION);
    const existingSnapshot = await collection.get();
    const expectedById = new Map(products.map((product) => [String(product.id), product]));
    const existingById = new Map();

    for (const doc of existingSnapshot.docs) {
      const expected = expectedById.get(doc.id);
      if (!expected) throw new Error(`A coleção ${COLLECTION} já contém um documento fora do catálogo aprovado (${doc.id}); nada foi gravado.`);
      if (!matchesProduct(doc.data(), expected)) {
        throw new Error(`O documento ${doc.id} não corresponde à planilha; nada foi sobrescrito.`);
      }
      existingById.set(doc.id, true);
    }

    const missing = products.filter((product) => !existingById.has(String(product.id)));
    if (dryRun) {
      console.log(`Validação concluída: ${products.length} produtos, ${existingById.size} já conferidos, ${missing.length} prontos para gravar.`);
      return;
    }

    for (let start = 0; start < missing.length; start += BATCH_SIZE) {
      const batch = admin.firestore(app).batch();
      for (const product of missing.slice(start, start + BATCH_SIZE)) {
        batch.create(collection.doc(String(product.id)), product);
      }
      await batch.commit();
      console.log(`Lote ${Math.floor(start / BATCH_SIZE) + 1}: ${Math.min(start + BATCH_SIZE, missing.length)} de ${missing.length}.`);
    }

    const verified = await collection.get();
    const activeCount = verified.docs.filter((doc) => doc.get("active") === true).length;
    const inactiveCount = verified.size - activeCount;
    if (verified.size !== EXPECTED_ROWS || activeCount !== EXPECTED_ACTIVE || inactiveCount !== EXPECTED_INACTIVE) {
      throw new Error(`Verificação falhou: ${verified.size} total, ${activeCount} ativos e ${inactiveCount} inativos.`);
    }
    console.log(`Firestore verificado: ${verified.size} produtos (${activeCount} ativos, ${inactiveCount} inativos).`);
  } finally {
    await app.delete();
  }
}

main().catch((error) => {
  console.error(`Importação interrompida: ${error.message}`);
  process.exitCode = 1;
});
