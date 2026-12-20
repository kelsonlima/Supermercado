/*
 * Regras de negócio compartilhadas entre a loja (navegador) e o servidor (Node).
 * Um único arquivo = o cliente nunca mostra um valor diferente do que o servidor cobra.
 * Sem dependências: funciona com <script src="rules.js"> e com require("./public/rules.js").
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PaletaRules = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TZ = "America/Fortaleza";
  const ORDER_STEPS = ["Pedido enviado", "Preparando produtos", "A caminho (Delivery)", "Entregue"];
  const CANCELLED = "Cancelado";
  const ALL_STATUSES = [...ORDER_STEPS, CANCELLED];

  const DEFAULT_RULES = Object.freeze({
    zones: [], // [{ name, fee }] — vazio = atende qualquer endereço, sem taxa
    minOrder: 0, // pedido mínimo (soma dos produtos), em reais; 0 = sem mínimo
    freeAbove: 0, // frete grátis a partir deste valor em produtos; 0 = desligado
    hours: [
      { from: "08:00", to: "11:30" },
      { from: "14:00", to: "16:30" }
    ],
    acceptOutsideHours: true // true = aceita pedido fora do horário (atende na abertura)
  });

  /* ---------- números e dinheiro (sempre em centavos para não errar arredondamento) ---------- */

  function toCents(value) {
    const n = typeof value === "string" ? Number(value.replace(",", ".")) : Number(value);
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 100);
  }

  function formatBRL(cents) {
    return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  /* ---------- horário ---------- */

  function parseHM(text) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || "").trim());
    if (!m) return NaN;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 24 || min > 59 || (h === 24 && min > 0)) return NaN;
    return h * 60 + min;
  }

  function padHM(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }

  // "08:00" -> "8h", "11:30" -> "11h30"
  function speakHM(text) {
    const total = parseHM(text);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
  }

  function describeHours(hours) {
    if (!hours.length) return "sem horário definido";
    return hours.map((w) => `${speakHM(w.from)} às ${speakHM(w.to)}`).join(" e ");
  }

  // Minutos desde meia-noite no fuso da loja (independe do relógio/fuso do aparelho)
  function minutesNow(date, timeZone) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone || TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date || new Date());
    const h = Number(parts.find((p) => p.type === "hour").value);
    const m = Number(parts.find((p) => p.type === "minute").value);
    return h * 60 + m;
  }

  function isOpenAt(hours, minutes) {
    return hours.some((w) => minutes >= parseHM(w.from) && minutes < parseHM(w.to));
  }

  // Texto do próximo horário de abertura ("às 14h", "às 8h de amanhã"); "" se não houver horários
  function nextOpening(hours, minutes) {
    if (!hours.length) return "";
    const starts = hours.map((w) => parseHM(w.from)).sort((a, b) => a - b);
    const today = starts.find((s) => s > minutes);
    if (today !== undefined) return `às ${speakHM(padHM(today))}`;
    return `às ${speakHM(padHM(starts[0]))} de amanhã`;
  }

  /* ---------- configuração de entrega ---------- */

  function fail(message) {
    const err = new Error(message);
    err.isRulesError = true;
    throw err;
  }

  /**
   * Converte a configuração salva (ou digitada no painel) em um objeto seguro.
   * strict = true: lança erro com mensagem clara quando algo é inválido (usado ao salvar).
   * strict = false: ignora o que estiver quebrado e usa o padrão (usado ao ler do banco).
   */
  function normalizeRules(raw, { strict = false } = {}) {
    const src = raw && typeof raw === "object" ? raw : {};
    const out = {
      zones: [],
      minOrder: 0,
      freeAbove: 0,
      hours: DEFAULT_RULES.hours.map((w) => ({ ...w })),
      acceptOutsideHours: DEFAULT_RULES.acceptOutsideHours
    };

    if (Array.isArray(src.zones)) {
      const seen = new Set();
      for (const z of src.zones) {
        const name = String((z && z.name) || "").trim().replace(/\s+/g, " ");
        const fee = toCents(z && z.fee === "" ? 0 : z && z.fee);
        if (!name) continue;
        if (name.length > 60) { if (strict) fail(`Nome de bairro muito longo: "${name.slice(0, 20)}…".`); continue; }
        if (!Number.isFinite(fee) || fee < 0 || fee > 100000) {
          if (strict) fail(`Taxa inválida no bairro "${name}".`);
          continue;
        }
        const key = name.toLowerCase();
        if (seen.has(key)) { if (strict) fail(`Bairro repetido: "${name}".`); continue; }
        seen.add(key);
        out.zones.push({ name, fee: fee / 100 });
      }
      if (out.zones.length > 200) {
        if (strict) fail("Máximo de 200 bairros.");
        out.zones.length = 200;
      }
    }

    for (const key of ["minOrder", "freeAbove"]) {
      if (src[key] === undefined || src[key] === null || src[key] === "") continue;
      const cents = toCents(src[key]);
      if (!Number.isFinite(cents) || cents < 0 || cents > 10000000) {
        if (strict) fail(key === "minOrder" ? "Pedido mínimo inválido." : "Valor do frete grátis inválido.");
        continue;
      }
      out[key] = cents / 100;
    }

    if (Array.isArray(src.hours)) {
      const windows = [];
      for (const w of src.hours) {
        const from = parseHM(w && w.from);
        const to = parseHM(w && w.to);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
          if (strict) fail("Horário inválido. Use o formato 08:00-11:30 (o fim precisa ser depois do início).");
          windows.length = 0;
          windows.push(...DEFAULT_RULES.hours);
          break;
        }
        windows.push({ from: padHM(from), to: padHM(to) });
      }
      windows.sort((a, b) => parseHM(a.from) - parseHM(b.from));
      for (let i = 1; i < windows.length; i++) {
        if (parseHM(windows[i].from) < parseHM(windows[i - 1].to)) {
          if (strict) fail("Os horários de entrega não podem se sobrepor.");
          windows.length = 0;
          windows.push(...DEFAULT_RULES.hours);
          break;
        }
      }
      if (strict && !windows.length) fail("Informe pelo menos um horário de entrega.");
      out.hours = windows;
    }

    if (typeof src.acceptOutsideHours === "boolean") out.acceptOutsideHours = src.acceptOutsideHours;
    return out;
  }

  function findZone(rules, zoneName) {
    const wanted = String(zoneName || "").trim().toLowerCase();
    return rules.zones.find((z) => z.name.toLowerCase() === wanted) || null;
  }

  /**
   * Calcula o que o cliente paga. Retorna { ok: true, subtotalCents, feeCents, totalCents, freeShipping, zone }
   * ou { ok: false, error } com a mensagem pronta para mostrar ao cliente.
   */
  function calcTotals(subtotalCents, rules, zoneName) {
    if (!Number.isInteger(subtotalCents) || subtotalCents <= 0) return { ok: false, error: "Seu carrinho está vazio." };

    let zone = null;
    if (rules.zones.length) {
      if (!String(zoneName || "").trim()) return { ok: false, error: "Escolha o bairro da entrega." };
      zone = findZone(rules, zoneName);
      if (!zone) return { ok: false, error: "Ainda não entregamos nesse bairro. Escolha um da lista." };
    }

    const minCents = Math.round(rules.minOrder * 100);
    if (minCents > 0 && subtotalCents < minCents) {
      return {
        ok: false,
        error: `Pedido mínimo de ${formatBRL(minCents)} em produtos. Faltam ${formatBRL(minCents - subtotalCents)}.`
      };
    }

    const freeCents = Math.round(rules.freeAbove * 100);
    const freeShipping = !!zone && freeCents > 0 && subtotalCents >= freeCents;
    const feeCents = zone && !freeShipping ? Math.round(zone.fee * 100) : 0;
    return { ok: true, subtotalCents, feeCents, totalCents: subtotalCents + feeCents, freeShipping, zone };
  }

  /* ---------- pagamento ---------- */

  const PAYMENTS = ["Pix", "Cartão", "Dinheiro físico"];
  const CARD_TYPES = [
    "Cartão de Débito (maquininha na entrega)",
    "Cartão de Crédito (maquininha na entrega)"
  ];

  /**
   * O cliente só DECLARA que pagou. Nunca marcamos como pago aqui:
   * quem confirma é a equipe, olhando o extrato do banco.
   * Retorna { payment, claimed, summary } ou lança erro de regra.
   */
  function resolvePayment(body, totalCents) {
    const payment = typeof body.payment === "string" ? body.payment : "";
    if (!PAYMENTS.includes(payment)) fail("Forma de pagamento inválida.");

    if (payment === "Pix") {
      const claimed = body.pixPaid === true;
      return { payment, claimed, summary: claimed ? "Pix (cliente diz que já pagou — conferir)" : "Pix (Pagar na entrega)" };
    }
    if (payment === "Cartão") {
      const cardType = CARD_TYPES.includes(body.cardType) ? body.cardType : "Cartão";
      const claimed = body.cardAlreadyPaid === true;
      return { payment, claimed, summary: claimed ? `${cardType} — cliente diz que já pagou (conferir)` : cardType };
    }
    const change = Number(body.cashChange);
    const needsChange = Number.isFinite(change) && Math.round(change * 100) > totalCents;
    return {
      payment,
      claimed: false,
      summary: needsChange ? `Dinheiro físico (Troco para ${formatBRL(Math.round(change * 100))})` : "Dinheiro físico (Sem troco)"
    };
  }

  /* ---------- telefone ---------- */

  function phoneDigits(value) {
    return String(value == null ? "" : value).replace(/\D/g, "");
  }

  // Chave de comparação: últimos 9 dígitos (ignora DDI 55, zero à esquerda e formatação)
  function phoneKey(value) {
    const d = phoneDigits(value);
    return d.length >= 8 ? d.slice(-9) : "";
  }

  function whatsappNumber(value, fallback) {
    const d = phoneDigits(value);
    if (d.length < 10) return fallback || "";
    return d.startsWith("55") && d.length >= 12 ? d : `55${d}`;
  }

  /* ---------- mensagens de aviso ao cliente (WhatsApp) ---------- */

  function customerMessage(order, status, storeName) {
    const store = storeName || "SUPERMERCADO PALETA";
    const id = String(order.id).slice(-6);
    const money = (n) => formatBRL(Math.round(Number(n) * 100));
    const head = `*${store}*`;
    switch (status) {
      case "Preparando produtos":
        return `${head}\n\nOlá, *${order.name}*! Recebemos o pedido #${id} e já estamos separando os seus produtos. Avisamos quando o entregador sair. 🛒`;
      case "A caminho (Delivery)":
        return `🛵 ${head} — DELIVERY A CAMINHO!\n\nOlá, *${order.name}*! Seus produtos já foram separados e o entregador acabou de sair para:\n📍 ${order.address}\n\n*Pagamento:* ${order.paymentSummary} (${money(order.total)})`;
      case "Entregue":
        return `${head}\n\nOlá, *${order.name}*! O pedido #${id} foi entregue. Obrigado pela preferência! 💛`;
      case CANCELLED:
        return `${head}\n\nOlá, *${order.name}*. Infelizmente o pedido #${id} foi cancelado${order.cancelReason ? `: ${order.cancelReason}` : "."}\nSe já fez algum pagamento, devolveremos o valor. Qualquer dúvida, é só responder esta mensagem.`;
      default:
        return `${head}\n\nOlá, *${order.name}*! Recebemos o pedido #${id} (${money(order.total)}).`;
    }
  }

  return {
    TZ,
    ORDER_STEPS,
    CANCELLED,
    ALL_STATUSES,
    PAYMENTS,
    CARD_TYPES,
    DEFAULT_RULES,
    toCents,
    formatBRL,
    parseHM,
    padHM,
    speakHM,
    describeHours,
    minutesNow,
    isOpenAt,
    nextOpening,
    normalizeRules,
    findZone,
    calcTotals,
    resolvePayment,
    phoneDigits,
    phoneKey,
    whatsappNumber,
    customerMessage
  };
});
