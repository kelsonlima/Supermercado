"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");
const imageDir = path.join(publicDir, "images", "produtos");
const archives = [
  "product-images-1.tar.gz",
  "product-images-2.tar.gz",
  "product-images-3.tar.gz",
  "product-images-4.tar.gz",
  "product-images-5.tar.gz",
  "product-images-6.tar.gz"
];

for (const name of archives) {
  const archive = path.join(root, name);
  if (!fs.existsSync(archive)) throw new Error(`Arquivo de imagens ausente: ${name}`);

  const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);
  if (entries.some((entry) => !/^images\/produtos\/[^/]+\.webp$/i.test(entry))) {
    throw new Error(`O arquivo ${name} contém caminhos de imagem inesperados.`);
  }

  execFileSync("tar", ["-xzf", archive, "-C", publicDir], { stdio: "inherit" });
}

const imageCount = fs.readdirSync(imageDir).filter((name) => /\.webp$/i.test(name)).length;
if (imageCount !== 5139) throw new Error(`Esperadas 5.139 imagens WebP; encontradas ${imageCount}.`);
console.log(`Imagens de produtos preparadas: ${imageCount}.`);
