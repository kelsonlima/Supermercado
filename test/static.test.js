"use strict";
// Confere que os arquivos da loja estão ligados corretamente (sem navegador e sem banco).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pub = path.join(__dirname, "..", "public");
const html = fs.readFileSync(path.join(pub, "index.html"), "utf8");

test("rules.js carrega antes do app.js", () => {
  const rules = html.indexOf('src="rules.js"');
  const app = html.indexOf('src="app.js"');
  assert.ok(rules > -1 && app > -1 && rules < app);
});

test("arquivos referenciados no <head> existem", () => {
  for (const ref of ["favicon.svg", "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png", "privacidade.html", "style.css"]) {
    assert.ok(html.includes(ref), `index.html deveria citar ${ref}`);
    assert.ok(fs.existsSync(path.join(pub, ref)), `${ref} não existe em public/`);
  }
});

test("manifest é JSON válido e aponta para ícones que existem", () => {
  const m = JSON.parse(fs.readFileSync(path.join(pub, "manifest.webmanifest"), "utf8"));
  assert.equal(m.lang, "pt-BR");
  for (const icon of m.icons) assert.ok(fs.existsSync(path.join(pub, icon.src)), icon.src);
});

test("todo id lido direto pelo app.js existe no index.html (ou é criado dinamicamente na lista abaixo)", () => {
  const app = fs.readFileSync(path.join(pub, "app.js"), "utf8");
  // ids criados por JavaScript depois que a página abre (formulários do painel etc.)
  const dynamic = new Set(
    [...app.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map((m) => m[1])
  );
  // lidos só quando existem (o código confere null) ou criados pelo próprio JS
  const optional = new Set(["openCartNav", "status-btn-style"]);
  const missing = [];
  for (const m of app.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)) {
    if (!html.includes(`id="${m[1]}"`) && !dynamic.has(m[1]) && !optional.has(m[1])) missing.push(m[1]);
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("não sobrou senha escrita nos arquivos de documentação e exemplo", () => {
  const root = path.join(__dirname, "..");
  for (const f of ["README.md", ".env.example", "ACESSO-ADMINISTRADOR.txt", "scripts/setup-admin.js"]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    assert.ok(!/Paleta18[0-9]{2}/.test(fs.readFileSync(p, "utf8")), `${f} ainda contém a senha antiga`);
  }
});
