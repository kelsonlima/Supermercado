"use strict";

// Relatórios em SQL, alertas, exportações CSV, reembolso, LGPD e histórico.
// Montado pelo server.js depois que as rotas principais e a autenticação existem.

const ORDER_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function csvText(value) {
  let s = value == null ? "" : String(value).replace(/\r?\n/g, " ");
  // Proteção contra "injeção de fórmula" ao abrir no Excel/Sheets
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvNum(value) {
  return Number(value || 0).toFixed(2).replace(".", ",");
}
function csvFile(rows) {
  return "\uFEFF" + rows.map((r) => r.join(";")).join("\r\n") + "\r\n";
}

function mount(app, ctx) {
  const { pool, staff, ownerOnly, wrap, HttpError, parseId, Rules, TZ, audit } = ctx;
  const { CANCELLED } = Rules;

  function dateParam(value, label) {
    if (value === undefined || value === "") return null;
    if (!ORDER_DATE_RE.test(String(value)) || Number.isNaN(Date.parse(value))) {
      throw new HttpError(400, `${label} inválida. Use AAAA-MM-DD.`);
    }
    return String(value);
  }

  /* ---------- Relatórios (todo o histórico, direto no banco) ---------- */

  app.get(
    "/api/admin/reports/summary",
    staff,
    wrap(async (req, res) => {
      const { rows } = await pool.query(
        `SELECT
           count(*) FILTER (WHERE status <> $1)::int                                   AS count,
           COALESCE(sum(total) FILTER (WHERE status <> $1), 0)                          AS total,
           COALESCE(sum(total) FILTER (WHERE status <> $1 AND is_paid), 0)              AS paid_total,
           COALESCE(sum(delivery_fee) FILTER (WHERE status <> $1), 0)                   AS delivery_fees,
           count(*) FILTER (WHERE status = $1)::int                                     AS cancelled_count,
           COALESCE(sum(total) FILTER (WHERE status = $1), 0)                           AS cancelled_total
         FROM orders`,
        [CANCELLED]
      );
      const r = rows[0];
      const { rows: methods } = await pool.query(
        `SELECT CASE WHEN payment IN ('Pix', 'Cartão') THEN payment ELSE 'Dinheiro físico' END AS method,
                count(*)::int AS count, COALESCE(sum(total), 0) AS total
           FROM orders WHERE status <> $1 GROUP BY 1`,
        [CANCELLED]
      );
      const byMethod = {
        Pix: { count: 0, total: 0 },
        "Cartão": { count: 0, total: 0 },
        "Dinheiro físico": { count: 0, total: 0 }
      };
      for (const m of methods) byMethod[m.method] = { count: m.count, total: Number(m.total) };
      const { rows: top } = await pool.query(
        `SELECT oi.name, sum(oi.qty)::int AS qty, sum(oi.qty * oi.price) AS revenue
           FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.status <> $1
          GROUP BY oi.name ORDER BY revenue DESC, oi.name LIMIT 50`,
        [CANCELLED]
      );
      const total = Number(r.total);
      const paidTotal = Number(r.paid_total);
      res.set("Cache-Control", "no-store");
      res.json({
        count: r.count,
        total,
        paidTotal,
        pendingDeliveryTotal: Math.round((total - paidTotal) * 100) / 100,
        avgTicket: r.count ? total / r.count : 0,
        deliveryFees: Number(r.delivery_fees),
        cancelledCount: r.cancelled_count,
        cancelledTotal: Number(r.cancelled_total),
        byMethod,
        topProducts: top.map((t) => ({ name: t.name, qty: t.qty, revenue: Number(t.revenue) }))
      });
    })
  );

  /* ---------- Alertas do painel ---------- */

  app.get(
    "/api/admin/alerts",
    staff,
    wrap(async (req, res) => {
      const { rows: low } = await pool.query(
        `SELECT id, name, stock_qty, stock_min FROM products
          WHERE track_stock = true AND active = true AND stock_qty <= stock_min
          ORDER BY stock_qty, name LIMIT 50`
      );
      const { rows } = await pool.query(
        `SELECT
           count(*) FILTER (WHERE status = 'Pedido enviado')::int                                  AS new_orders,
           count(*) FILTER (WHERE payment_claimed AND NOT is_paid AND status <> $1)::int            AS payments_to_check,
           count(*) FILTER (WHERE refund_due AND refunded_at IS NULL)::int                          AS pending_refunds
         FROM orders`,
        [CANCELLED]
      );
      res.set("Cache-Control", "no-store");
      res.json({
        lowStock: low.map((p) => ({ id: p.id, name: p.name, qty: Number(p.stock_qty), min: Number(p.stock_min) })),
        newOrders: rows[0].new_orders,
        paymentsToCheck: rows[0].payments_to_check,
        pendingRefunds: rows[0].pending_refunds
      });
    })
  );

  /* ---------- Exportações CSV ---------- */

  app.get(
    "/api/admin/export/orders.csv",
    staff,
    wrap(async (req, res) => {
      const from = dateParam(req.query.from, "Data inicial");
      const to = dateParam(req.query.to, "Data final");
      const params = [TZ];
      const where = [];
      if (from) { params.push(from); where.push(`(o.created_at AT TIME ZONE $1)::date >= $${params.length}::date`); }
      if (to) { params.push(to); where.push(`(o.created_at AT TIME ZONE $1)::date <= $${params.length}::date`); }
      const { rows } = await pool.query(
        `SELECT o.*,
                to_char(o.created_at AT TIME ZONE $1, 'DD/MM/YYYY') AS d,
                to_char(o.created_at AT TIME ZONE $1, 'HH24:MI')    AS t,
                (SELECT string_agg(i.qty || 'x ' || i.name, ' | ' ORDER BY i.id) FROM order_items i WHERE i.order_id = o.id) AS items
           FROM orders o ${where.length ? "WHERE " + where.join(" AND ") : ""}
          ORDER BY o.created_at, o.id LIMIT 50000`,
        params
      );
      const out = [[
        "Pedido", "Data", "Hora", "Cliente", "WhatsApp", "Endereço", "Bairro", "Itens", "Subtotal",
        "Taxa de entrega", "Total", "Pagamento", "Pago", "Status", "Motivo do cancelamento", "Reembolso"
      ]];
      for (const o of rows) {
        out.push([
          o.id, o.d, o.t, csvText(o.name), csvText(o.phone), csvText(o.address), csvText(o.neighborhood),
          csvText(o.items), csvNum(o.subtotal == null ? o.total : o.subtotal), csvNum(o.delivery_fee), csvNum(o.total),
          csvText(o.payment_summary || o.payment), o.is_paid ? "Sim" : "Não", csvText(o.status), csvText(o.cancel_reason),
          o.refund_due ? (o.refunded_at ? "Devolvido" : "A devolver") : ""
        ]);
      }
      await audit(req, "exportar.pedidos", `${from || "início"} a ${to || "hoje"}`, `${rows.length} pedido(s)`);
      res.set("Content-Type", "text/csv; charset=utf-8");
      res.set("Content-Disposition", 'attachment; filename="pedidos-paleta.csv"');
      res.set("Cache-Control", "no-store");
      res.send(csvFile(out));
    })
  );

  app.get(
    "/api/admin/export/products.csv",
    staff,
    wrap(async (req, res) => {
      const { rows } = await pool.query("SELECT * FROM products ORDER BY name, id");
      const out = [["Código/SKU", "Nome", "Preço", "Unidade", "Categoria", "Marca", "Ativo", "Controla estoque", "Estoque", "Estoque mínimo", "Foto (URL)"]];
      for (const p of rows) {
        out.push([
          csvText(p.sku), csvText(p.name), csvNum(p.price), csvText(p.unit), csvText(p.category), csvText(p.brand),
          p.active ? "Sim" : "Não", p.track_stock ? "Sim" : "Não", p.stock_qty, p.stock_min, csvText(p.image_url)
        ]);
      }
      await audit(req, "exportar.produtos", "", `${rows.length} produto(s)`);
      res.set("Content-Type", "text/csv; charset=utf-8");
      res.set("Content-Disposition", 'attachment; filename="produtos-paleta.csv"');
      res.set("Cache-Control", "no-store");
      res.send(csvFile(out));
    })
  );

  /* ---------- Reembolso de pedido cancelado ---------- */

  app.patch(
    "/api/admin/orders/:id/refund",
    staff,
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const refunded = req.body && req.body.refunded === true;
      const { rowCount } = await pool.query(
        `UPDATE orders SET refunded_at = CASE WHEN $1::boolean THEN now() ELSE NULL END
          WHERE id = $2 AND refund_due = true`,
        [refunded, id]
      );
      if (!rowCount) {
        const { rows } = await pool.query("SELECT 1 FROM orders WHERE id = $1", [id]);
        if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
        throw new HttpError(409, "Este pedido não tem devolução pendente.");
      }
      await audit(req, refunded ? "pedido.reembolso" : "pedido.reembolso_desfeito", `#${id}`);
      const [order] = await ctx.loadOrders("WHERE id = $1", [id], 1);
      res.json(order);
    })
  );

  /* ---------- LGPD: anonimizar dados pessoais ---------- */

  async function anonymizeWhere(clientOrPool, whereSql, params) {
    const { rows } = await clientOrPool.query(
      `UPDATE orders SET name = 'Cliente removido', phone = '', address = '', notes = '', anonymized_at = now()
        WHERE anonymized_at IS NULL AND status IN ('Entregue', $1) AND ${whereSql}
        RETURNING id`,
      [CANCELLED, ...params]
    );
    if (rows.length) {
      await clientOrPool.query("DELETE FROM order_access_tokens WHERE order_id = ANY($1::int[])", [rows.map((r) => r.id)]);
    }
    return rows.length;
  }

  app.post(
    "/api/admin/orders/:id/anonymize",
    ownerOnly,
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const n = await anonymizeWhere(pool, "id = $2", [id]);
      if (!n) {
        const { rows } = await pool.query("SELECT status, anonymized_at FROM orders WHERE id = $1", [id]);
        if (!rows[0]) throw new HttpError(404, "Pedido não encontrado.");
        if (rows[0].anonymized_at) throw new HttpError(409, "Os dados deste pedido já foram removidos.");
        throw new HttpError(409, "Só dá para remover os dados de pedidos entregues ou cancelados.");
      }
      await audit(req, "lgpd.anonimizar", `#${id}`);
      const [order] = await ctx.loadOrders("WHERE id = $1", [id], 1);
      res.json(order);
    })
  );

  async function runRetention() {
    const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'retentionMonths'");
    const months = Number(rows[0] && rows[0].value);
    if (!Number.isInteger(months) || months < 6) return 0;
    const n = await anonymizeWhere(pool, "created_at < now() - make_interval(months => $2::int)", [months]);
    if (n) await audit(null, "lgpd.retencao", "", `${n} pedido(s) com mais de ${months} meses`, "sistema");
    return n;
  }

  app.get(
    "/api/admin/privacy",
    ownerOnly,
    wrap(async (req, res) => {
      const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'retentionMonths'");
      res.set("Cache-Control", "no-store");
      res.json({ retentionMonths: Number(rows[0] && rows[0].value) || 0 });
    })
  );

  app.put(
    "/api/admin/privacy",
    ownerOnly,
    wrap(async (req, res) => {
      const months = Number(req.body && req.body.retentionMonths);
      if (!Number.isInteger(months) || (months !== 0 && (months < 6 || months > 120))) {
        throw new HttpError(400, "Informe 0 (desligado) ou um prazo de 6 a 120 meses.");
      }
      await pool.query(
        `INSERT INTO settings (key, value) VALUES ('retentionMonths', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [String(months)]
      );
      await audit(req, "lgpd.prazo", "", months ? `${months} meses` : "desligado");
      res.json({ retentionMonths: months });
    })
  );

  /* ---------- Histórico de ações ---------- */

  app.get(
    "/api/admin/audit",
    ownerOnly,
    wrap(async (req, res) => {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
      const { rows } = await pool.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT $1", [limit]);
      res.set("Cache-Control", "no-store");
      res.json(
        rows.map((r) => ({
          id: r.id,
          date: new Date(r.created_at).toLocaleString("pt-BR", { timeZone: TZ }),
          username: r.username,
          action: r.action,
          target: r.target,
          detail: r.detail
        }))
      );
    })
  );

  return { runRetention };
}

module.exports = { mount, csvText, csvNum };
