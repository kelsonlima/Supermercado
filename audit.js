"use strict";

// Histórico de ações do painel. Nunca derruba a requisição: se o registro falhar, só avisa no log.
function makeAudit(pool) {
  return async function audit(req, action, target = "", detail = "", usernameOverride = "") {
    try {
      const username = usernameOverride || (req && req.user && req.user.username) || "";
      const ip = (req && req.ip) || "";
      await pool.query(
        "INSERT INTO audit_log (username, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5)",
        [String(username).slice(0, 60), String(action).slice(0, 60), String(target).slice(0, 120), String(detail).slice(0, 400), String(ip).slice(0, 64)]
      );
    } catch (err) {
      console.error("Falha ao registrar no histórico:", err.message);
    }
  };
}

module.exports = { makeAudit };
