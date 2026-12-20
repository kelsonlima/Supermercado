"use strict";
// Confere a sintaxe de todos os arquivos .js do projeto (sem instalar nada): npm run check
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const skip = new Set(["node_modules", ".git", "catalogo-importacao"]);
const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".js")) files.push(full);
  }
})(root);

let bad = 0;
for (const file of files) {
  const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (r.status !== 0) {
    bad += 1;
    console.error(`ERRO em ${path.relative(root, file)}\n${r.stderr}`);
  }
}
console.log(`${files.length - bad}/${files.length} arquivos .js com sintaxe válida.`);
process.exit(bad ? 1 : 0);
