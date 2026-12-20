"use strict";

// Cria ou atualiza o administrador definido no arquivo .env.
// Execute: npm run configurar-admin
require("dotenv").config();
const { pool, init, upsertUser } = require("../db");

async function main() {
  const username = process.env.ADMIN_USER || "admin";
  const password = process.env.ADMIN_PASSWORD;
  if (!process.env.DATABASE_URL) {
    throw new Error("Falta DATABASE_URL no .env. Configure a conexão com o PostgreSQL.");
  }
  if (!password || password.length < 8) {
    throw new Error("Defina ADMIN_PASSWORD no .env (mínimo de 8 caracteres).");
  }

  // Cria tabelas e dados iniciais, se necessário. Em banco já utilizado, preserva os dados.
  await init();
  // Garante que o login informado esteja atualizado mesmo se já houver outros usuários.
  await upsertUser(username, password, "owner");
  console.log(`Acesso administrativo "${username.toLowerCase()}" configurado com sucesso.`);
}

main()
  .catch((err) => {
    console.error("Não foi possível configurar o administrador:", err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
