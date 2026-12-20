#!/usr/bin/env node
"use strict";

/**
 * Baixa a base pública Sri Lankan Product List e converte para CSV compatível
 * com o Paleta Delivery. Não altera o banco de dados.
 * Fonte: https://github.com/Madhushanudeshike/Sri-lankan-Product-list
 */
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = "https://raw.githubusercontent.com/Madhushanudeshike/Sri-lankan-Product-list/main/products.csv";
const OUT = path.join(__dirname, "..", "catalogo-importacao");
const MAX_PER_FILE = 5000;
const KNOWN_NON_PRODUCTS = new Set([
  "100% Juice", "Alkaline", "Artisanal", "Beans", "Beverages", "Coffee",
  "Chocolate & Malt Drinks", "Chocolate Drinks", "Concentrated Fruit Drink",
  "Cordial", "Creamer", "Energy", "Filter", "Flavored", "Flavored Tea",
  "Fruit Drinks", "Gift Purpose", "Health Base", "Health Base Tea", "Iced Coffee",
  "Iced Tea", "Instant", "Juices", "King Coconut", "Liquid Milk", "Malt",
  "Malt Drinks", "Milk Base", "Milk Foods", "Milk Powder", "Multiple Consumption",
  "Natural Mineral Water", "Nectar", "Soft Drinks", "Tea", "Water"
]);

function parseSemicolonCsv(input) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i], next = input[i + 1];
    if (ch === '"' && quoted && next === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === ";" && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && next === "\n") i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function quote(value) {
  const s = String(value ?? "");
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function isLikelyLabel(name) {
  const n = name.trim();
  if (!n || KNOWN_NON_PRODUCTS.has(n)) return true;
  // A linha composta apenas por uma marca/categoria em caixa alta, sem tamanho,
  // quantidade ou descrição, normalmente não representa um item vendável.
  if (!/[0-9]/.test(n) && n === n.toLocaleUpperCase("en") &&
      /^[A-ZÀ-Ý][A-ZÀ-Ý '&./-]{1,34}$/.test(n) && n.split(/\s+/).length <= 4) return true;
  return false;
}

function categoryFor(name) {
  const n = name.toLowerCase();
  if (/(tomat|onion|potato|carrot|lettuce|cabbage|banana|apple|grape|fruit|vegetable|garlic|ginger|cucumber|broccoli|papaya|orange|lemon|lime|pepper fresh)/.test(n)) return "Hortifruti";
  if (/(chicken|beef|pork|mutton|lamb|fish|prawn|shrimp|sausage|salami|meat|tuna|crab)/.test(n)) return "Açougue";
  if (/(milk|cheese|yogurt|butter|cream|curd|margarine|ice cream)/.test(n)) return "Frios e laticínios";
  if (/(detergent|bleach|cleaner|dishwash|laundry|fabric softener|soap|toilet cleaner|drain opener|disinfect)/.test(n)) return "Limpeza";
  if (/(water|juice|drink|cola|soda|tea|coffee|beer|nectar|cordial|energy drink)/.test(n)) return "Bebidas";
  return "Mercearia";
}

function unitFor(name) {
  const m = name.match(/(\d+(?:\.\d+)?)\s?(kg|g|mg|ml|l|pcs|pc|sachets?|bags?|units?)\b/i);
  if (!m) return "unidade";
  const unit = m[2].toLowerCase();
  return `${m[1]} ${unit}`;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  console.log("Baixando catálogo público...");
  const response = await fetch(SOURCE, { headers: { "user-agent": "Paleta-Delivery-Catalog-Importer/1.0" } });
  if (!response.ok) throw new Error(`Não foi possível baixar o catálogo (HTTP ${response.status}).`);
  const raw = await response.text();
  const rows = parseSemicolonCsv(raw);
  if (rows.length < 1000 || rows[0][0].toLowerCase() !== "id") {
    throw new Error("O arquivo recebido não parece ser o CSV esperado; nenhum arquivo de importação foi gerado.");
  }
  const headers = rows.shift();
  const idIndex = headers.indexOf("id");
  const nameIndex = headers.indexOf("product_name");
  if (idIndex < 0 || nameIndex < 0) throw new Error("Colunas id/product_name não encontradas.");

  const products = [];
  const seen = new Set();
  for (const row of rows) {
    const id = row[idIndex];
    const name = (row[nameIndex] || "").replace(/\s+/g, " ").trim();
    const key = name.toLocaleLowerCase("pt-BR");
    if (!id || !name || isLikelyLabel(name) || seen.has(key)) continue;
    seen.add(key);
    products.push([
      name, "0", unitFor(name), categoryFor(name), "", `SL-${String(id).padStart(5, "0")}`,
      "", "🛍️", "não"
    ]);
  }

  const header = ["nome","preco","unidade","categoria","marca","sku","imagem_url","emoji","ativo"];
  const files = [];
  for (let start = 0, part = 1; start < products.length; start += MAX_PER_FILE, part++) {
    const chunk = products.slice(start, start + MAX_PER_FILE);
    const content = [header, ...chunk].map(row => row.map(quote).join(";")).join("\r\n") + "\r\n";
    const filename = `paleta-catalogo-sri-lanka-parte-${part}.csv`;
    fs.writeFileSync(path.join(OUT, filename), "\ufeff" + content, "utf8");
    files.push({ filename, count: chunk.length });
  }

  const report = {
    source: "Madhushanudeshike/Sri-lankan-Product-list",
    sourceRows: rows.length,
    acceptedProducts: products.length,
    excludedRows: rows.length - products.length,
    files
  };
  fs.writeFileSync(path.join(OUT, "LEIA-ME.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`Concluído: ${products.length} produtos prováveis em ${files.length} arquivo(s).`);
  console.log("Os preços ficam em 0 e os itens inativos para evitar vendas com valores incorretos.");
  console.log(`Arquivos salvos em: ${OUT}`);
}

main().catch(err => {
  console.error("Falha ao preparar catálogo:", err.message);
  process.exitCode = 1;
});
