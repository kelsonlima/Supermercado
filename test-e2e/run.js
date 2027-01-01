const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
// Teste de tela (navegador de verdade + API simulada). Não faz parte do "npm test".
// Precisa do Playwright:  npm i -D playwright && npx playwright install chromium
// Rodar:                  npm run test:e2e
const fs = require("fs");
const PUB = path.resolve(process.argv[2] || path.join(__dirname, "..", "public"));
const OUT = path.join(__dirname, "out"); // capturas de tela (ignoradas pelo git)
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); if (!c) fails++; };
const nb = (t) => String(t).replace(/\u00a0/g, " ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const srv = spawn("node", [path.join(__dirname, "mock-server.js")], { env: { ...process.env, PUB, PORT: "4010" }, stdio: "inherit" });
  await sleep(600);
  const browser = await chromium.launch();
  const base = "http://localhost:4010/";
  const errors = [];

  async function newPage(ctx) {
    const page = await ctx.newPage();
    await page.addInitScript(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/404|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    return page;
  }
  const toast = async (page) => (await page.locator("#toast").textContent()).trim();

  /* ---------- 1. horário: aberto às 09:00 e fechado às 17:00 (Fortaleza) ---------- */
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "America/Sao_Paulo" });
    await ctx.clock.install({ time: new Date("2026-12-19T12:00:00Z") }); // 09:00 em Fortaleza
    const page = await newPage(ctx);
    await page.goto(base); await page.waitForSelector(".product");
    await page.waitForFunction(() => document.getElementById("deliveryStatusPill").textContent.trim() === "ABERTO");
    ok((await page.locator("#deliveryStatusDetail").textContent()).includes("das 8h às 11h30 e 14h às 16h30"), "cartão do topo mostra horários 8h às 11h30 e 14h às 16h30");
    ok((await page.locator("#statusTitulo").textContent()) === "ABERTO", "botão ABERTO/FECHADO concorda (aberto 09:00)");
    ok((await page.locator("#statusSub").textContent()) === "Das 6h às 20h", "botão mostra 'Das 6h às 20h'");
    const subColor = await page.locator("#statusSub").evaluate((e) => getComputedStyle(e).color);
    ok(subColor === "rgb(255, 255, 255)", "texto do botão é branco (visível): " + subColor);
    await ctx.close();
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
    await ctx2.clock.install({ time: new Date("2026-12-19T20:00:00Z") }); // 17:00 em Fortaleza
    const p2 = await newPage(ctx2);
    await p2.goto(base); await p2.waitForSelector(".product");
    await p2.waitForFunction(() => document.getElementById("deliveryStatusPill").textContent.trim() === "FECHADO");
    ok((await p2.locator("#deliveryStatusTitle").textContent()).includes("fechado"), "17:00: delivery fechado (mesmo com o aparelho em fuso de Tóquio)");
    ok((await p2.locator("#deliveryStatusDetail").textContent()).includes("Voltamos às 8h de amanhã"), "texto 'Voltamos às 8h de amanhã'");
    ok((await p2.locator("#statusTitulo").textContent()) === "ABERTO", "17:00: botão da loja segue ABERTO (loja aberta das 6h às 20h)");
    await ctx2.close();
    for (const [iso, sub, label] of [["2026-12-19T23:30:00Z", "Abre amanhã às 6h", "20:30"], ["2026-12-19T07:30:00Z", "Abre hoje às 6h", "04:30"], ["2026-12-19T23:00:00Z", "Abre amanhã às 6h", "20:00 em ponto"], ["2026-12-19T09:00:00Z", "Das 6h às 20h", "06:00 em ponto"]]) {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await c.clock.install({ time: new Date(iso) });
      const pg = await newPage(c);
      await pg.goto(base); await pg.waitForSelector(".product");
      const t = await pg.locator("#statusTitulo").textContent();
      const sb = await pg.locator("#statusSub").textContent();
      ok((sub.startsWith("Das") ? t === "ABERTO" : t === "FECHADO") && sb === sub, `botão às ${label}: ${t} / ${sb}`);
      if (label === "20:30") await pg.locator("#btnStatus").screenshot({ path: path.join(OUT, "botao-fechado.png") });
      if (label === "06:00 em ponto") await pg.locator("#btnStatus").screenshot({ path: path.join(OUT, "botao-aberto.png") });
      await c.close();
    }
  }

  /* ---------- 2. cliente: mínimo, bairro, taxa, frete grátis, consentimento, Pix ---------- */
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await newPage(ctx);
  // configura as regras direto no mock (como se o dono já tivesse salvo)
  await page.goto(base); await page.waitForSelector(".product");
  await page.evaluate(async () => {
    await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user: "admin", password: "x" }) });
    await fetch("/api/admin/delivery-rules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zones: [{ name: "Centro", fee: "5,00" }, { name: "Jardim", fee: 8 }], minOrder: 20, freeAbove: 60, hours: [{ from: "00:00", to: "23:59" }], acceptOutsideHours: true }) });
    await fetch("/api/logout", { method: "POST" });
  });
  await page.reload(); await page.waitForSelector(".product");

  await page.locator('[data-add-cart="1"]').click(); // 6,49
  await page.click("#openCartBtn");
  let note = nb(await page.locator("#cartNote").innerText());
  ok(/Pedido mínimo R\$\s?20,00/.test(note) && /faltam R\$\s?13,51/.test(note), "carrinho avisa pedido mínimo (faltam R$ 13,51)");
  await page.click("#goCheckoutBtn");
  ok((await toast(page)).includes("Pedido mínimo"), "não deixa ir ao pagamento abaixo do mínimo");
  await page.screenshot({ path: OUT + "/01-cart-min.png" });

  await page.locator('[data-qty-id="1"][data-qty-delta="1"]').click();
  await page.locator('[data-qty-id="1"][data-qty-delta="1"]').click(); // 3x = 19,47 ainda < 20
  await page.locator('[data-qty-id="1"][data-qty-delta="1"]').click(); // 4x = 25,96
  note = nb(await page.locator("#cartNote").innerText());
  ok(note.includes("Faltam R$ 34,04 para ganhar frete grátis"), "carrinho mostra quanto falta para frete grátis");
  await page.click("#goCheckoutBtn");
  ok(await page.locator("#checkoutModal.show").count() === 1, "chega ao pagamento com 25,96");
  ok(await page.locator("#zoneField").isVisible(), "campo de bairro aparece (há bairros cadastrados)");
  ok((await page.locator("#checkoutSummary").innerText()).includes("Escolha o bairro da entrega"), "resumo pede o bairro");
  ok(!(await page.locator('input[name="pixPaid"]').isChecked()), "'Já fiz o Pix' vem DESMARCADO");
  await page.selectOption("#orderZone", "Centro");
  let sum = await page.locator("#checkoutSummary").innerText();
  ok(/Entrega • Centro\s+R\$\s?5,00/.test(sum), "resumo: Entrega • Centro R$ 5,00");
  ok((await page.locator("#checkoutTotal").innerText()).replace(/\s/g, " ") === "R$ 30,96", "total = 25,96 + 5,00 = R$ 30,96");
  await page.fill("#orderName", "Ana Cliente"); await page.fill("#orderPhone", "(83) 99368-5861"); await page.fill("#orderAddress", "Rua das Flores, 100");
  await page.screenshot({ path: OUT + "/02-checkout.png", fullPage: true });
  // consentimento obrigatório (validação nativa do navegador)
  await page.locator('input[name="pixPaid"]').check();
  await page.click('#checkoutForm button[type="submit"]');
  ok(await page.locator("#checkoutModal.show").count() === 1 && await page.locator(".active-tracker.show").count() === 0, "sem aceitar a política o pedido NÃO é enviado");
  await page.check('input[name="consent"]');
  await page.click('#checkoutForm button[type="submit"]');
  await page.waitForSelector(".active-tracker.show");
  const trk = nb(await page.locator("#activeTracker").innerText());
  ok(trk.includes("Pedido #1") && trk.includes("Conferindo seu pagamento"), "tracker: pedido #1, 'Conferindo seu pagamento' (Pix declarado ≠ pago)");
  ok(trk.includes("R$ 30,96") && trk.includes("Entrega: R$ 5,00"), "tracker mostra total e taxa");
  ok(!trk.includes("Já pago"), "não aparece 'Já pago'");
  const opened = await page.evaluate(() => window.__opened);
  const u = decodeURIComponent(opened[0] || "");
  ok(/wa\.me\/5583993685861/.test(u) && u.includes("*Entrega:* R$") && u.includes("CONFERIR COMPROVANTE") && u.includes("(Centro)"), "mensagem do WhatsApp à loja inclui entrega, bairro e 'conferir comprovante'");
  await page.screenshot({ path: OUT + "/03-tracker.png" });

  // frete grátis acima de 60
  await page.locator('[data-add-cart="3"]').click(); // 36,90 -> 2x
  await page.locator('[data-add-cart="3"]').click();
  await page.click("#openCartBtn");
  ok((await page.locator("#cartNote").innerText()).includes("Frete grátis"), "carrinho > 60: 'Frete grátis neste pedido'");
  await page.click("#goCheckoutBtn");
  await page.selectOption("#orderZone", "Jardim");
  sum = await page.locator("#checkoutSummary").innerText();
  ok(/Entrega • Jardim\s+Grátis/.test(sum), "resumo: entrega grátis acima de R$ 60");
  await page.click('[data-close-modal="checkoutModal"]');

  /* ---------- 3. painel: confirmar pagamento, cancelar, relatórios, excluir ---------- */
  await page.click("[data-open-admin]");
  await page.fill("#loginUser", "admin"); await page.fill("#adminPass", "qualquercoisa");
  await page.click('#loginForm button[type="submit"]');
  await page.waitForSelector(".order-item");
  const card = page.locator(".order-item").first();
  ok((await card.innerText()).includes("Conferir pagamento"), "painel: pedido Pix aparece como 'Conferir pagamento'");
  ok(nb(await card.innerText()).includes("taxa R$ 5,00"), "painel: mostra produtos + taxa");
  await page.screenshot({ path: OUT + "/04-admin-order.png", fullPage: true });
  await card.locator("[data-toggle-paid]").click();
  await page.waitForFunction(() => document.querySelector(".order-item").innerText.includes("Pago (confirmado)"));
  ok(true, "confirmar pagamento muda para 'Pago (confirmado)'");

  // cancelar (prompt com motivo) devolve estoque: cria pedido com refrigerante (estoque 10)
  await page.evaluate(async () => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bia", phone: "83988887777", address: "Rua B 22", neighborhood: "Centro", consent: true, payment: "Dinheiro físico", items: [{ productId: 4, qty: 4 }] }) });
    if (r.status !== 201) throw new Error("setup order " + r.status);
  });
  await page.click('[data-open-subtab="orders"]');
  await page.waitForTimeout(100);
  // a lista só atualiza no polling: recarrega a aba
  await page.click('[data-open-subtab="overview"]'); await page.click('[data-open-subtab="orders"]');
  let stockBefore = await page.evaluate(async () => (await (await fetch("/api/admin/stock")).json()).products.find((p) => p.id === 4).stockQty);
  ok(stockBefore === 6, "estoque do refrigerante caiu para 6 após o pedido");
  // o painel só vê o pedido novo quando recarrega a fila; força via polling manual
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.reload(); await page.waitForSelector(".product");
  await page.click("[data-open-admin]"); await page.waitForSelector(".order-item");
  await page.click('[data-open-subtab="orders"]');
  const bia = page.locator(".order-item", { hasText: "Bia" });
  page.once("dialog", (d) => d.accept("Cliente desistiu"));
  await bia.locator("[data-cancel-order]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".order-item")].some((e) => e.innerText.includes("Bia") && e.innerText.includes("Cancelado")));
  const stockAfter = await page.evaluate(async () => (await (await fetch("/api/admin/stock")).json()).products.find((p) => p.id === 4).stockQty);
  ok(stockAfter === 10, "cancelar devolve o estoque (6 → 10)");
  const biaTxt = await page.locator(".order-item", { hasText: "Bia" }).innerText();
  ok(biaTxt.includes("Motivo do cancelamento: Cliente desistiu") && !biaTxt.includes("Preparar produtos"), "cancelado: mostra motivo e some os botões de andamento");
  ok(biaTxt.includes("Excluir pedido cancelado"), "cancelado: só dá para excluir depois de cancelar");
  await page.screenshot({ path: OUT + "/05-admin-cancelled.png", fullPage: true });

  // relatórios ignoram cancelado
  await page.click('[data-open-subtab="daily_closing"]');
  const rep = nb(await page.locator(".kpi-row").first().innerText()); console.log("KPI>", rep.replace(/\n/g," | "));
  ok(rep.includes("R$ 30,96"), "fechamento do dia = R$ 30,96 (cancelado de Bia fora da conta)");
  ok((await page.locator(".notice").first().innerText()).includes("1 pedido(s) cancelado(s)"), "fechamento mostra 1 cancelado fora da conta");
  await page.screenshot({ path: OUT + "/06-closing.png", fullPage: true });
  await page.click('[data-open-subtab="orders"]');
  page.once("dialog", (d) => d.accept());
  await page.locator(".order-item", { hasText: "Bia" }).locator("[data-delete-order]").click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".order-item")].some((e) => e.innerText.includes("Bia")));
  ok(true, "excluir pedido cancelado funciona");
  ok(await page.locator(".order-item", { hasText: "Ana" }).locator("[data-delete-order]").count() === 0, "pedido ativo NÃO tem botão de excluir");

  /* ---------- 4. configurações: regras, senha; usuários ---------- */
  await page.click('[data-toggle-group="comunicacao"]');
  await page.click('[data-open-subtab="settings"]');
  ok((await page.inputValue("#rulesZones")).includes("Centro; 5,00"), "form de regras carrega os bairros");
  await page.fill("#rulesHours", "08:00-11:30\n11:00-12:00");
  await page.click('#rulesForm button[type="submit"]');
  await page.waitForTimeout(200);
  ok((await toast(page)).includes("não podem se sobrepor"), "horários sobrepostos são recusados com mensagem");
  await page.fill("#rulesHours", "07:00-12:00\n14:00-18:00");
  await page.fill("#rulesZones", "Centro; 4,50\nNovo Bairro; 0");
  await page.fill("#rulesMin", "15");
  await page.click('#rulesForm button[type="submit"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Regras de entrega salvas"));
  ok(true, "regras válidas salvam");
  await page.fill("#pwCurrent", "errada"); await page.fill("#pwNew", "novaSenha123"); await page.fill("#pwConfirm", "novaSenha123");
  await page.click('#passwordForm button[type="submit"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("senha atual está incorreta"));
  ok(true, "troca de senha com senha atual errada é recusada");
  await page.screenshot({ path: OUT + "/07-settings.png", fullPage: true });

  await page.click('[data-toggle-group="administrativo"]');
  await page.click('[data-open-subtab="users_access"]');
  await page.waitForSelector("#newUserForm");
  ok((await page.locator("tbody tr").count()) === 2, "lista 2 usuários");
  await page.fill("#nuName", "joao"); await page.fill("#nuPass", "senhaForte1");
  await page.click('#newUserForm button[type="submit"]');
  await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 3);
  ok(true, "criar usuário adiciona na lista");
  await page.screenshot({ path: OUT + "/08-users.png", fullPage: true });
  ok(!(await page.locator(".tag-future").count()) || (await page.locator(".tag-future").allTextContents()).every((t) => !t.includes("Em breve")), "menu sem 'Em breve'");
  const menu = await page.locator("#adminSidebar").innerText();
  ok(!/Documentos|Tarefas|Auditoria|Integra|Cupons|Rotas/.test(menu), "menus futuros removidos do painel");

  /* ---------- 5. outro aparelho: consultar pedido + pedir de novo ---------- */
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const b = await newPage(ctxB);
  await b.goto(base); await b.waitForSelector(".product");
  ok(await b.locator(".active-tracker.show").count() === 0, "aparelho novo: sem pedido na tela");
  await b.click(".lookup-row [data-open-lookup]");
  await b.fill("#lookupId", "1"); await b.fill("#lookupPhone", "83 999999999");
  await b.click('#lookupForm button[type="submit"]');
  await b.waitForFunction(() => document.getElementById("toast").textContent.includes("Não encontramos"));
  ok(true, "WhatsApp errado: 'Não encontramos um pedido'");
  await b.fill("#lookupPhone", "+55 (83) 99368-5861");
  await b.click('#lookupForm button[type="submit"]');
  await b.waitForSelector(".active-tracker.show");
  ok((await b.locator("#activeTracker").innerText()).includes("Pedido #1"), "consulta por número + WhatsApp mostra o pedido");
  await b.reload(); await b.waitForSelector(".active-tracker.show");
  ok(true, "depois de recarregar continua acompanhando (token salvo)");
  // marca como entregue e testa 'pedir de novo'
  await page.evaluate(async () => { await fetch("/api/admin/orders/1/status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "Entregue" }) }); });
  await b.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await b.reload(); await b.waitForSelector("[data-reorder]");
  await b.click("[data-reorder]");
  await b.waitForSelector("#cartModal.show");
  ok((await b.locator("#cartItems").innerText()).includes("Arroz branco 1kg"), "'Pedir de novo' coloca os itens no carrinho");
  ok((await b.locator("#cartItems .qty b").first().innerText()) === "4", "com a mesma quantidade (4)");
  await b.screenshot({ path: OUT + "/09-reorder.png" });

  /* ---------- 6. novidades do painel: alertas, histórico completo, reembolso, comanda, LGPD, CSV ---------- */
  await page.evaluate(async () => {
    await fetch("/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Carla Teste", phone: "83988887777", address: "Rua Nova 10", neighborhood: "Novo Bairro", consent: true, items: [{ productId: 3, qty: 1 }], payment: "Pix", pixPaid: true }) });
  });
  await page.reload(); await page.waitForSelector(".product");
  await page.click("[data-open-admin]"); await page.waitForSelector(".order-item");
  await page.click('[data-open-subtab="overview"]');
  const alertTxt = await page.locator("#alertsCard").innerText();
  ok(alertTxt.includes("estoque baixo") && alertTxt.includes("Refrigerante 2L"), "visão geral: alerta de estoque baixo com o nome do produto");
  ok(alertTxt.includes("conferir no banco"), "visão geral: alerta de pagamento para conferir");
  const kp = nb(await page.locator(".kpi-row").first().innerText());
  ok(kp.includes("100.030,46") || kp.includes("100.0"), "total acumulado vem do resumo do banco (histórico completo), não só da lista recente: " + kp.replace(/\n/g, " | ").slice(0, 120));
  await page.screenshot({ path: OUT + "/12-overview-alerts.png", fullPage: true });

  await page.click('[data-open-subtab="top_items"]');
  ok((await page.locator(".admin-card").first().innerText()).includes("Produto do histórico antigo"), "ranking de produtos usa o histórico completo do banco");

  await page.click('[data-open-subtab="orders"]');
  const carla = () => page.locator(".order-item", { hasText: "Carla" });
  await carla().locator("[data-print-order]").click();
  await page.waitForSelector("iframe", { state: "attached" });
  const ticket = await page.evaluate(() => document.querySelector("iframe").contentDocument.body.innerText);
  ok(ticket.includes("SUPERMERCADO PALETA") && ticket.includes("Carla Teste") && ticket.includes("Rua Nova 10") && ticket.includes("CONFERIR PIX"), "comanda tem loja, cliente, endereço e situação do pagamento");

  page.once("dialog", (d) => d.accept("teste de reembolso"));
  await carla().locator("[data-cancel-order]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".order-item")].some((e) => e.innerText.includes("Carla") && e.innerText.includes("Devolver")));
  ok(await carla().locator("[data-delete-order]").count() === 0, "cancelado com Pix declarado: devolução pendente esconde o botão de excluir");
  await carla().locator("[data-refund-order]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".order-item")].some((e) => e.innerText.includes("Carla") && e.innerText.includes("Devolvido")));
  ok(await carla().locator("[data-delete-order]").count() === 1, "depois de marcar devolvido, o botão de excluir volta");
  await page.screenshot({ path: OUT + "/13-refund.png", fullPage: true });

  page.once("dialog", (d) => d.accept());
  await carla().locator("[data-anon-order]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".order-item")].some((e) => e.innerText.includes("Cliente removido")));
  const anon = await page.locator(".order-item", { hasText: "Cliente removido" }).innerText();
  ok(anon.includes("Dados pessoais removidos") && !anon.includes("Carla") && !anon.includes("Rua Nova"), "LGPD: nome e endereço somem do pedido");

  await page.click('[data-toggle-group="comunicacao"]');
  await page.click('[data-open-subtab="settings"]');
  await page.waitForSelector("#privacyForm");
  ok((await page.locator("#exportOrdersForm").getAttribute("action")) === "/api/admin/export/orders.csv" && (await page.locator("#exportProductsLink").getAttribute("href")) === "/api/admin/export/products.csv", "configurações: exportação de pedidos e produtos em CSV");
  await page.waitForTimeout(300); await page.fill("#retentionMonths", "12");
  await page.click('#privacyForm button[type="submit"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("12 meses"));
  ok(true, "prazo de retenção LGPD salva");

  await page.click('[data-toggle-group="administrativo"]');
  await page.click('[data-open-subtab="audit"]');
  await page.waitForFunction(() => document.querySelector(".admin-table") && document.body.innerText.includes("Cancelou pedido"));
  ok(true, "aba Histórico de ações lista as ações com nomes em português");
  await page.screenshot({ path: OUT + "/14-audit.png", fullPage: true });

  ok(errors.length === 0, "nenhum erro de JavaScript no console" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close(); srv.kill();
  console.log(fails ? `\n${fails} FALHA(S)` : "\nTUDO OK");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error("ERRO NO TESTE:", e); process.exit(2); });
