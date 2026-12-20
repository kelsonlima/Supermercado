"use strict";

const fs = require("node:fs");
const path = require("node:path");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
const PRODUCTS_FILE = path.join(__dirname, "..", "importacao", "produtos-10mil-prontos-para-importar.json");
const products = JSON.parse(fs.readFileSync(PRODUCTS_FILE, "utf8"));
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp"
};

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

function mockProducts() {
  return products.map((product) => ({
    id: Number(product.id),
    name: product.nome,
    price: Number(product.preco),
    unit: product.unidade,
    emoji: product.emoji,
    category: product.categoria,
    brand: product.marca || "",
    sku: product.sku || "",
    imageUrl: product.imagem_url || "",
    active: true
  }));
}

function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(res, 403, { error: "Caminho inválido." });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendJson(res, 404, { error: "Arquivo não encontrado." });
    return;
  }

  if (!stat.isFile()) {
    sendJson(res, 404, { error: "Arquivo não encontrado." });
    return;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream");
  res.setHeader("Cache-Control", "no-cache");
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

module.exports = (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;

  if (pathname === "/api/products") {
    sendJson(res, 200, mockProducts());
    return;
  }

  if (pathname === "/api/settings") {
    sendJson(res, 200, {
      whatsapp: "",
      pixKey: "",
      rules: {}
    });
    return;
  }

  serveStatic(req, res, pathname);
};
