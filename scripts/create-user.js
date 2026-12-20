"use strict";

// Uso: npm run create-user -- <usuario> <senha> <owner|company>
// Cria o usuário ou troca a senha se ele já existir.

require("dotenv").config();
const { pool, init, upsertUser } = require("../db");

async function main() {
  const [username, password, role] = process.argv.slice(2);
  if (!username || !password || !["owner", "company"].includes(role)) {
    console.log("Uso: npm run create-user -- <usuario> <senha> <owner|company>");
    console.log("  owner   = dono (vê financeiro e relatórios)");
    console.log("  company = atendimento (pedidos, catálogo, configurações)");
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error("Falta DATABASE_URL no .env.");
    process.exit(1);
  }
  await init().catch(() => {});
  await upsertUser(username, password, role);
  console.log(`Usuário "${username.toLowerCase()}" salvo com o papel "${role}".`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
