(() => {
  "use strict";

  // Só o carrinho e o "meu pedido" ficam no aparelho do cliente.
  // O catálogo fica no Firestore; pedidos e configurações continuam no servidor.
  const STORAGE_KEYS = {
    cart: "paleta_cart",
    myOrders: "paleta_my_orders"
  };

  const ROLE_INFO = {
    owner: {
      label: "Supermercado Paleta",
      subtitle: "Visão geral completa do site, financeiro do dia e módulos do sistema"
    },
    company: {
      label: "Supermercado Paleta",
      subtitle: "Atendimento, preparo de pedidos, delivery e catálogo"
    }
  };

  const POLL_MS = 10000;
  const CATALOG_POLL_MS = 60000;

  const DEFAULT_WHATSAPP = "5583993685861";

  const firebaseReady = (() => {
    try {
      if (!window.firebase || !window.PALETA_FIREBASE_CONFIG) return false;
      if (!firebase.apps.length) firebase.initializeApp(window.PALETA_FIREBASE_CONFIG);
      return Boolean(firebase.auth);
    } catch {
      return false;
    }
  })();
  const firestoreReady = firebaseReady && typeof firebase.firestore === "function";
  const FIRESTORE_PRODUCT_ID_BASE = 1000000000;

  // Regras de negócio (taxa, mínimo, horários, mensagens) vêm de rules.js: o mesmo arquivo roda no servidor
  const R = window.PaletaRules;
  const ORDER_STEPS = R.ORDER_STEPS;

  const MENU_GROUPS = [
    {
      id: "visao_geral",
      icon: "📊",
      label: "Painel de gestão",
      roles: ["owner", "company"],
      items: [{ id: "overview", label: "Resumo do site" }]
    },
    {
      id: "atendimentos",
      icon: "🔔",
      label: "Atendimentos & Delivery",
      roles: ["owner", "company"],
      items: [
        { id: "orders", label: "Pedidos e preparo" },
        { id: "delivery_gps", label: "GPS e gasolina" }
      ]
    },
    {
      id: "relatorios",
      icon: "📈",
      label: "Relatórios",
      roles: ["owner"],
      items: [
        { id: "daily_closing", label: "Fechamento do dia (Total)" },
        { id: "sales_report", label: "Extrato de compras dos clientes" },
        { id: "top_items", label: "Produtos mais pedidos" }
      ]
    },
    {
      id: "financeiro",
      icon: "💲",
      label: "Financeiro",
      roles: ["owner"],
      items: [{ id: "cashflow", label: "Entradas (Pix / Cartão / Dinheiro)" }]
    },
    {
      id: "catalogo_servicos",
      icon: "🛠️",
      label: "Produtos e Serviços",
      roles: ["owner", "company"],
      items: [
        { id: "products", label: "Catálogo de produtos" },
        { id: "stock", label: "Estoque" }
      ]
    },
    {
      id: "comunicacao",
      icon: "💬",
      label: "Loja e comunicação",
      roles: ["owner", "company"],
      items: [{ id: "settings", label: "WhatsApp, Pix, entrega e senha" }]
    },
    {
      id: "administrativo",
      icon: "🏠",
      label: "Administrativo",
      roles: ["owner"],
      items: [
        { id: "users_access", label: "Usuários e permissões" },
        { id: "audit", label: "Histórico de ações" }
      ]
    }
  ];

  function safeRead(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return fallback;
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showToast("Não foi possível salvar os dados localmente.");
    }
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));
  }

  function formatMoney(amount) {
    const num = Number(amount);
    return (Number.isFinite(num) ? num : 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL"
    });
  }

  function sanitizePhone(phone) {
    const digits = String(phone ?? "").replace(/\D/g, "");
    return digits.length >= 10 ? digits : DEFAULT_WHATSAPP;
  }

  function getTodayIsoLocal() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getOrderIsoDate(order) {
    if (order.isoDate) return order.isoDate;
    const dt = new Date(Number(order.id));
    if (Number.isNaN(dt.getTime())) return getTodayIsoLocal();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const d = String(dt.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  const state = {
    products: [],
    cart: safeRead(STORAGE_KEYS.cart, {}),
    orders: [], // pedidos de todos os clientes — só carregados no painel (precisa de login)
    myOrders: safeRead(STORAGE_KEYS.myOrders, []), // [{ id, token }] pedidos feitos neste aparelho
    myOrder: null, // pedido acompanhado no topo da loja
    whatsapp: DEFAULT_WHATSAPP,
    pixKey: "",
    rules: R.normalizeRules(null), // bairros/taxas, pedido mínimo, horários (vêm do servidor)
    zone: "", // bairro escolhido no pagamento
    category: "Todos",
    page: 1,
    adminPage: { products: 1, stock: 1 }, // página atual das tabelas do painel
    adminProductFilter: "",
    selectedPayment: "Pix",
    sessionRole: null,
    activeSubTab: "overview",
    reportDate: getTodayIsoLocal(),
    openGroups: { visao_geral: true, atendimentos: true, relatorios: true, financeiro: true, catalogo_servicos: true },
    stock: { products: [], movements: [], loaded: false, loading: false, error: "", filter: "", status: "all" },
    delivery: { config: { fuelPrice: 6.2, kmPerLiter: 12, vehicle: "" }, trips: [], loaded: false, loading: false, error: "" },
    users: { list: [], loaded: false, loading: false, error: "" },
    summary: null, // totais de TODO o histórico (vêm do banco, não dos últimos 1000 pedidos)
    alerts: null,
    dayOrders: {},
    audit: { list: [], loaded: false, loading: false, error: "" },
    privacy: { months: 0, loaded: false }
  };

  const els = {
    search: document.getElementById("search"),
    productGrid: document.getElementById("productGrid"),
    productPager: document.getElementById("productPager"),
    resultCount: document.getElementById("resultCount"),
    cartCount: document.getElementById("cartCount"),
    cartItems: document.getElementById("cartItems"),
    cartTotal: document.getElementById("cartTotal"),
    checkoutTotal: document.getElementById("checkoutTotal"),
    payMethods: document.getElementById("payMethods"),
    orderPayment: document.getElementById("orderPayment"),
    payDetailsBox: document.getElementById("payDetailsBox"),
    activeTracker: document.getElementById("activeTracker"),
    checkoutForm: document.getElementById("checkoutForm"),
    loginForm: document.getElementById("loginForm"),
    loginUser: document.getElementById("loginUser"),
    adminPass: document.getElementById("adminPass"),
    adminTitle: document.getElementById("adminTitle"),
    adminSubtitle: document.getElementById("adminSubtitle"),
    adminSidebar: document.getElementById("adminSidebar"),
    adminWorkspace: document.getElementById("adminWorkspace"),
    productForm: document.getElementById("productForm"),
    productModalTitle: document.getElementById("productModalTitle"),
    store: document.getElementById("store"),
    admin: document.getElementById("admin"),
    toast: document.getElementById("toast")
  };

  let toastTimer = null;
  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2800);
  }

  function persistCart() {
    safeWrite(STORAGE_KEYS.cart, state.cart);
  }

  function persistMyOrders() {
    safeWrite(STORAGE_KEYS.myOrders, state.myOrders.slice(0, 5));
  }

  /* ---------- Comunicação com o servidor ---------- */

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  // Foto que não carrega: mostra o emoji no lugar (o CSP não permite onerror inline)
  document.addEventListener(
    "error",
    (ev) => {
      const img = ev.target;
      if (!img || img.tagName !== "IMG") return;
      const box = img.closest(".prod-img");
      if (!box) return;
      img.style.display = "none";
      const fb = box.querySelector(".image-fallback");
      if (fb) fb.style.display = "grid";
    },
    true
  );

  async function api(path, { method = "GET", body, headers = {}, admin = false } = {}) {
    const init = { method, credentials: "same-origin", headers: { ...headers } };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetch(`/api${path}`, init);
    } catch {
      throw new ApiError("Sem conexão com o servidor. Verifique a internet e tente de novo.", 0);
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      /* resposta sem corpo */
    }

    if (!res.ok) {
      if (res.status === 401 && admin) handleSessionExpired();
      throw new ApiError((data && data.error) || "Erro inesperado no servidor.", res.status);
    }
    return data;
  }

  function handleSessionExpired() {
    if (!state.sessionRole) return;
    state.sessionRole = null;
    state.orders = [];
    resetModuleData();
    stopAdminPolling();
    closeAdminSection();
    showToast("Sessão expirada. Entre novamente.");
    loadCatalog().catch(() => {});
  }

  function productCollection() {
    if (!firestoreReady) throw new ApiError("Firestore não está disponível nesta versão do site.", 503);
    return firebase.firestore().collection("products");
  }

  function isFirestoreAdmin() {
    const user = firebaseReady ? firebase.auth().currentUser : null;
    return Boolean(user && String(user.email || "").toLowerCase() === String(window.PALETA_ADMIN_EMAIL || "").toLowerCase());
  }

  function mapFirestoreProduct(doc) {
    const data = doc.data();
    const id = Number(data.id ?? doc.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError("O catálogo contém um produto com identificador inválido.", 500);
    return { ...data, id, firestore: true };
  }

  async function loadFirestoreProducts() {
    const collection = productCollection();
    const query = isFirestoreAdmin() ? collection : collection.where("active", "==", true);
    const snapshot = await query.get();
    return snapshot.docs.map(mapFirestoreProduct).sort((a, b) => a.id - b.id);
  }

  async function nextFirestoreProductId() {
    const collection = productCollection();
    let id = state.products.reduce((max, product) => Math.max(max, Number(product.id) || 0), FIRESTORE_PRODUCT_ID_BASE) + 1;
    for (let attempt = 0; attempt < 100 && id <= 2147483647; attempt += 1, id += 1) {
      if (!(await collection.doc(String(id)).get()).exists) return id;
    }
    throw new ApiError("Não foi possível reservar um identificador para o produto.", 409);
  }

  async function saveFirestoreProduct(existingId, payload) {
    if (!isFirestoreAdmin()) throw new ApiError("Entre no painel com a conta administradora do Firebase para editar produtos.", 403);
    const id = existingId || await nextFirestoreProductId();
    const product = { ...payload, id };
    await productCollection().doc(String(id)).set(product);
    return { ...product, firestore: true };
  }

  async function loadCatalog() {
    const productsRequest = firestoreReady ? loadFirestoreProducts() : api("/products");
    const [products, settings] = await Promise.all([productsRequest, api("/settings")]);
    state.products = products;
    for (const [id, value] of Object.entries(state.cart)) {
      const line = readCartLine(value);
      const current = products.find((p) => Number(p.id) === Number(id));
      if (current && line.qty > 0) state.cart[id] = { qty: line.qty, product: current };
    }
    persistCart();
    state.whatsapp = sanitizePhone(settings.whatsapp);
    state.pixKey = settings.pixKey || "";
    state.rules = R.normalizeRules(settings.rules);
    updateWaFloat();
    updateDeliveryStatus();
    if (typeof window.atualizarStatusLoja === "function") window.atualizarStatusLoja();
    renderCategories();
    renderProducts();
    updateCartBadge();
  }

  async function loadAdminOrders() {
    // Resumo e alertas são complementares: se falharem, o painel segue só com a lista de pedidos
    const [orders, summary, alerts] = await Promise.all([
      api("/admin/orders", { admin: true }),
      api("/admin/reports/summary", { admin: true }).catch(() => null),
      api("/admin/alerts", { admin: true }).catch(() => null)
    ]);
    state.orders = orders;
    state.summary = summary;
    state.alerts = alerts;
    state.dayOrders = {};
  }

  // Métricas de todo o histórico: vêm do banco quando disponíveis
  function getAllMetrics() {
    return state.summary || computeFinancialMetrics(state.orders);
  }

  // Pedidos de um dia específico (qualquer data, mesmo antiga), buscados no servidor
  function dayOrdersFor(dateIso) {
    const cached = state.dayOrders[dateIso];
    if (cached) return cached;
    const local = state.orders.filter((o) => getOrderIsoDate(o) === dateIso);
    if (cached === undefined) {
      state.dayOrders[dateIso] = null; // marca "buscando"
      api(`/admin/orders?date=${encodeURIComponent(dateIso)}`, { admin: true })
        .then((list) => { state.dayOrders[dateIso] = list; })
        .catch(() => { state.dayOrders[dateIso] = local; })
        .finally(() => {
          if (state.sessionRole && ["daily_closing", "cashflow"].includes(state.activeSubTab) && state.reportDate === dateIso) {
            const typing = els.adminWorkspace.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.id !== "reportDatePicker";
            if (!typing) renderAdmin();
          }
        });
    }
    return local;
  }

  /* Atualização automática: o painel vê pedidos novos e o cliente vê a mudança de status */
  let adminTimer = null;
  let trackerTimer = null;

  function startAdminPolling() {
    stopAdminPolling();
    adminTimer = setInterval(refreshAdminOrders, POLL_MS);
  }

  function stopAdminPolling() {
    clearInterval(adminTimer);
    adminTimer = null;
  }

  const ORDER_VIEW_TABS = ["overview", "orders", "daily_closing", "cashflow", "sales_report", "top_items"];

  async function refreshAdminOrders() {
    if (!state.sessionRole || document.hidden) return;
    try {
      const before = JSON.stringify([state.orders, state.alerts]);
      const previousCount = state.orders.length;
      await loadAdminOrders();
      if (JSON.stringify([state.orders, state.alerts]) === before) return;
      if (state.orders.length > previousCount) showToast("🔔 Novo pedido recebido!");

      // Não redesenha enquanto alguém digita no painel (ex.: formulário de configurações)
      const typing = els.adminWorkspace.contains(document.activeElement) &&
        /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
      if (!typing && ORDER_VIEW_TABS.includes(state.activeSubTab)) renderAdmin();
    } catch {
      /* falha de rede: tenta de novo no próximo ciclo */
    }
  }

  async function refreshMyOrder() {
    const mine = state.myOrders[0];
    if (!mine) {
      state.myOrder = null;
      renderActiveTracker();
      return;
    }
    try {
      state.myOrder = await api(`/orders/${mine.id}`, { headers: { "X-Order-Token": mine.token } });
    } catch (err) {
      if (err.status !== 404) return; // sem rede: mantém o que já está na tela
      state.myOrders = state.myOrders.filter((o) => o.id !== mine.id);
      persistMyOrders();
      state.myOrder = null;
    }
    renderActiveTracker();
  }

  function startTrackerPolling() {
    clearInterval(trackerTimer);
    trackerTimer = setInterval(() => {
      if (document.hidden) return;
      if (state.myOrder && (state.myOrder.status === "Entregue" || state.myOrder.status === R.CANCELLED)) return;
      refreshMyOrder();
    }, POLL_MS);
  }

  function readCartLine(value) {
    // Compatível com o formato antigo (apenas quantidade) e com o novo
    // formato, que guarda uma cópia do produto para não apagar o carrinho
    // visualmente quando o catálogo falha ou um item é removido.
    if (value && typeof value === "object") {
      return {
        qty: Math.max(0, Number(value.qty) || 0),
        snapshot: value.product && typeof value.product === "object" ? value.product : null
      };
    }
    return { qty: Math.max(0, Number(value) || 0), snapshot: null };
  }

  function getCartEntries() {
    return Object.entries(state.cart)
      .map(([id, value]) => {
        const saved = readCartLine(value);
        const current = state.products.find((p) => Number(p.id) === Number(id));
        const product = current || saved.snapshot || {
          id: Number(id), name: "Produto indisponível", price: 0, unit: "", emoji: "⚠️"
        };
        return saved.qty > 0
          ? { product, qty: saved.qty, unavailable: !current }
          : null;
      })
      .filter(Boolean);
  }

  function getCartTotal() {
    return getCartEntries().reduce((sum, item) => sum + (item.unavailable ? 0 : Number(item.product.price) * item.qty), 0);
  }

  function updateCartBadge() {
    const totalItems = Object.values(state.cart).reduce((sum, value) => sum + readCartLine(value).qty, 0);
    els.cartCount.textContent = String(totalItems);
  }

  function discardCurrentPurchase() {
    const hasItems = getCartEntries().length > 0;
    state.cart = {};
    state.selectedPayment = "Pix";
    persistCart();
    els.checkoutForm.reset();
    updateCartBadge();
    renderCart();
    closeModal("cartModal");
    closeModal("checkoutModal");
    showToast(hasItems ? "Compra excluída antes do envio." : "O carrinho já está vazio.");
  }

  // Aberto/fechado calculado pelos horários configurados no painel, no fuso da loja
  function storeStatus() {
    const hours = state.rules.hours;
    const now = R.minutesNow(new Date(), R.TZ);
    const open = R.isOpenAt(hours, now);
    const current = hours.find((w) => now >= R.parseHM(w.from) && now < R.parseHM(w.to));
    return {
      open,
      hoursText: R.describeHours(hours),
      next: R.nextOpening(hours, now),
      closes: current ? R.speakHM(current.to) : ""
    };
  }
  window.PaletaStore = { status: storeStatus };

  function updateDeliveryStatus() {
    const card = document.getElementById("deliveryStatus");
    if (!card) return;
    const s = storeStatus();
    const title = document.getElementById("deliveryStatusTitle");
    const detail = document.getElementById("deliveryStatusDetail");
    const pill = document.getElementById("deliveryStatusPill");
    card.classList.toggle("is-open", s.open);
    card.classList.toggle("is-closed", !s.open);
    if (s.open) {
      title.textContent = "Delivery funcionando agora!";
      detail.textContent = `Estamos recebendo pedidos • Hoje, das ${s.hoursText}`;
      pill.textContent = "ABERTO";
    } else {
      title.textContent = "Delivery fechado no momento";
      const later = state.rules.acceptOutsideHours ? " Você já pode deixar seu pedido feito." : "";
      detail.textContent = `Voltamos ${s.next} • Horários: ${s.hoursText}.${later}`;
      pill.textContent = "FECHADO";
    }
  }

  function renderActiveTracker() {
    const latest = state.myOrder;
    if (!latest) {
      els.activeTracker.classList.remove("show");
      els.activeTracker.innerHTML = "";
      return;
    }

    const cancelled = latest.status === R.CANCELLED;
    const finished = cancelled || latest.status === "Entregue";
    const currentIdx = Math.max(0, ORDER_STEPS.indexOf(latest.status));
    const payPill = cancelled
      ? `<span class="pill bad">Cancelado</span>`
      : latest.isPaid
        ? `<span class="pill paid">✓ Pagamento confirmado</span>`
        : latest.paymentClaimed
          ? `<span class="pill cod">⏳ Conferindo seu pagamento</span>`
          : `<span class="pill cod">💵 Pagar na entrega</span>`;
    const fee = latest.deliveryFee > 0 ? ` • Entrega: ${formatMoney(latest.deliveryFee)}` : "";
    els.activeTracker.classList.add("show");
    els.activeTracker.innerHTML = `
      <div class="tracker-top">
        <div>
          <b>Pedido #${escapeHtml(String(latest.id).slice(-6))} • ${escapeHtml(latest.status)}</b>
          <div class="tracker-meta">
            ${escapeHtml(latest.paymentSummary)} • Total: <b>${formatMoney(latest.total)}</b>${fee}
          </div>
        </div>
        ${payPill}
      </div>
      ${cancelled
        ? `<div class="tracker-cancelled">Este pedido foi cancelado${latest.cancelReason ? `: ${escapeHtml(latest.cancelReason)}` : "."} Se você já pagou, devolveremos o valor.</div>`
        : `<div class="tracker-steps">
            ${ORDER_STEPS.map((step, idx) => {
              const cls = idx < currentIdx ? "done" : idx === currentIdx ? "current" : "";
              return `<div class="t-step ${cls}">${idx + 1}. ${escapeHtml(step)}</div>`;
            }).join("")}
          </div>`}
      <div class="tracker-actions">
        ${finished ? `<button type="button" class="btn sm" data-reorder>🔁 Pedir de novo</button>` : ""}
        <button type="button" class="btn light sm" data-open-lookup>🔎 Consultar outro pedido</button>
      </div>
    `;
  }

  const PRODUCTS_PER_PAGE = 100; // produtos mostrados por página na loja

  const CATEGORY_GROUPS = {
    "Bazar e utilidades": ["Bazar e utilidades", "Utilidades"],
    "Bebidas": ["Bebidas"],
    "Biscoitos e chocolates": ["Biscoitos e chocolates", "Doces", "Confeitaria"],
    "Carnes e peixes": ["Açougue", "Carnes", "Carnes e peixes", "Peixes"],
    "Congelados": ["Congelados"],
    "Frios e laticínios": ["Laticínios", "Frios e laticínios", "Frios"],
    "Higiene e beleza": ["Higiene pessoal", "Higiene e beleza", "Higiene"],
    "Limpeza": ["Limpeza"],
    "Mercearia": ["Mercearia"],
    "Padaria e confeitaria": ["Padaria", "Padaria e confeitaria"],
    "Saudáveis": ["Saudáveis", "Orgânicos", "Produtos naturais"],
    "Hortifruti": ["Hortifruti", "Frutas", "Verduras", "Legumes"],
    "Bebê": ["Bebê"],
    "Pet shop": ["Pet shop"]
  };

  function categoryMatches(productCategory, selectedCategory) {
    if (selectedCategory === "Todos") return true;
    const names = CATEGORY_GROUPS[selectedCategory] || [selectedCategory];
    return names.some((name) => name.toLowerCase() === String(productCategory || "").toLowerCase());
  }

  function updateWaFloat() {
    const el = document.getElementById("waFloat");
    if (el) el.href = `https://wa.me/${state.whatsapp}`;
  }

  // A faixa de ícones de categorias foi removida; a categoria ativa continua
  // vindo dos cartões "Compre por categoria". Mantida só para validar o filtro.
  function renderCategories() {
    if (state.category !== "Todos" && !CATEGORY_GROUPS[state.category]) state.category = "Todos";
  }

  const DEMO_PRODUCTS = [
    {id:-1,name:"Maçã vermelha",price:8.99,unit:"kg",emoji:"🍎",category:"Hortifruti",brand:"",sku:"DEMO-001",imageUrl:"https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-2,name:"Mirtilo",price:19.90,unit:"bandeja 125g",emoji:"🫐",category:"Hortifruti",brand:"",sku:"DEMO-002",imageUrl:"https://images.unsplash.com/photo-1498557850523-fd3d118b962e?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-3,name:"Banana prata",price:5.99,unit:"kg",emoji:"🍌",category:"Hortifruti",brand:"",sku:"DEMO-003",imageUrl:"https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-4,name:"Laranja pera",price:4.49,unit:"kg",emoji:"🍊",category:"Hortifruti",brand:"",sku:"DEMO-004",imageUrl:"https://images.unsplash.com/photo-1547514701-42782101795e?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-5,name:"Carne bovina para bife",price:36.90,unit:"kg",emoji:"🥩",category:"Açougue",brand:"Açougue Paleta",sku:"DEMO-005",imageUrl:"https://images.unsplash.com/photo-1607623814075-e51df1bdc82f?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-6,name:"Peito de frango",price:17.90,unit:"kg",emoji:"🍗",category:"Açougue",brand:"Açougue Paleta",sku:"DEMO-006",imageUrl:"https://images.unsplash.com/photo-1604503468506-a8da13d82791?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-7,name:"Leite integral",price:5.49,unit:"litro",emoji:"🥛",category:"Laticínios",brand:"",sku:"DEMO-007",imageUrl:"https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-8,name:"Queijo muçarela",price:9.90,unit:"bandeja 200g",emoji:"🧀",category:"Laticínios",brand:"",sku:"DEMO-008",imageUrl:"https://images.unsplash.com/photo-1486297678162-eb2a19b0a32d?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-9,name:"Refrigerante cola",price:8.99,unit:"garrafa 2L",emoji:"🥤",category:"Bebidas",brand:"",sku:"DEMO-009",imageUrl:"https://images.unsplash.com/photo-1629203851122-3726ecdf080e?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-10,name:"Pão francês",price:0.80,unit:"unidade",emoji:"🥖",category:"Padaria",brand:"Padaria Paleta",sku:"DEMO-010",imageUrl:"https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-11,name:"Detergente neutro",price:2.49,unit:"unidade 500ml",emoji:"🧴",category:"Limpeza",brand:"",sku:"DEMO-011",imageUrl:"https://images.unsplash.com/photo-1585421514738-01798e348b17?auto=format&fit=crop&w=640&q=85",active:true},
    {id:-12,name:"Arroz branco",price:6.49,unit:"pacote 1kg",emoji:"🍚",category:"Mercearia",brand:"",sku:"DEMO-012",imageUrl:"",active:true}
  ];

  // Monta o HTML do paginador. attr = nome do data-attribute do botão; extra = atributos fixos (ex.: escopo).
  function pagerMarkup(cur, totalItems, perPage, attr, extra = "") {
    const totalPages = Math.ceil(totalItems / perPage);
    if (totalPages <= 1) return "";
    const first = (cur - 1) * perPage + 1;
    const last = Math.min(cur * perPage, totalItems);
    const fmt = (n) => n.toLocaleString("pt-BR");
    const btn = (page, label, { active = false, disabled = false, aria = "" } = {}) =>
      `<button type="button" class="pg${active ? " active" : ""}" ${attr}="${page}" ${extra}${disabled ? " disabled" : ""}${active ? ' aria-current="page"' : ""}${aria ? ` aria-label="${aria}"` : ""}>${label}</button>`;

    const from = Math.max(1, cur - 2);
    const to = Math.min(totalPages, cur + 2);
    let nums = "";
    if (from > 1) nums += btn(1, "1") + (from > 2 ? '<span class="pg-gap">…</span>' : "");
    for (let i = from; i <= to; i++) nums += btn(i, fmt(i), { active: i === cur });
    if (to < totalPages) nums += (to < totalPages - 1 ? '<span class="pg-gap">…</span>' : "") + btn(totalPages, fmt(totalPages));

    return `
      <div class="pager-info">Mostrando ${fmt(first)}–${fmt(last)} de ${fmt(totalItems)} produtos</div>
      <div class="pager-btns">
        ${btn(cur - 1, "‹ Anterior", { disabled: cur === 1, aria: "Página anterior" })}
        ${nums}
        ${btn(cur + 1, "Próxima ›", { disabled: cur === totalPages, aria: "Próxima página" })}
      </div>`;
  }

  function renderPager(totalItems) {
    if (els.productPager) els.productPager.innerHTML = pagerMarkup(state.page, totalItems, PRODUCTS_PER_PAGE, "data-page");
  }

  function renderProducts() {
    const query = els.search.value.trim().toLowerCase();
    const filtered = state.products.filter((p) => {
      const matchesCat = categoryMatches(p.category, state.category);
      const matchesQuery =
        !query ||
        String(p.name).toLowerCase().includes(query) ||
        String(p.brand || "").toLowerCase().includes(query) ||
        String(p.sku || "").toLowerCase().includes(query) ||
        String(p.category).toLowerCase().includes(query);
      return matchesCat && matchesQuery;
    });

    els.resultCount.textContent = `${filtered.length} ${filtered.length === 1 ? "item" : "itens"}`;

    if (!filtered.length) {
      els.productGrid.innerHTML = `<div class="empty span-all">Nenhum produto encontrado.</div>`;
      renderPager(0);
      return;
    }

    const totalPages = Math.ceil(filtered.length / PRODUCTS_PER_PAGE);
    state.page = Math.min(Math.max(1, state.page), totalPages);
    const start = (state.page - 1) * PRODUCTS_PER_PAGE;
    const pageItems = filtered.slice(start, start + PRODUCTS_PER_PAGE);
    renderPager(filtered.length);

    els.productGrid.innerHTML = pageItems
      .map((p) => {
        const price = Number(p.price);
        const oldPrice = Number(p.oldPrice);
        const hasOld = oldPrice > price && price > 0;
        const off = hasOld ? Math.round((1 - price / oldPrice) * 100) : 0;
        const canBuy = p.active !== false && price > 0 && p.soldOut !== true;
        return `
        <article class="product" title="${escapeHtml([p.brand, p.category].filter(Boolean).join(" • "))}">
          ${hasOld ? `<span class="badge-off">-${off} %</span>` : ""}
          <div class="product-image-wrap">
            <div class="prod-img">${p.imageUrl ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.name)}" loading="lazy">` : ""}<span class="image-fallback" ${p.imageUrl ? 'style="display:none"' : ""}>${escapeHtml(p.emoji || "🛍️")}</span></div>
          </div>
          <div class="product-info">
            <div class="unit">${escapeHtml(p.unit || "unidade")}</div>
            <h3>${escapeHtml(p.name)}</h3>
            <div class="price-row">
              <span class="old-price">${hasOld ? formatMoney(oldPrice) : ""}</span>
              <span class="price">${price > 0 ? formatMoney(price) : "Preço a definir"}</span>
            </div>
            ${canBuy
              ? `<button type="button" class="add" aria-label="Adicionar ${escapeHtml(p.name)} ao carrinho" data-add-cart="${Number(p.id)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3.5h3l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h8.2a1.5 1.5 0 0 0 1.5-1.1L20.8 8H6.2"/></svg>Adicionar</button>`
              : `<span class="unavailable">${p.active === false ? "Indisponível" : p.soldOut === true ? "Esgotado" : "Aguardando preço"}</span>`}
          </div>
        </article>`;
      })
      .join("");
  }

  function addToCart(productId) {
    const product = state.products.find((p) => Number(p.id) === Number(productId));
    if (!product) return;
    const current = readCartLine(state.cart[product.id]);
    state.cart[product.id] = { qty: current.qty + 1, product };
    safeWrite(STORAGE_KEYS.cart, state.cart);
    updateCartBadge();
    showToast(`${product.name} adicionado ao carrinho`);
  }

  function changeCartQty(productId, delta) {
    const current = readCartLine(state.cart[productId]);
    const product = state.products.find((p) => Number(p.id) === Number(productId)) || current.snapshot;
    const next = current.qty + delta;
    if (next <= 0) {
      delete state.cart[productId];
    } else {
      state.cart[productId] = { qty: next, product };
    }
    safeWrite(STORAGE_KEYS.cart, state.cart);
    updateCartBadge();
    renderCart();
  }

  function renderCart() {
    const entries = getCartEntries();
    if (!entries.length) {
      els.cartItems.innerHTML = `
        <div class="empty">
          Seu carrinho está vazio.<br>
          Adicione alguns produtos para continuar.
        </div>
      `;
    } else {
      els.cartItems.innerHTML = entries
        .map(({ product, qty, unavailable }) => `
          <div class="cart-line">
            <div class="cart-emoji" aria-hidden="true">${escapeHtml(product.emoji || "🛍️")}</div>
            <div class="cart-info">
              <b>${escapeHtml(product.name)}</b>
              <small>${unavailable ? "Produto indisponível no catálogo — remova para continuar" : `${formatMoney(product.price)} • ${escapeHtml(product.unit || "unidade")}`}</small>
            </div>
            <div class="cart-controls">
              ${unavailable ? "" : `<div class="qty">
                <button type="button" aria-label="Diminuir quantidade de ${escapeHtml(product.name)}" data-qty-id="${Number(product.id)}" data-qty-delta="-1">−</button>
                <b>${qty}</b>
                <button type="button" aria-label="Aumentar quantidade de ${escapeHtml(product.name)}" data-qty-id="${Number(product.id)}" data-qty-delta="1">+</button>
              </div>`}
              ${unavailable ? "" : `<span class="cart-sub">${formatMoney(Number(product.price) * qty)}</span>`}
              <button type="button" class="cart-remove" aria-label="Remover ${escapeHtml(product.name)} do carrinho" data-remove-id="${Number(product.id)}">🗑️ Remover</button>
            </div>
          </div>
        `)
        .join("");
    }

    const subtotal = getCartTotal();
    els.cartTotal.textContent = formatMoney(subtotal);
    const note = document.getElementById("cartNote");
    if (note) {
      const html = cartNoteHtml(subtotal);
      note.innerHTML = html;
      note.hidden = !html;
    }
  }

  // Avisos sob o subtotal: pedido mínimo, taxa por bairro e frete grátis
  function cartNoteHtml(subtotal) {
    if (!(subtotal > 0)) return "";
    const rules = state.rules;
    const lines = [];
    if (rules.minOrder > 0 && subtotal < rules.minOrder) {
      lines.push(`<b>Pedido mínimo ${formatMoney(rules.minOrder)}</b> em produtos — faltam ${formatMoney(rules.minOrder - subtotal)}.`);
    }
    if (rules.zones.length) {
      lines.push("A taxa de entrega depende do bairro e aparece na próxima tela.");
      if (rules.freeAbove > 0) {
        lines.push(subtotal >= rules.freeAbove
          ? "🎉 Frete grátis neste pedido!"
          : `Faltam ${formatMoney(rules.freeAbove - subtotal)} para ganhar frete grátis.`);
      }
    }
    return lines.map((l) => `<div>${l}</div>`).join("");
  }

  function getPricing() {
    return R.calcTotals(Math.round(getCartTotal() * 100), state.rules, state.zone);
  }

  // Bairros da loja no formulário de pagamento (o campo some se a loja não cobra por bairro)
  function renderZoneField() {
    const field = document.getElementById("zoneField");
    const select = document.getElementById("orderZone");
    if (!field || !select) return;
    const zones = state.rules.zones;
    field.hidden = zones.length === 0;
    select.required = zones.length > 0;
    if (state.zone && !zones.some((z) => z.name === state.zone)) state.zone = "";
    select.innerHTML = `<option value="">Escolha o bairro…</option>` + zones
      .map((z) => `<option value="${escapeHtml(z.name)}"${z.name === state.zone ? " selected" : ""}>${escapeHtml(z.name)} — ${z.fee > 0 ? formatMoney(z.fee) : "entrega grátis"}</option>`)
      .join("");
  }

  function renderCheckoutSummary() {
    const box = document.getElementById("checkoutSummary");
    const subtotal = getCartTotal();
    const pricing = getPricing();
    let total = subtotal;
    let html = `<div class="sum-row"><span>Produtos</span><span>${formatMoney(subtotal)}</span></div>`;
    if (pricing.ok) {
      total = pricing.totalCents / 100;
      if (state.rules.zones.length) {
        html += `<div class="sum-row"><span>Entrega${pricing.zone ? ` • ${escapeHtml(pricing.zone.name)}` : ""}</span><span>${pricing.freeShipping ? "Grátis" : formatMoney(pricing.feeCents / 100)}</span></div>`;
      }
    } else {
      html += `<div class="sum-warn">${escapeHtml(pricing.error)}</div>`;
    }
    if (box) box.innerHTML = html;
    els.checkoutTotal.textContent = formatMoney(total);
  }

  function renderPaymentDetails() {
    const method = state.selectedPayment;
    els.orderPayment.value = method;
    renderZoneField();
    renderCheckoutSummary();

    document.querySelectorAll("#payMethods .pay-option").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.pay === method);
    });

    if (method === "Pix") {
      els.payDetailsBox.innerHTML = `
        <div><b>Chave Pix do Supermercado Paleta:</b></div>
        <div class="pix-key-row">
          <input type="text" id="pixKeyDisplay" value="${escapeHtml(state.pixKey)}" readonly>
          <button type="button" class="btn sm" id="copyPixBtn">Copiar chave</button>
        </div>
        <label class="check-row">
          <input type="checkbox" name="pixPaid">
          <span>Já fiz o Pix (envie o comprovante no WhatsApp; a equipe confere e confirma)</span>
        </label>
      `;
      return;
    }

    if (method === "Cartão") {
      els.payDetailsBox.innerHTML = `
        <div class="field">
          <label for="cardType">Modalidade do cartão</label>
          <select id="cardType" name="cardType">
            <option value="Cartão de Débito (maquininha na entrega)">Débito na maquininha (entrega)</option>
            <option value="Cartão de Crédito (maquininha na entrega)">Crédito na maquininha (entrega)</option>
          </select>
        </div>
        <label class="check-row">
          <input type="checkbox" name="cardAlreadyPaid">
          <span>Já paguei antecipado por link (a equipe confere e confirma)</span>
        </label>
      `;
      return;
    }

    els.payDetailsBox.innerHTML = `
      <div><b>Pagamento em dinheiro físico na entrega</b></div>
      <div class="field">
        <label for="cashChange">Precisa de troco para quanto? (deixe vazio se não precisar)</label>
        <input id="cashChange" name="cashChange" type="number" min="0" step="0.01" placeholder="Ex.: 50,00 ou 100,00">
      </div>
    `;
  }

  function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add("show");
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove("show");
  }

  function buildWhatsAppMessage(order) {
    const paymentStatusLine = order.isPaid
      ? `✅ *STATUS DO PAGAMENTO:* PAGO (${order.paymentSummary})`
      : order.paymentClaimed
        ? `⏳ *STATUS DO PAGAMENTO:* CLIENTE DIZ QUE PAGOU — CONFERIR COMPROVANTE (${order.paymentSummary})`
        : `💵 *STATUS DO PAGAMENTO:* VAI PAGAR NA ENTREGA (${order.paymentSummary})`;

    const lines = [
      "*NOVO PEDIDO - SUPERMERCADO PALETA*",
      "",
      `*Pedido:* #${String(order.id).slice(-6)}`,
      `*Cliente:* ${order.name}`,
      `*Telefone:* ${order.phone}`,
      `*Endereço:* ${order.address}${order.neighborhood ? ` (${order.neighborhood})` : ""}`,
      paymentStatusLine,
      "",
      "*Lista de Produtos:*",
      ...order.items.map((item) => `• ${item.qty}x ${item.name} — ${formatMoney(item.price * item.qty)}`),
      "",
      `*Produtos:* ${formatMoney(order.subtotal)}`,
      ...(order.deliveryFee > 0 ? [`*Entrega:* ${formatMoney(order.deliveryFee)}`] : []),
      `*Total:* ${formatMoney(order.total)}`,
      `*Observações:* ${order.notes || "Nenhuma"}`,
      "",
      "_Aguardando o atendente preparar os produtos e avisar quando sair para entrega._"
    ];
    return encodeURIComponent(lines.join("\n"));
  }

  async function handleCheckoutSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const entries = getCartEntries();
    if (!entries.length) {
      showToast("Seu carrinho está vazio.");
      return;
    }
    if (entries.some((item) => item.unavailable)) {
      showToast("Há produto indisponível no carrinho. Remova-o antes de finalizar.");
      return;
    }

    // Mesma conta do servidor (rules.js): avisa antes de enviar quando falta bairro ou valor mínimo
    const pricing = getPricing();
    if (!pricing.ok) {
      showToast(pricing.error);
      return;
    }

    const formData = new FormData(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;

    // O preço e o total são recalculados no servidor: aqui só vão produto e quantidade.
    const payload = {
      name: String(formData.get("name") || "").trim(),
      phone: String(formData.get("phone") || "").trim(),
      address: String(formData.get("address") || "").trim(),
      neighborhood: state.rules.zones.length ? state.zone : "",
      consent: formData.get("consent") === "on",
      notes: String(formData.get("notes") || "").trim(),
      payment: String(formData.get("payment") || "Pix"),
      pixPaid: formData.get("pixPaid") === "on",
      cardType: String(formData.get("cardType") || ""),
      cardAlreadyPaid: formData.get("cardAlreadyPaid") === "on",
      cashChange: formData.get("cashChange") ? Number(formData.get("cashChange")) : 0,
      items: entries.map(({ product, qty }) => ({ productId: product.id, qty }))
    };

    try {
      const { order, token } = await api("/orders", { method: "POST", body: payload });

      state.myOrders.unshift({ id: order.id, token });
      persistMyOrders();
      state.myOrder = order;
      state.cart = {};
      persistCart();

      updateCartBadge();
      renderActiveTracker();
      closeModal("checkoutModal");
      form.reset();
      state.selectedPayment = "Pix";
      state.zone = "";

      if (state.sessionRole) {
        await refreshAdminOrders();
        renderAdmin();
      }

      // O pedido já está salvo no sistema. O WhatsApp é um aviso extra para o mercado.
      const waUrl = `https://wa.me/${state.whatsapp}?text=${buildWhatsAppMessage(order)}`;
      window.open(waUrl, "_blank", "noopener,noreferrer");
      showToast(storeStatus().open || state.rules.acceptOutsideHours
        ? "Pedido registrado! Acompanhe o preparo no topo da página."
        : "Pedido registrado!");
    } catch (err) {
      showToast(err.message);
      if (err.status === 409) loadCatalog().catch(() => {});
    } finally {
      submitBtn.disabled = false;
    }
  }

  /* Modal de login sempre limpo: apenas Usuário e Senha vazios */
  function openLoginModal() {
    els.loginForm.reset();
    els.loginUser.value = "";
    els.adminPass.value = "";
    openModal("loginModal");
    setTimeout(() => els.loginUser.focus(), 50);
  }

  function requestAdminAccess() {
    if (state.sessionRole) {
      showAdminSection();
      return;
    }
    openLoginModal();
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    const submitBtn = els.loginForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;

    try {
      let role;
      if (firebaseReady) {
        const enteredUser = els.loginUser.value.trim().toLowerCase();
        const email = enteredUser === "admin" ? window.PALETA_ADMIN_EMAIL : enteredUser;
        if (!email.includes("@")) throw new ApiError("Informe o e-mail cadastrado no Firebase ou use o login admin.", 400);
        const credential = await firebase.auth().signInWithEmailAndPassword(email, els.adminPass.value);
        const signedEmail = (credential.user.email || "").toLowerCase();
        if (signedEmail !== String(window.PALETA_ADMIN_EMAIL || "").toLowerCase()) {
          await firebase.auth().signOut();
          throw new ApiError("Esta conta não tem permissão de administrador.", 403);
        }
        role = "owner";
      } else {
        ({ role } = await api("/login", {
          method: "POST",
          body: { user: els.loginUser.value.trim(), password: els.adminPass.value }
        }));
      }

      state.sessionRole = role;
      state.activeSubTab = role === "owner" ? "overview" : "orders";
      loadCatalog().catch(() => {}); // a equipe passa a ver também os produtos inativos
      els.adminPass.value = "";
      closeModal("loginModal");
      await showAdminSection();
      showToast("Acesso liberado ao painel.");
    } catch (err) {
      els.adminPass.value = "";
      showToast(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function showAdminSection() {
    els.store.classList.add("hidden");
    els.admin.classList.add("active");
    renderAdmin();
    try {
      await loadAdminOrders();
      renderAdmin();
      startAdminPolling();
    } catch (err) {
      if (err.status !== 401) showToast(err.message);
    }
  }

  function closeAdminSection() {
    stopAdminPolling();
    els.admin.classList.remove("active");
    els.store.classList.remove("hidden");
    renderActiveTracker();
  }

  async function logout() {
    if (firebaseReady) {
      try { await firebase.auth().signOut(); } catch { /* sessão local será encerrada abaixo */ }
    }
    try {
      await api("/logout", { method: "POST" });
    } catch {
      /* mesmo sem rede, encerramos a tela do painel */
    }
    state.sessionRole = null;
    state.orders = [];
    resetModuleData();
    loadCatalog().catch(() => {}); // volta ao catálogo público (só produtos ativos)
  }

  async function setOrderStatus(orderId, newStatus, reason = "") {
    try {
      const updated = await api(`/admin/orders/${Number(orderId)}/status`, {
        method: "PATCH",
        body: { status: newStatus, reason },
        admin: true
      });
      state.orders = state.orders.map((o) => (Number(o.id) === Number(orderId) ? updated : o));
      // Cancelar devolve o estoque no servidor: a tela de estoque precisa recarregar
      if (newStatus === R.CANCELLED) state.stock.loaded = false;
      renderAdmin();
      showToast(`Pedido #${String(updated.id).slice(-6)} atualizado para: ${newStatus}`);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function cancelOrder(orderId) {
    const target = state.orders.find((o) => Number(o.id) === Number(orderId));
    if (!target) return;
    const reason = window.prompt(
      `Cancelar o pedido #${String(target.id).slice(-6)} de ${target.name}?\nO estoque dos itens volta sozinho.\n\nMotivo (aparece na mensagem ao cliente; pode deixar em branco):`,
      ""
    );
    if (reason === null) return;
    await setOrderStatus(orderId, R.CANCELLED, reason.trim());
  }

  async function setOrderPaid(orderId, paid) {
    try {
      const updated = await api(`/admin/orders/${Number(orderId)}/payment`, {
        method: "PATCH",
        body: { paid },
        admin: true
      });
      state.orders = state.orders.map((o) => (Number(o.id) === Number(orderId) ? updated : o));
      renderAdmin();
      showToast(paid ? "Pagamento confirmado." : "Confirmação de pagamento desfeita.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function deleteOrder(orderId) {
    const target = state.orders.find((o) => Number(o.id) === Number(orderId));
    if (!target) return;
    if (!window.confirm(`Excluir de vez o pedido cancelado #${String(target.id).slice(-6)} de ${target.name}? Isso não pode ser desfeito.`)) {
      return;
    }
    try {
      await api(`/admin/orders/${Number(orderId)}`, { method: "DELETE", admin: true });
      state.orders = state.orders.filter((o) => Number(o.id) !== Number(orderId));
      renderAdmin();
      showToast(`Pedido #${String(target.id).slice(-6)} excluído.`);
    } catch (err) {
      showToast(err.message);
    }
  }

  // Abre o WhatsApp do cliente com a mensagem do status (statusOverride = status que acabou de ser gravado)
  function notifyCustomer(orderId, statusOverride) {
    const order = state.orders.find((o) => Number(o.id) === Number(orderId));
    if (!order) return;
    const phone = R.whatsappNumber(order.phone, state.whatsapp);
    const msg = encodeURIComponent(R.customerMessage(order, statusOverride || order.status));
    window.open(`https://wa.me/${phone}?text=${msg}`, "_blank", "noopener,noreferrer");
  }

  /* ---------- Cliente: consultar pedido em outro aparelho e pedir de novo ---------- */

  async function handleLookupSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const { order, token } = await api("/orders/lookup", {
        method: "POST",
        body: { id: form.elements.namedItem("id").value, phone: form.elements.namedItem("phone").value }
      });
      state.myOrders = [{ id: order.id, token }, ...state.myOrders.filter((o) => o.id !== order.id)];
      persistMyOrders();
      state.myOrder = order;
      renderActiveTracker();
      closeModal("lookupModal");
      form.reset();
      window.scrollTo({ top: 0, behavior: "smooth" });
      showToast(`Pedido #${String(order.id).slice(-6)} encontrado.`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  function reorderFromTracker() {
    const order = state.myOrder;
    if (!order) return;
    let added = 0;
    let skipped = 0;
    for (const item of order.items) {
      const product = state.products.find((p) => Number(p.id) === Number(item.productId));
      if (!product || product.active === false || !(Number(product.price) > 0) || product.soldOut === true) {
        skipped += 1;
        continue;
      }
      const current = readCartLine(state.cart[product.id]);
      state.cart[product.id] = { qty: Math.min(99, current.qty + Number(item.qty)), product };
      added += 1;
    }
    persistCart();
    updateCartBadge();
    if (!added) {
      showToast("Nenhum item deste pedido está disponível agora.");
      return;
    }
    renderCart();
    openModal("cartModal");
    showToast(skipped ? `${added} item(ns) no carrinho; ${skipped} indisponível(is) agora.` : "Itens do pedido no carrinho!");
  }

  function openProductModal(productId = null) {
    els.productForm.reset();
    const idInput = els.productForm.elements.namedItem("id");

    if (productId !== null) {
      const product = state.products.find((p) => Number(p.id) === Number(productId));
      if (!product) return;
      idInput.value = String(product.id);
      for (const field of ["name", "price", "unit", "emoji", "category", "brand", "sku", "imageUrl"]) {
        els.productForm.elements.namedItem(field).value = product[field] ?? "";
      }
      // Categorias antigas (ex.: "Laticínios") são mostradas pelo nome atual do grupo
      const catSelect = els.productForm.elements.namedItem("category");
      if (![...catSelect.options].some((op) => op.value === product.category)) {
        const group = Object.keys(CATEGORY_GROUPS).find((g) => CATEGORY_GROUPS[g].some((n) => n.toLowerCase() === String(product.category || "").toLowerCase()));
        catSelect.value = group && [...catSelect.options].some((op) => op.value === group) ? group : "Mercearia";
      }
      els.productForm.elements.namedItem("active").checked = product.active !== false;
      els.productModalTitle.textContent = "Editar produto";
    } else {
      idInput.value = "";
      els.productModalTitle.textContent = "Novo produto";
    }

    openModal("productModal");
    setTimeout(() => {
      const nameInput = document.getElementById("prodName");
      if (nameInput) nameInput.focus();
    }, 50);
  }

  async function handleProductSubmit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const rawId = String(data.get("id") || "").trim();
    const existingId = rawId ? Number(rawId) : null;
    const name = String(data.get("name") || "").trim();
    const price = Number(data.get("price"));

    if (rawId && (!Number.isSafeInteger(existingId) || existingId <= 0)) {
      showToast("O identificador do produto é inválido.");
      return;
    }
    if (!name || !Number.isFinite(price) || price < 0) {
      showToast("Informe um nome válido e preço maior ou igual a zero.");
      return;
    }

    const payload = {
      name,
      price,
      unit: String(data.get("unit") || "").trim() || "unidade",
      emoji: String(data.get("emoji") || "").trim() || "🛍️",
      category: String(data.get("category") || "Mercearia"),
      brand: String(data.get("brand") || "").trim(),
      sku: String(data.get("sku") || "").trim(),
      imageUrl: String(data.get("imageUrl") || "").trim(),
      active: data.get("active") === "on"
    };

    try {
      const saved = firestoreReady
        ? await saveFirestoreProduct(existingId, payload)
        : existingId
          ? await api(`/admin/products/${existingId}`, { method: "PUT", body: payload, admin: true })
          : await api("/admin/products", { method: "POST", body: payload, admin: true });

      if (existingId) {
        state.products = state.products.map((p) => (Number(p.id) === existingId ? saved : p));
      } else {
        state.products.push(saved);
      }

      closeModal("productModal");
      renderCategories();
      renderProducts();
      renderAdmin();
      showToast(existingId ? "Produto atualizado." : "Produto cadastrado.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function removeProduct(productId) {
    const target = state.products.find((p) => Number(p.id) === Number(productId));
    if (!target) return;
    if (!window.confirm(`Excluir "${target.name}" do catálogo?`)) return;
    try {
      if (firestoreReady) {
        if (!isFirestoreAdmin()) throw new ApiError("Entre no painel com a conta administradora do Firebase para excluir produtos.", 403);
        await productCollection().doc(String(Number(productId))).delete();
      } else {
        await api(`/admin/products/${Number(productId)}`, { method: "DELETE", admin: true });
      }
      state.products = state.products.filter((p) => Number(p.id) !== Number(productId));
      // Não apaga silenciosamente a cópia que o cliente tem no carrinho.
      // Ela será identificada como indisponível e poderá ser removida pelo cliente.
      renderCategories();
      renderProducts();
      renderAdmin();
      updateCartBadge();
      showToast(`${target.name} removido.`);
    } catch (err) {
      showToast(err.message);
    }
  }

  // Pedido cancelado não entra no caixa: aparece só no contador de cancelados
  function computeFinancialMetrics(allOrders) {
    const ordersList = allOrders.filter((o) => o.status !== R.CANCELLED);
    const cancelled = allOrders.filter((o) => o.status === R.CANCELLED);
    let total = 0;
    let paidTotal = 0;
    let pendingDeliveryTotal = 0;
    let deliveryFees = 0;

    const byMethod = {
      Pix: { count: 0, total: 0 },
      Cartão: { count: 0, total: 0 },
      "Dinheiro físico": { count: 0, total: 0 }
    };

    for (const o of ordersList) {
      const val = Number(o.total || 0);
      total += val;
      deliveryFees += Number(o.deliveryFee || 0);
      if (o.isPaid) {
        paidTotal += val;
      } else {
        pendingDeliveryTotal += val;
      }

      const key = byMethod[o.payment] ? o.payment : "Dinheiro físico";
      byMethod[key].count += 1;
      byMethod[key].total += val;
    }

    const avgTicket = ordersList.length ? total / ordersList.length : 0;
    return {
      total, paidTotal, pendingDeliveryTotal, avgTicket, byMethod, deliveryFees,
      count: ordersList.length,
      cancelledCount: cancelled.length,
      cancelledTotal: cancelled.reduce((sum, o) => sum + Number(o.total || 0), 0)
    };
  }

  function buildDailyClosingReportText(dateIso) {
    const dayOrders = dayOrdersFor(dateIso);
    const m = computeFinancialMetrics(dayOrders);
    const formattedDate = dateIso.split("-").reverse().join("/");

    return [
      `FECHAMENTO FINANCEIRO DO DIA — SUPERMERCADO PALETA (${formattedDate})`,
      `Total de pedidos no dia: ${m.count} (cancelados, fora da conta: ${m.cancelledCount})`,
      `Dinheiro total movimentado no dia: ${formatMoney(m.total)} (inclui ${formatMoney(m.deliveryFees)} de taxas de entrega)`,
      `• Pagamento confirmado: ${formatMoney(m.paidTotal)}`,
      `• A confirmar / receber na entrega: ${formatMoney(m.pendingDeliveryTotal)}`,
      `• Ticket médio por cliente: ${formatMoney(m.avgTicket)}`,
      "",
      "Resumo por forma de pagamento:",
      `• Pix (${m.byMethod.Pix.count}x): ${formatMoney(m.byMethod.Pix.total)}`,
      `• Cartão (${m.byMethod["Cartão"].count}x): ${formatMoney(m.byMethod["Cartão"].total)}`,
      `• Dinheiro físico (${m.byMethod["Dinheiro físico"].count}x): ${formatMoney(m.byMethod["Dinheiro físico"].total)}`
    ].join("\n");
  }

  function renderSidebar() {
    const role = state.sessionRole || "company";
    const creds = ROLE_INFO[role];
    const allowedGroups = MENU_GROUPS.filter((g) => g.roles.includes(role));

    els.adminSidebar.innerHTML = `
      <div class="role-badge-box">
        <b>${escapeHtml(creds.label)}</b>
        <small>Painel de Gestão</small>
      </div>
      ${allowedGroups.map((group) => {
        const isOpen = !!state.openGroups[group.id];
        const hasActiveSub = group.items.some((item) => item.id === state.activeSubTab);
        return `
          <div class="nav-group ${isOpen ? "open" : ""}" data-group="${escapeHtml(group.id)}">
            <button type="button" class="nav-trigger ${hasActiveSub ? "active-item" : ""}" data-toggle-group="${escapeHtml(group.id)}" aria-expanded="${isOpen}">
              <span class="nav-left">
                <span class="nav-icon" aria-hidden="true">${group.icon}</span>
                <span>${escapeHtml(group.label)}</span>
              </span>
              <span class="nav-arrow" aria-hidden="true">⌄</span>
            </button>
            <div class="nav-submenu">
              ${group.items.map((sub) => `
                <button type="button" class="sub-link ${state.activeSubTab === sub.id ? "active" : ""}" data-open-subtab="${escapeHtml(sub.id)}">
                  <span>${escapeHtml(sub.label)}</span>
                  ${sub.id === "delivery_gps" && gps.status === "running" ? `<span class="tag-future rec">● GPS ligado</span>` : ""}
                </button>
              `).join("")}
            </div>
          </div>
        `;
      }).join("")}
    `;
  }

  function renderDailyClosingBlock() {
    const dayOrders = dayOrdersFor(state.reportDate);
    const dayMetrics = computeFinancialMetrics(dayOrders);
    const allMetrics = getAllMetrics();

    return `
      <div class="admin-card">
        <div class="section-head compact-lg">
          <div>
            <b>Fechamento Financeiro do Final do Dia</b>
            <p>Veja todo o dinheiro que passou nas compras dos clientes na data escolhida</p>
          </div>
          <div class="admin-header-actions">
            <input type="date" id="reportDatePicker" class="date-filter-input" value="${escapeHtml(state.reportDate)}">
            <button type="button" class="btn sm" id="copyClosingBtn">📋 Copiar fechamento do dia</button>
          </div>
        </div>

        <div class="kpi-row">
          <div class="kpi-card highlight">
            <small>Dinheiro total no final do dia</small>
            <b>${formatMoney(dayMetrics.total)}</b>
          </div>
          <div class="kpi-card">
            <small>Pagamento confirmado</small>
            <b>${formatMoney(dayMetrics.paidTotal)}</b>
          </div>
          <div class="kpi-card">
            <small>A confirmar / na entrega</small>
            <b>${formatMoney(dayMetrics.pendingDeliveryTotal)}</b>
          </div>
          <div class="kpi-card">
            <small>Compras no dia (${dayMetrics.count}) • Ticket médio</small>
            <b>${formatMoney(dayMetrics.avgTicket)}</b>
          </div>
        </div>

        <div class="pay-split-grid">
          <div class="split-box">
            <small>💠 Total em Pix (dia)</small>
            <b>${formatMoney(dayMetrics.byMethod.Pix.total)}</b>
            <span>${dayMetrics.byMethod.Pix.count} pedido(s)</span>
          </div>
          <div class="split-box">
            <small>💳 Total em Cartão (dia)</small>
            <b>${formatMoney(dayMetrics.byMethod["Cartão"].total)}</b>
            <span>${dayMetrics.byMethod["Cartão"].count} pedido(s)</span>
          </div>
          <div class="split-box">
            <small>💵 Total em Dinheiro Físico (dia)</small>
            <b>${formatMoney(dayMetrics.byMethod["Dinheiro físico"].total)}</b>
            <span>${dayMetrics.byMethod["Dinheiro físico"].count} pedido(s)</span>
          </div>
        </div>

        <div class="notice">
          <b>Acumulado geral do site (todos os dias):</b> ${formatMoney(allMetrics.total)} em ${allMetrics.count} compra(s) válida(s).
          ${dayMetrics.cancelledCount ? `<br>No dia: ${dayMetrics.cancelledCount} pedido(s) cancelado(s), ${formatMoney(dayMetrics.cancelledTotal)} fora da conta.` : ""}
        </div>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Compras detalhadas do dia (${escapeHtml(state.reportDate.split("-").reverse().join("/"))})</b>
            <p>Todas as transações financeiras dos clientes nesta data</p>
          </div>
        </div>
        ${
          dayOrders.length
            ? `
              <div class="table-wrap">
                <table class="admin-table">
                  <thead>
                    <tr>
                      <th>Pedido</th>
                      <th>Horário</th>
                      <th>Cliente</th>
                      <th>Pagamento</th>
                      <th>Situação</th>
                      <th>Valor</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${dayOrders.map((o) => `
                      <tr>
                        <td><b>#${escapeHtml(String(o.id).slice(-6))}</b></td>
                        <td>${escapeHtml(o.date)}</td>
                        <td>${escapeHtml(o.name)}</td>
                        <td>${escapeHtml(o.paymentSummary || o.payment)}</td>
                        <td>${o.status === R.CANCELLED
                          ? `<span class="pill bad">Cancelado</span>`
                          : `<span class="pill ${o.isPaid ? "paid" : "cod"}">${o.isPaid ? "Pago" : o.paymentClaimed ? "Conferir" : "Na entrega"}</span>`}</td>
                        <td>${o.status === R.CANCELLED ? `<s>${formatMoney(o.total)}</s>` : `<b>${formatMoney(o.total)}</b>`}</td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            `
            : `<div class="empty">Nenhuma compra registrada nesta data.</div>`
        }
      </div>
    `;
  }

  function renderAllSalesExtractBlock() {
    const m = getAllMetrics();
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Extrato Financeiro Completo das Compras dos Clientes</b>
            <p>Histórico total de entradas por cliente, itens comprados e forma de pagamento</p>
          </div>
          <span class="pill">Total geral (sem cancelados): ${formatMoney(m.total)}</span>
        </div>
        ${state.orders.length >= 1000 ? `<div class="notice">A lista abaixo mostra os 1.000 pedidos mais recentes. O total acima considera todo o histórico. Para ver tudo, use <b>Exportar pedidos (CSV)</b> em Configurações.</div>` : ""}
        ${
          state.orders.length
            ? `
              <div class="table-wrap">
                <table class="admin-table">
                  <thead>
                    <tr>
                      <th>#ID</th>
                      <th>Data/Hora</th>
                      <th>Cliente</th>
                      <th>Itens</th>
                      <th>Forma de Pagamento</th>
                      <th>Status Entrega</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${state.orders.map((o) => `
                      <tr>
                        <td><b>#${escapeHtml(String(o.id).slice(-6))}</b></td>
                        <td>${escapeHtml(o.date)}</td>
                        <td>${escapeHtml(o.name)}<br><small style="color:var(--muted)">${escapeHtml(o.phone)}</small></td>
                        <td>${o.items.map((i) => `${Number(i.qty)}x ${escapeHtml(i.name)}`).join(", ")}</td>
                        <td>${escapeHtml(o.paymentSummary || o.payment)}</td>
                        <td><span class="pill">${escapeHtml(o.status)}</span></td>
                        <td><b>${formatMoney(o.total)}</b></td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            `
            : `<div class="empty">Ainda não há compras registradas no sistema.</div>`
        }
      </div>
    `;
  }

  function renderTopProductsReportBlock() {
    let ranked;
    if (state.summary && Array.isArray(state.summary.topProducts)) {
      ranked = state.summary.topProducts;
    } else {
      const rankingMap = new Map();
      for (const o of state.orders) {
        if (o.status === R.CANCELLED) continue;
        for (const item of o.items || []) {
          const prev = rankingMap.get(item.name) || { name: item.name, qty: 0, revenue: 0 };
          prev.qty += Number(item.qty || 0);
          prev.revenue += Number(item.qty || 0) * Number(item.price || 0);
          rankingMap.set(item.name, prev);
        }
      }
      ranked = [...rankingMap.values()].sort((a, b) => b.revenue - a.revenue);
    }

    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Produtos Mais Pedidos e Faturamento por Item</b>
            <p>Descubra o que gera mais receita no Supermercado Paleta</p>
          </div>
        </div>
        ${
          ranked.length
            ? `
              <div class="table-wrap">
                <table class="admin-table">
                  <thead>
                    <tr>
                      <th>Posição</th>
                      <th>Produto</th>
                      <th>Qtd. Vendida</th>
                      <th>Total Gerado</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${ranked.map((r, idx) => `
                      <tr>
                        <td><b>${idx + 1}º</b></td>
                        <td>${escapeHtml(r.name)}</td>
                        <td>${r.qty} un.</td>
                        <td><b>${formatMoney(r.revenue)}</b></td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            `
            : `<div class="empty">Ainda não há vendas suficientes para montar o ranking.</div>`
        }
      </div>
    `;
  }

  function paymentPillHtml(o) {
    if (o.status === R.CANCELLED) return ""; // o selo "Cancelado" já aparece no status
    if (o.isPaid) return `<span class="pill paid">✓ Pago (confirmado)</span>`;
    if (o.paymentClaimed) return `<span class="pill low">⏳ Conferir pagamento</span>`;
    return `<span class="pill cod">💵 Pagar na entrega</span>`;
  }

  function renderOrdersBlock() {
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Fila de pedidos e preparo</b>
            <p>${state.orders.length} pedido(s) registrado(s)</p>
          </div>
        </div>
        ${
          state.orders.length
            ? state.orders
                .map((o) => {
                  const id = Number(o.id);
                  const cancelled = o.status === R.CANCELLED;
                  const feeInfo = o.deliveryFee > 0 || o.neighborhood
                    ? `<div style="font-size:12px;margin-top:4px;color:var(--brown-dark)">
                         <b>Entrega:</b> ${o.neighborhood ? `${escapeHtml(o.neighborhood)} • ` : ""}produtos ${formatMoney(o.subtotal)} + taxa ${formatMoney(o.deliveryFee)}
                       </div>`
                    : "";
                  return `
                  <div class="order-item${cancelled ? " is-cancelled" : ""}">
                    <div class="order-top">
                      <b>#${escapeHtml(String(o.id).slice(-6))} • ${escapeHtml(o.name)}</b>
                      <div class="order-badges">
                        ${paymentPillHtml(o)}
                        <span class="pill ${o.status === "A caminho (Delivery)" ? "delivery" : ""}">
                          ${escapeHtml(o.status)}
                        </span>
                      </div>
                    </div>
                    <small style="color:var(--muted)">
                      ${escapeHtml(o.date)} • Tel: ${escapeHtml(o.phone)} • Endereço: ${escapeHtml(o.address)}
                    </small>
                    <div style="font-size:12px;margin-top:4px;color:var(--brown-dark)">
                      <b>Pagamento:</b> ${escapeHtml(o.paymentSummary || o.payment)}
                    </div>
                    ${feeInfo}
                    ${o.notes ? `<div style="font-size:12px;margin-top:4px;color:var(--brown-dark)"><b>Obs.:</b> ${escapeHtml(o.notes)}</div>` : ""}
                    ${cancelled && o.cancelReason ? `<div style="font-size:12px;margin-top:4px;color:var(--danger)"><b>Motivo do cancelamento:</b> ${escapeHtml(o.cancelReason)}</div>` : ""}
                    <p style="font-size:13px;margin:8px 0">
                      ${o.items.map((i) => `${Number(i.qty)}x ${escapeHtml(i.name)}`).join(" • ")}
                    </p>
                    <b>Total: ${cancelled ? `<s>${formatMoney(o.total)}</s>` : formatMoney(o.total)}</b>
                    <div class="order-actions">
                      ${cancelled
                        ? `<button type="button" class="btn success sm" data-notify-order="${id}">📲 Avisar cancelamento no WhatsApp</button>
                           ${o.refundDue
                             ? o.refundedAt
                               ? `<span class="pill paid">💸 Devolvido</span> <button type="button" class="btn outline sm" data-refund-order="${id}" data-refunded="false">↩︎ Desfazer</button>`
                               : `<span class="pill bad">💸 Devolver ${formatMoney(o.total)} ao cliente</span> <button type="button" class="btn sm" data-refund-order="${id}" data-refunded="true">✔ Marcar como devolvido</button>`
                             : ""}
                           ${o.refundDue && !o.refundedAt ? "" : `<button type="button" class="btn danger sm" data-delete-order="${id}">🗑️ Excluir pedido cancelado</button>`}`
                        : `<button type="button" class="btn light sm" data-set-status="${id}" data-status="Preparando produtos">1. Preparar produtos</button>
                           <button type="button" class="btn sm" data-set-status="${id}" data-status="A caminho (Delivery)">2. Sinalizar: A caminho (Delivery)</button>
                           <button type="button" class="btn success sm" data-notify-delivery="${id}">🛵 Saiu para entrega + avisar no WhatsApp</button>
                           <button type="button" class="btn outline sm" data-set-status="${id}" data-status="Entregue">3. Concluir entrega</button>
                           <button type="button" class="btn light sm" data-notify-order="${id}">📲 Avisar cliente (status atual)</button>
                           ${o.isPaid
                             ? `<button type="button" class="btn outline sm" data-toggle-paid="${id}" data-paid="false">↩︎ Desfazer pagamento confirmado</button>`
                             : `<button type="button" class="btn sm" data-toggle-paid="${id}" data-paid="true">💲 Confirmar pagamento recebido</button>`}
                           ${o.status === "Entregue" ? "" : `<button type="button" class="btn danger sm" data-cancel-order="${id}">✖ Cancelar pedido</button>`}`}
                      ${o.anonymized
                        ? `<span class="pill">🔒 Dados pessoais removidos</span>`
                        : `<button type="button" class="btn light sm" data-print-order="${id}">🖨️ Imprimir comanda</button>
                           ${state.sessionRole === "owner" && (cancelled || o.status === "Entregue") ? `<button type="button" class="btn light sm" data-anon-order="${id}">🔒 Remover dados pessoais</button>` : ""}`}
                    </div>
                  </div>
                `;
                })
                .join("")
            : `<div class="empty">Ainda não há pedidos na fila.</div>`
        }
      </div>
    `;
  }

  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], next = text[i + 1];
      if (ch === '"' && quoted && next === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === ";" && !quoted) { row.push(cell.trim()); cell = ""; }
      else if ((ch === "\n" || ch === "\r") && !quoted) {
        if (ch === "\r" && next === "\n") i++;
        row.push(cell.trim()); cell = "";
        if (row.some(Boolean)) rows.push(row);
        row = [];
      } else cell += ch;
    }
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  function downloadCsvTemplate() {
    const csv = "nome;preco;unidade;categoria;marca;sku;imagem_url;emoji;ativo\nArroz branco 1kg;0;pacote 1kg;Mercearia;Marca;7890000000000;;🍚;sim\n";
    const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "modelo-produtos-paleta.csv"; a.click();
    URL.revokeObjectURL(url);
  }

  async function importProductsCsv(file) {
    const raw = await file.text();
    const rows = parseCsv(raw);
    if (rows.length < 2) throw new Error("A planilha está vazia ou sem linhas de produtos.");
    const headers = rows.shift().map((v) => v.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "_"));
    const get = (r, ...keys) => { const idx = keys.map(k => headers.indexOf(k)).find(i => i >= 0); return idx == null ? "" : (r[idx] || ""); };
    const products = rows.map((r, i) => {
      const name = get(r, "nome", "name", "produto", "product_name");
      const priceText = get(r, "preco", "price").replace(",", ".");
      const price = priceText === "" ? 0 : Number(priceText);
      if (!name) throw new Error(`Linha ${i + 2}: nome do produto não informado.`);
      if (!Number.isFinite(price) || price < 0) throw new Error(`Linha ${i + 2}: preço inválido.`);
      const activeText = get(r, "ativo", "active").toLowerCase();
      return {
        name, price, unit: get(r, "unidade", "unit") || "unidade",
        category: get(r, "categoria", "category") || "Mercearia",
        brand: get(r, "marca", "brand"), sku: get(r, "sku", "codigo") || (get(r, "id") ? `SL-${String(get(r, "id")).padStart(5, "0")}` : ""),
        imageUrl: get(r, "imagem_url", "image_url", "imagem"),
        emoji: get(r, "emoji") || "🛍️",
        active: price > 0 && !["nao", "não", "false", "0", "inativo"].includes(activeText)
      };
    });
    let inserted = 0, updated = 0;
    if (firestoreReady) {
      if (!isFirestoreAdmin()) throw new ApiError("Entre no painel com a conta administradora do Firebase para importar produtos.", 403);
      const collection = productCollection();
      const existingBySku = new Map();
      for (const product of state.products) {
        const key = String(product.sku || "").trim().toLowerCase();
        if (key) existingBySku.set(key, Number(product.id));
      }
      const seenSkus = new Set();
      let nextId = state.products.reduce((max, product) => Math.max(max, Number(product.id) || 0), FIRESTORE_PRODUCT_ID_BASE) + 1;
      const records = products.map((product) => {
        const key = String(product.sku || "").trim().toLowerCase();
        if (key && seenSkus.has(key)) throw new Error(`SKU repetido na planilha: ${product.sku}`);
        if (key) seenSkus.add(key);
        const existingId = key ? existingBySku.get(key) : null;
        const id = existingId || nextId++;
        return { ...product, id };
      });
      for (let start = 0; start < records.length; start += 450) {
        const batch = firebase.firestore().batch();
        for (const record of records.slice(start, start + 450)) {
          batch.set(collection.doc(String(record.id)), record, { merge: true });
          if (record.sku && existingBySku.has(String(record.sku).trim().toLowerCase())) updated++;
          else inserted++;
        }
        await batch.commit();
      }
      await loadCatalog();
      renderCategories(); renderProducts(); renderAdmin();
      showToast(`Importação concluída: ${inserted} novos e ${updated} atualizados.`);
      return;
    }

    for (let start = 0; start < products.length; start += 5000) {
      const batch = products.slice(start, start + 5000);
      const result = await api("/admin/products/import", { method: "POST", body: { products: batch }, admin: true });
      inserted += Number(result.inserted || 0);
      updated += Number(result.updated || 0);
    }
    await loadCatalog();
    renderCategories(); renderProducts(); renderAdmin();
    showToast(`Importação concluída: ${inserted} novos e ${updated} atualizados. Produtos sem preço ficam inativos.`);
  }

  function renderProductsBlock() {
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Catálogo de produtos</b>
            <p>${state.products.length} produto(s) cadastrado(s)</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn outline sm" id="downloadCsvTemplateBtn">Baixar modelo CSV</button>
            <label class="btn light sm" for="productCsvInput" style="cursor:pointer">Importar CSV</label>
            <input id="productCsvInput" type="file" accept=".csv,text/csv" hidden>
            <button type="button" class="btn sm" id="newProductBtn">+ Novo produto</button>
          </div>
        </div>
        <p class="muted" style="font-size:12px;margin:0 0 12px">Importe até 5.000 produtos por arquivo. Produtos sem preço ficam indisponíveis até você definir o valor. Revise nomes e categorias antes de publicar.</p>
        <input type="search" id="adminProductSearch" class="date-filter-input" placeholder="Buscar produto, marca, categoria ou código" value="${escapeHtml(state.adminProductFilter)}" autocomplete="off" style="width:100%;max-width:420px;margin:0 0 12px">
        <div id="adminProductsWrap">${renderAdminProductsTable()}</div>
      </div>
    `;
  }

  function getAdminFilteredProducts() {
    const q = state.adminProductFilter.trim().toLowerCase();
    if (!q) return state.products;
    return state.products.filter((p) =>
      [p.name, p.brand, p.category, p.sku].some((v) => String(v || "").toLowerCase().includes(q)));
  }

  function renderAdminProductsTable() {
    const all = getAdminFilteredProducts();
    if (!all.length) return `<div class="empty">Nenhum produto encontrado.</div>`;
    const totalPages = Math.ceil(all.length / PRODUCTS_PER_PAGE);
    state.adminPage.products = Math.min(Math.max(1, state.adminPage.products), totalPages);
    const start = (state.adminPage.products - 1) * PRODUCTS_PER_PAGE;
    const rows = all.slice(start, start + PRODUCTS_PER_PAGE);
    return `
      <div class="table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>Produto</th><th>Categoria</th><th>Preço</th><th>Ações</th></tr>
          </thead>
          <tbody>
            ${rows.map((p) => `
              <tr>
                <td>${escapeHtml(p.emoji || "🛍️")} ${escapeHtml(p.name)}</td>
                <td>${escapeHtml(p.category)}</td>
                <td>${Number(p.price) > 0 ? formatMoney(p.price) : "A definir"}</td>
                <td>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button type="button" class="btn light sm" data-edit-product="${Number(p.id)}">Editar</button>
                    <button type="button" class="btn danger sm" data-delete-product="${Number(p.id)}">Excluir</button>
                  </div>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      <div class="pager admin-pager">${pagerMarkup(state.adminPage.products, all.length, PRODUCTS_PER_PAGE, "data-admin-page", 'data-scope="products"')}</div>`;
  }

  const fmtNumberBR = (n) => Number(n).toFixed(2).replace(".", ",");

  function zonesToText(zones) {
    return zones.map((z) => `${z.name}; ${fmtNumberBR(z.fee)}`).join("\n");
  }

  function textToZones(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const idx = line.lastIndexOf(";");
        return idx === -1 ? { name: line, fee: 0 } : { name: line.slice(0, idx).trim(), fee: line.slice(idx + 1).trim() || 0 };
      });
  }

  function hoursToText(hours) {
    return hours.map((w) => `${w.from}-${w.to}`).join("\n");
  }

  function textToHours(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = /^(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})$/.exec(line);
        if (!m) throw new Error(`Horário inválido: "${line}". Use o formato 08:00-11:30, um por linha.`);
        return { from: m[1], to: m[2] };
      });
  }

  function renderSettingsBlock() {
    const rules = state.rules;
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Configurações de WhatsApp e Pix</b>
            <p>Defina o número que recebe os pedidos e a chave Pix exibida ao cliente</p>
          </div>
        </div>
        <form id="whatsappForm" style="max-width:400px">
          <div class="field">
            <label for="waInput">Número do WhatsApp do mercado (com DDI 55 e DDD)</label>
            <input id="waInput" name="whatsapp" value="${escapeHtml(state.whatsapp)}" placeholder="5583993685861" required>
          </div>
          <div class="field">
            <label for="pixInput">Chave Pix do Supermercado Paleta</label>
            <input id="pixInput" name="pixKey" value="${escapeHtml(state.pixKey)}" placeholder="CNPJ, telefone ou e-mail Pix" required>
          </div>
          <button type="submit" class="btn">Salvar configurações</button>
        </form>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Entrega: bairros, taxa, pedido mínimo e horários</b>
            <p>O cliente vê o mesmo cálculo que o servidor cobra. Sem bairros cadastrados, a loja atende qualquer endereço sem taxa.</p>
          </div>
        </div>
        <form id="rulesForm" class="rules-form">
          <div class="field">
            <label for="rulesZones">Bairros atendidos e taxa (um por linha: <code>Bairro; taxa</code>)</label>
            <textarea id="rulesZones" name="zones" rows="6" placeholder="Centro; 5,00&#10;Jardim das Flores; 8,00&#10;Distrito Industrial; 12,00">${escapeHtml(zonesToText(rules.zones))}</textarea>
            <small>Use taxa 0 para entrega grátis naquele bairro. Bairro fora da lista não consegue finalizar o pedido.</small>
          </div>
          <div class="rules-grid">
            <div class="field">
              <label for="rulesMin">Pedido mínimo em produtos (R$)</label>
              <input id="rulesMin" name="minOrder" type="number" min="0" step="0.01" value="${rules.minOrder}">
              <small>0 = sem pedido mínimo.</small>
            </div>
            <div class="field">
              <label for="rulesFree">Frete grátis a partir de (R$)</label>
              <input id="rulesFree" name="freeAbove" type="number" min="0" step="0.01" value="${rules.freeAbove}">
              <small>0 = sem frete grátis. Vale só quando há bairros cadastrados.</small>
            </div>
          </div>
          <div class="field">
            <label for="rulesHours">Horários de entrega (um por linha: <code>08:00-11:30</code>)</label>
            <textarea id="rulesHours" name="hours" rows="3">${escapeHtml(hoursToText(rules.hours))}</textarea>
            <small>Horário de Fortaleza. Define o aviso ABERTO/FECHADO da loja.</small>
          </div>
          <label class="check-row"><input type="checkbox" name="acceptOutsideHours"${rules.acceptOutsideHours ? " checked" : ""}> Aceitar pedidos fora do horário (a equipe atende quando abrir)</label>
          <button type="submit" class="btn" style="justify-self:start">Salvar regras de entrega</button>
        </form>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Minha senha</b>
            <p>Troque a senha do seu acesso. Mínimo de 8 caracteres.</p>
          </div>
        </div>
        <form id="passwordForm" style="max-width:400px" autocomplete="off">
          <div class="field">
            <label for="pwCurrent">Senha atual</label>
            <input id="pwCurrent" name="current" type="password" autocomplete="current-password" required>
          </div>
          <div class="field">
            <label for="pwNew">Nova senha</label>
            <input id="pwNew" name="password" type="password" autocomplete="new-password" minlength="8" required>
          </div>
          <div class="field">
            <label for="pwConfirm">Repita a nova senha</label>
            <input id="pwConfirm" name="confirm" type="password" autocomplete="new-password" minlength="8" required>
          </div>
          <button type="submit" class="btn">Trocar senha</button>
        </form>
      </div>
      ${renderExportCard()}
      ${renderPrivacyCard()}
    `;
  }

  async function submitRules(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const body = {
        zones: textToZones(form.elements.namedItem("zones").value),
        minOrder: form.elements.namedItem("minOrder").value || 0,
        freeAbove: form.elements.namedItem("freeAbove").value || 0,
        hours: textToHours(form.elements.namedItem("hours").value),
        acceptOutsideHours: form.elements.namedItem("acceptOutsideHours").checked
      };
      const saved = await api("/admin/delivery-rules", { method: "PUT", body, admin: true });
      state.rules = R.normalizeRules(saved);
      updateDeliveryStatus();
      if (typeof window.atualizarStatusLoja === "function") window.atualizarStatusLoja();
      renderCart();
      renderAdmin();
      showToast("Regras de entrega salvas.");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function submitPassword(form) {
    const current = form.elements.namedItem("current").value;
    const password = form.elements.namedItem("password").value;
    if (password !== form.elements.namedItem("confirm").value) {
      showToast("As duas senhas novas não são iguais.");
      return;
    }
    try {
      await api("/me/password", { method: "PUT", body: { current, password }, admin: true });
      form.reset();
      showToast("Senha alterada.");
    } catch (err) {
      showToast(err.message);
    }
  }

  /* ---------- Usuários e permissões (só o dono) ---------- */

  const ROLE_LABEL = { owner: "Dono (vê financeiro e usuários)", company: "Atendimento (pedidos, catálogo, estoque)" };

  async function loadUsers() {
    if (state.users.loading) return;
    state.users.loading = true;
    state.users.error = "";
    try {
      state.users.list = await api("/admin/users", { admin: true });
      state.users.loaded = true;
    } catch (err) {
      state.users.error = err.message;
    } finally {
      state.users.loading = false;
    }
    if (state.activeSubTab === "users_access" && state.sessionRole) renderAdmin();
  }

  function renderUsersBlock() {
    const u = state.users;
    if (!u.loaded) {
      if (!u.loading && !u.error) loadUsers();
      return `<div class="admin-card">${u.error
        ? `<div class="notice">Não foi possível carregar os usuários: ${escapeHtml(u.error)}</div><p style="margin:12px 0 0"><button type="button" class="btn sm" id="usersReloadBtn">Tentar de novo</button></p>`
        : `<div class="empty">Carregando usuários…</div>`}</div>`;
    }
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Usuários do painel</b>
            <p>Cada pessoa da equipe deve ter o próprio acesso. Senha com no mínimo 8 caracteres.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th>Usuário</th><th>Perfil</th><th>Ações</th></tr></thead>
            <tbody>
              ${u.list.map((user) => `
                <tr>
                  <td><b>${escapeHtml(user.username)}</b>${user.isMe ? ` <span class="pill">você</span>` : ""}</td>
                  <td>${escapeHtml(ROLE_LABEL[user.role] || user.role)}</td>
                  <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                      <button type="button" class="btn light sm" data-user-pass="${Number(user.id)}">Trocar senha</button>
                      <button type="button" class="btn outline sm" data-user-role="${Number(user.id)}" data-role="${user.role === "owner" ? "company" : "owner"}">${user.role === "owner" ? "Tornar atendimento" : "Tornar dono"}</button>
                      ${user.isMe ? "" : `<button type="button" class="btn danger sm" data-user-delete="${Number(user.id)}">Excluir</button>`}
                    </div>
                  </td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </div>
      <div class="admin-card">
        <div class="section-head compact"><div><b>Novo usuário</b><p>Use letras minúsculas, números, ponto, hífen ou sublinhado no login.</p></div></div>
        <form id="newUserForm" style="max-width:420px" autocomplete="off">
          <div class="field"><label for="nuName">Usuário (login)</label><input id="nuName" name="username" required minlength="3" maxlength="40" autocomplete="off"></div>
          <div class="field"><label for="nuPass">Senha</label><input id="nuPass" name="password" type="password" required minlength="8" autocomplete="new-password"></div>
          <div class="field"><label for="nuRole">Perfil</label>
            <select id="nuRole" name="role">
              <option value="company">${escapeHtml(ROLE_LABEL.company)}</option>
              <option value="owner">${escapeHtml(ROLE_LABEL.owner)}</option>
            </select>
          </div>
          <button type="submit" class="btn" style="justify-self:start">Criar usuário</button>
        </form>
      </div>
    `;
  }

  async function submitNewUser(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const created = await api("/admin/users", {
        method: "POST",
        body: {
          username: form.elements.namedItem("username").value,
          password: form.elements.namedItem("password").value,
          role: form.elements.namedItem("role").value
        },
        admin: true
      });
      state.users.list.push(created);
      state.users.list.sort((a, b) => a.username.localeCompare(b.username));
      renderAdmin();
      showToast(`Usuário ${created.username} criado.`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  function openUserPasswordModal(userId) {
    const user = state.users.list.find((x) => Number(x.id) === Number(userId));
    if (!user) return;
    const form = document.getElementById("userPassForm");
    form.reset();
    form.elements.namedItem("id").value = String(user.id);
    document.getElementById("userPassInfo").textContent = `Nova senha para "${user.username}".`;
    openModal("userPassModal");
    setTimeout(() => form.elements.namedItem("password").focus(), 50);
  }

  async function submitUserPassword(form) {
    try {
      await api(`/admin/users/${Number(form.elements.namedItem("id").value)}`, {
        method: "PATCH",
        body: { password: form.elements.namedItem("password").value },
        admin: true
      });
      closeModal("userPassModal");
      form.reset();
      showToast("Senha atualizada.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function changeUserRole(userId, role) {
    const user = state.users.list.find((x) => Number(x.id) === Number(userId));
    if (!user) return;
    if (!window.confirm(`Mudar "${user.username}" para ${role === "owner" ? "Dono" : "Atendimento"}?`)) return;
    try {
      await api(`/admin/users/${Number(userId)}`, { method: "PATCH", body: { role }, admin: true });
      user.role = role;
      renderAdmin();
      showToast("Perfil atualizado.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function deleteUser(userId) {
    const user = state.users.list.find((x) => Number(x.id) === Number(userId));
    if (!user) return;
    if (!window.confirm(`Excluir o usuário "${user.username}"? O acesso dele cai na hora.`)) return;
    try {
      await api(`/admin/users/${Number(userId)}`, { method: "DELETE", admin: true });
      state.users.list = state.users.list.filter((x) => Number(x.id) !== Number(userId));
      renderAdmin();
      showToast("Usuário excluído.");
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderAlertsBlock() {
    const a = state.alerts;
    if (!a) return "";
    const items = [];
    if (a.newOrders) items.push(`🔔 <b>${a.newOrders}</b> pedido(s) novo(s) esperando atendimento`);
    if (a.paymentsToCheck) items.push(`💠 <b>${a.paymentsToCheck}</b> pagamento(s) para conferir no banco`);
    if (a.pendingRefunds) items.push(`💸 <b>${a.pendingRefunds}</b> devolução(ões) pendente(s) de pedidos cancelados`);
    if (a.lowStock && a.lowStock.length) {
      const names = a.lowStock.slice(0, 6).map((p) => `${escapeHtml(p.name)} (${p.qty})`).join(", ");
      items.push(`📦 <b>${a.lowStock.length}</b> produto(s) com estoque baixo ou zerado: ${names}${a.lowStock.length > 6 ? "…" : ""}`);
    }
    if (!items.length) return "";
    return `<div class="admin-card alerts-card" id="alertsCard"><b>Atenção agora</b><ul>${items.map((t) => `<li>${t}</li>`).join("")}</ul></div>`;
  }

  /* ---------- Comanda para imprimir (impressora térmica 80mm ou papel comum) ---------- */
  function printOrderTicket(orderId) {
    const o = state.orders.find((x) => Number(x.id) === Number(orderId));
    if (!o) return;
    const line = (a, b) => `<div class="l"><span>${a}</span><span>${b}</span></div>`;
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Pedido #${escapeHtml(String(o.id))}</title>
<style>
@page{size:80mm auto;margin:3mm}
body{font:12px/1.35 "Courier New",monospace;width:74mm;margin:0;color:#000}
h1{font-size:15px;margin:0 0 4px;text-align:center}
.c{text-align:center}.hr{border-top:1px dashed #000;margin:6px 0}
.l{display:flex;justify-content:space-between;gap:6px}.b{font-weight:bold}.big{font-size:14px}
</style></head><body>
<h1>SUPERMERCADO PALETA</h1>
<div class="c">Pedido #${escapeHtml(String(o.id))} • ${escapeHtml(o.date)}</div>
<div class="hr"></div>
<div class="b">${escapeHtml(o.name)}</div>
<div>WhatsApp: ${escapeHtml(o.phone)}</div>
<div>${escapeHtml(o.address)}</div>
${o.neighborhood ? `<div>Bairro: ${escapeHtml(o.neighborhood)}</div>` : ""}
${o.notes ? `<div>Obs.: ${escapeHtml(o.notes)}</div>` : ""}
<div class="hr"></div>
${o.items.map((i) => line(`${Number(i.qty)}x ${escapeHtml(i.name)}`, formatMoney(Number(i.qty) * Number(i.price)))).join("")}
<div class="hr"></div>
${line("Produtos", formatMoney(o.subtotal))}
${line("Taxa de entrega", formatMoney(o.deliveryFee))}
<div class="l b big"><span>TOTAL</span><span>${formatMoney(o.total)}</span></div>
<div class="hr"></div>
<div>Pagamento: ${escapeHtml(o.paymentSummary || o.payment)}</div>
<div class="b">${o.isPaid ? "PAGO" : o.paymentClaimed ? "CONFERIR PIX" : "RECEBER NA ENTREGA"}</div>
</body></html>`;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(frame);
    const doc = frame.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch {
        showToast("Não foi possível abrir a impressão neste aparelho.");
      }
      setTimeout(() => frame.remove(), 60000);
    }, 200);
  }

  async function setOrderRefunded(orderId, refunded) {
    try {
      const updated = await api(`/admin/orders/${Number(orderId)}/refund`, { method: "PATCH", body: { refunded }, admin: true });
      state.orders = state.orders.map((o) => (Number(o.id) === Number(orderId) ? updated : o));
      loadAdminOrders().then(() => renderAdmin()).catch(() => {});
      renderAdmin();
      showToast(refunded ? "Devolução registrada." : "Devolução marcada como pendente de novo.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function anonymizeOrder(orderId) {
    const target = state.orders.find((o) => Number(o.id) === Number(orderId));
    if (!target) return;
    if (!window.confirm(`Remover nome, telefone e endereço do pedido #${String(target.id).slice(-6)}? O valor e os itens continuam nos relatórios. Isso não pode ser desfeito.`)) return;
    try {
      const updated = await api(`/admin/orders/${Number(orderId)}/anonymize`, { method: "POST", admin: true });
      state.orders = state.orders.map((o) => (Number(o.id) === Number(orderId) ? updated : o));
      renderAdmin();
      showToast("Dados pessoais removidos.");
    } catch (err) {
      showToast(err.message);
    }
  }

  /* ---------- Privacidade (LGPD) e histórico ---------- */
  async function loadPrivacy() {
    if (state.privacy.loaded || state.sessionRole !== "owner") return;
    state.privacy.loaded = true;
    try {
      const r = await api("/admin/privacy", { admin: true });
      state.privacy.months = r.retentionMonths;
      // Atualiza só o campo (sem redesenhar a tela) para não apagar o que a pessoa já digitou
      const input = document.getElementById("retentionMonths");
      if (input && document.activeElement !== input && input.value === "0") input.value = String(r.retentionMonths);
    } catch {
      state.privacy.loaded = false;
    }
  }

  async function submitPrivacy(form) {
    const months = Number(form.elements.namedItem("retentionMonths").value);
    try {
      const r = await api("/admin/privacy", { method: "PUT", body: { retentionMonths: months }, admin: true });
      state.privacy.months = r.retentionMonths;
      showToast(r.retentionMonths ? `Dados antigos serão removidos após ${r.retentionMonths} meses.` : "Remoção automática desligada.");
    } catch (err) {
      showToast(err.message);
    }
  }

  async function loadAudit() {
    if (state.audit.loading) return;
    state.audit.loading = true;
    state.audit.error = "";
    try {
      state.audit.list = await api("/admin/audit?limit=300", { admin: true });
      state.audit.loaded = true;
    } catch (err) {
      state.audit.error = err.message;
    } finally {
      state.audit.loading = false;
    }
    if (state.activeSubTab === "audit" && state.sessionRole) renderAdmin();
  }

  const AUDIT_LABEL = {
    login: "Entrou no painel", "login.falha": "Tentativa de login falhou", "pedido.status": "Mudou status do pedido",
    "pedido.cancelar": "Cancelou pedido", "pedido.pago": "Confirmou pagamento", "pedido.pago_desfeito": "Desfez pagamento",
    "pedido.excluir": "Excluiu pedido", "pedido.reembolso": "Registrou devolução", "pedido.reembolso_desfeito": "Desfez devolução",
    "regras.entrega": "Alterou regras de entrega", "usuario.criar": "Criou usuário", "usuario.perfil": "Mudou perfil de usuário",
    "usuario.senha": "Redefiniu senha de usuário", "usuario.excluir": "Excluiu usuário", "senha.trocar": "Trocou a própria senha",
    "produto.criar": "Criou produto", "produto.editar": "Editou produto", "produto.importar": "Importou planilha",
    "produto.excluir": "Excluiu produto", "config.loja": "Alterou WhatsApp/Pix", "estoque.entrada": "Entrada de estoque",
    "estoque.saida": "Saída de estoque", "estoque.ajuste": "Contagem de estoque", "estoque.excluir_mov": "Desfez movimentação",
    "estoque.config": "Alterou controle de estoque", "exportar.pedidos": "Exportou pedidos", "exportar.produtos": "Exportou produtos",
    "lgpd.anonimizar": "Removeu dados pessoais", "lgpd.retencao": "Remoção automática de dados antigos", "lgpd.prazo": "Alterou prazo de retenção"
  };

  function renderAuditBlock() {
    const a = state.audit;
    if (!a.loaded && !a.loading && !a.error) loadAudit();
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Histórico de ações</b>
            <p>Quem fez o quê no painel (últimas 300 ações)</p>
          </div>
          <button type="button" class="btn light sm" id="auditReloadBtn">↻ Atualizar</button>
        </div>
        ${a.error ? `<div class="notice">${escapeHtml(a.error)}</div>` : ""}
        ${a.loaded && a.list.length ? `
          <div class="table-wrap"><table class="admin-table">
            <thead><tr><th>Quando</th><th>Quem</th><th>O que</th><th>Alvo</th><th>Detalhe</th></tr></thead>
            <tbody>${a.list.map((r) => `
              <tr><td>${escapeHtml(r.date)}</td><td>${escapeHtml(r.username || "—")}</td>
              <td>${escapeHtml(AUDIT_LABEL[r.action] || r.action)}</td><td>${escapeHtml(r.target)}</td><td>${escapeHtml(r.detail)}</td></tr>`).join("")}
            </tbody></table></div>`
          : a.loading || !a.loaded ? `<div class="empty">Carregando…</div>` : `<div class="empty">Nenhuma ação registrada ainda.</div>`}
      </div>`;
  }

  function renderExportCard() {
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Exportar dados (planilha CSV)</b>
            <p>Abre no Excel ou Google Planilhas. Serve também como cópia de segurança.</p>
          </div>
        </div>
        <form method="get" action="/api/admin/export/orders.csv" class="rules-grid" id="exportOrdersForm">
          <div class="field"><label for="expFrom">De (opcional)</label><input id="expFrom" name="from" type="date"></div>
          <div class="field"><label for="expTo">Até (opcional)</label><input id="expTo" name="to" type="date"></div>
          <button type="submit" class="btn sm" style="align-self:end;justify-self:start">⬇ Exportar pedidos (CSV)</button>
        </form>
        <p style="margin-top:12px"><a class="btn light sm" href="/api/admin/export/products.csv" id="exportProductsLink">⬇ Exportar produtos (CSV)</a></p>
      </div>`;
  }

  function renderPrivacyCard() {
    if (state.sessionRole !== "owner") return "";
    loadPrivacy();
    return `
      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Privacidade dos clientes (LGPD)</b>
            <p>Apaga nome, telefone e endereço de pedidos antigos já entregues ou cancelados. Valores e itens continuam nos relatórios.</p>
          </div>
        </div>
        <form id="privacyForm" style="max-width:400px">
          <div class="field">
            <label for="retentionMonths">Remover dados pessoais após quantos meses? (0 = nunca; mínimo 6)</label>
            <input id="retentionMonths" name="retentionMonths" type="number" min="0" max="120" step="1" value="${Number(state.privacy.months) || 0}">
          </div>
          <button type="submit" class="btn sm">Salvar prazo</button>
        </form>
        <p style="font-size:12px;color:var(--muted);margin-top:10px">Você também pode remover os dados de um pedido específico na lista de pedidos (botão “Remover dados pessoais”).</p>
      </div>`;
  }

  function renderOverviewBlock() {
    const todayOrders = state.orders.filter((o) => getOrderIsoDate(o) === getTodayIsoLocal());
    const todayMetrics = computeFinancialMetrics(todayOrders);
    const allMetrics = getAllMetrics();
    const onWayCount = state.orders.filter((o) => o.status === "A caminho (Delivery)").length;

    return `
      <div class="kpi-row">
        <div class="kpi-card highlight">
          <small>Dinheiro total de hoje</small>
          <b>${formatMoney(todayMetrics.total)}</b>
        </div>
        <div class="kpi-card">
          <small>Total acumulado no site</small>
          <b>${formatMoney(allMetrics.total)}</b>
        </div>
        <div class="kpi-card">
          <small>A caminho (Delivery)</small>
          <b>${onWayCount}</b>
        </div>
        <div class="kpi-card">
          <small>Pedidos registrados</small>
          <b>${state.summary ? state.summary.count + state.summary.cancelledCount : state.orders.length}</b>
        </div>
      </div>
      ${renderAlertsBlock()}
      ${renderOrdersBlock()}
    `;
  }

  /* ================================================================ */
  /* Estoque                                                          */
  /* ================================================================ */

  const STOCK_KIND_LABEL = { entrada: "Entrada", saida: "Saída", ajuste: "Contagem", venda: "Venda online", estorno: "Estorno (cancelamento)" };
  const STOCK_ROW_LIMIT = PRODUCTS_PER_PAGE; // linhas por página na tabela de estoque

  // Ao sair/expirar a sessão: limpa os dados do estoque/delivery e guarda o percurso de GPS em andamento
  function resetModuleData() {
    state.stock = { products: [], movements: [], loaded: false, loading: false, error: "", filter: "", status: "all" };
    state.users = { list: [], loaded: false, loading: false, error: "" };
    state.audit = { list: [], loaded: false, loading: false, error: "" };
    state.privacy = { months: 0, loaded: false };
    state.summary = null;
    state.alerts = null;
    state.dayOrders = {};
    state.delivery.trips = [];
    state.delivery.loaded = false;
    state.delivery.loading = false;
    state.delivery.error = "";
    if (gps.status === "running") {
      gps.elapsedBase = gpsElapsedMs();
      gps.runSince = null;
      gps.status = "paused";
    }
    gpsStopWatch();
    gpsPersist();
  }

  function fmtInt(n) {
    return Number(n || 0).toLocaleString("pt-BR");
  }

  function stockStatus(p) {
    if (!p.trackStock) return { id: "off", label: "Sem controle", cls: "off" };
    if (p.stockQty <= 0) return { id: "zero", label: "Esgotado", cls: "bad" };
    if (p.stockMin > 0 && p.stockQty <= p.stockMin) return { id: "low", label: "Estoque baixo", cls: "low" };
    return { id: "ok", label: "OK", cls: "paid" };
  }

  function getFilteredStock() {
    const q = state.stock.filter.trim().toLowerCase();
    const wanted = state.stock.status;
    return state.stock.products.filter((p) => {
      const st = stockStatus(p).id;
      if (wanted === "attention" && st !== "low" && st !== "zero") return false;
      if (["low", "zero", "ok", "off"].includes(wanted) && st !== wanted) return false;
      if (!q) return true;
      return [p.name, p.brand, p.sku, p.category].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }

  async function loadStock() {
    if (state.stock.loading) return;
    state.stock.loading = true;
    state.stock.error = "";
    try {
      const data = await api("/admin/stock", { admin: true });
      state.stock.products = data.products;
      state.stock.movements = data.movements;
      state.stock.loaded = true;
    } catch (err) {
      state.stock.error = err.message;
    } finally {
      state.stock.loading = false;
    }
    if (state.activeSubTab === "stock" && state.sessionRole) renderAdmin();
  }

  function renderStockTable() {
    const all = getFilteredStock();
    if (!all.length) {
      return `<div class="empty">Nenhum produto encontrado com esse filtro.</div>`;
    }
    const totalPages = Math.ceil(all.length / STOCK_ROW_LIMIT);
    state.adminPage.stock = Math.min(Math.max(1, state.adminPage.stock), totalPages);
    const rows = all.slice((state.adminPage.stock - 1) * STOCK_ROW_LIMIT, state.adminPage.stock * STOCK_ROW_LIMIT);
    return `
      <table class="admin-table">
        <thead>
          <tr><th>Produto</th><th>Categoria</th><th>Estoque</th><th>Mínimo</th><th>Situação</th><th>Ações</th></tr>
        </thead>
        <tbody>
          ${rows.map((p) => {
            const st = stockStatus(p);
            return `
              <tr>
                <td>${escapeHtml(p.emoji || "🛍️")} <b>${escapeHtml(p.name)}</b>${p.sku ? `<br><small class="muted">${escapeHtml(p.sku)}</small>` : ""}</td>
                <td>${escapeHtml(p.category)}</td>
                <td class="stock-qty ${st.id === "zero" ? "is-zero" : st.id === "low" ? "is-low" : ""}">${p.trackStock ? fmtInt(p.stockQty) : "—"}</td>
                <td>${p.trackStock && p.stockMin > 0 ? fmtInt(p.stockMin) : "—"}</td>
                <td><span class="pill ${st.cls}">${escapeHtml(st.label)}</span></td>
                <td>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button type="button" class="btn sm" data-stock-move="${Number(p.id)}">Movimentar</button>
                    <button type="button" class="btn light sm" data-stock-settings="${Number(p.id)}">Controle</button>
                  </div>
                </td>
              </tr>`;
          }).join("")}
        </tbody>
      </table>
      <div class="pager admin-pager">${pagerMarkup(state.adminPage.stock, all.length, STOCK_ROW_LIMIT, "data-admin-page", 'data-scope="stock"')}</div>
    `;
  }

  function renderStockBlock() {
    const s = state.stock;
    if (!s.loaded) {
      if (!s.loading && !s.error) loadStock();
      return `
        <div class="admin-card">
          ${s.error
            ? `<div class="notice">Não foi possível carregar o estoque: ${escapeHtml(s.error)}</div>
               <p style="margin:12px 0 0"><button type="button" class="btn sm" id="stockReloadBtn">Tentar de novo</button></p>`
            : `<div class="empty">Carregando estoque…</div>`}
        </div>`;
    }

    const tracked = s.products.filter((p) => p.trackStock);
    const low = tracked.filter((p) => stockStatus(p).id === "low").length;
    const zero = tracked.filter((p) => stockStatus(p).id === "zero").length;
    const units = tracked.reduce((sum, p) => sum + Math.max(0, p.stockQty), 0);

    const newestMovementByProduct = new Set();
    const history = s.movements.length
      ? `<table class="admin-table">
          <thead><tr><th>Quando</th><th>Produto</th><th>Tipo</th><th>Mudança</th><th>Saldo</th><th>Observação</th><th>Ação</th></tr></thead>
          <tbody>
            ${s.movements.map((m) => {
              const isLatestForProduct = !newestMovementByProduct.has(Number(m.productId));
              newestMovementByProduct.add(Number(m.productId));
              const canDelete = isLatestForProduct && m.kind !== "venda" && m.kind !== "estorno";
              return `
              <tr>
                <td>${escapeHtml(m.date)}</td>
                <td>${escapeHtml(m.productName)}</td>
                <td><span class="pill ${m.kind === "entrada" ? "paid" : m.kind === "venda" ? "delivery" : m.kind === "estorno" ? "paid" : "cod"}">${escapeHtml(STOCK_KIND_LABEL[m.kind] || m.kind)}</span></td>
                <td class="${m.delta < 0 ? "neg" : "pos"}">${m.delta > 0 ? "+" : ""}${fmtInt(m.delta)}</td>
                <td>${fmtInt(m.balance)}</td>
                <td>${escapeHtml(m.note || "")}${m.username && m.username !== "loja" ? ` <small class="muted">(${escapeHtml(m.username)})</small>` : ""}</td>
                <td>${canDelete ? `<button type="button" class="btn danger sm" data-delete-stock-movement="${Number(m.id)}" title="Excluir e estornar esta movimentação">Excluir</button>` : m.kind === "venda" || m.kind === "estorno" ? `<small class="muted">Automático</small>` : `<small class="muted">—</small>`}</td>
              </tr>`; }).join("")}
          </tbody>
        </table>`
      : `<div class="empty">Nenhuma movimentação ainda. Registre uma entrada para começar.</div>`;

    return `
      <div class="kpi-row">
        <div class="kpi-card highlight"><small>Produtos com estoque controlado</small><b>${fmtInt(tracked.length)}</b></div>
        <div class="kpi-card"><small>Estoque baixo</small><b>${fmtInt(low)}</b></div>
        <div class="kpi-card"><small>Esgotados</small><b>${fmtInt(zero)}</b></div>
        <div class="kpi-card"><small>Unidades em estoque</small><b>${fmtInt(units)}</b></div>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div>
            <b>Estoque dos produtos</b>
            <p>A loja baixa o estoque sozinha a cada pedido. Produto "Sem controle" continua sempre à venda.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input type="search" id="stockSearch" class="date-filter-input" placeholder="Buscar produto ou código" value="${escapeHtml(s.filter)}" autocomplete="off">
            <select id="stockStatusFilter" class="date-filter-input" aria-label="Filtrar por situação">
              ${[["all", "Todos"], ["attention", "Baixo ou esgotado"], ["low", "Estoque baixo"], ["zero", "Esgotado"], ["ok", "OK"], ["off", "Sem controle"]]
                .map(([v, label]) => `<option value="${v}" ${s.status === v ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="table-wrap" id="stockTableWrap">${renderStockTable()}</div>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div><b>Últimas movimentações</b><p>Entradas, saídas, contagens e vendas da loja online. Você pode excluir a movimentação manual mais recente de cada produto.</p></div>
        </div>
        <div class="table-wrap">${history}</div>
      </div>
    `;
  }

  async function deleteStockMovement(movementId) {
    const movement = state.stock.movements.find((m) => Number(m.id) === Number(movementId));
    if (!movement) return;
    const confirmed = window.confirm(`Excluir a movimentação de ${movement.productName}? O saldo do estoque será estornado.`);
    if (!confirmed) return;
    try {
      await api(`/admin/stock/movements/${Number(movementId)}`, { method: "DELETE", admin: true });
      state.stock.loaded = false;
      await loadStock();
      loadCatalog().catch(() => {});
      showToast("Movimentação excluída e estoque estornado.");
    } catch (err) {
      showToast(err.message);
    }
  }

  function openStockModal(productId) {
    const p = state.stock.products.find((x) => Number(x.id) === Number(productId));
    if (!p) return;
    const form = document.getElementById("stockForm");
    form.reset();
    form.elements.namedItem("id").value = String(p.id);
    document.getElementById("stockModalTitle").textContent = p.name;
    document.getElementById("stockModalInfo").textContent = p.trackStock
      ? `Estoque atual: ${fmtInt(p.stockQty)} (${p.unit || "unidade"}). Movimentar liga o controle deste produto.`
      : `Este produto ainda está sem controle. Ao registrar, o controle é ligado com o saldo que você informar.`;
    syncStockKindLabel();
    openModal("stockModal");
    form.elements.namedItem("qty").focus();
  }

  function syncStockKindLabel() {
    const kind = document.getElementById("stockKind").value;
    document.getElementById("stockQtyLabel").textContent =
      kind === "entrada" ? "Quantidade que chegou" : kind === "saida" ? "Quantidade que saiu" : "Estoque contado agora";
  }

  function openStockSettings(productId) {
    const p = state.stock.products.find((x) => Number(x.id) === Number(productId));
    if (!p) return;
    const form = document.getElementById("stockSettingsForm");
    form.elements.namedItem("id").value = String(p.id);
    form.elements.namedItem("trackStock").checked = p.trackStock;
    form.elements.namedItem("stockMin").value = String(p.stockMin || 0);
    document.getElementById("stockSettingsTitle").textContent = p.name;
    document.getElementById("stockSettingsInfo").textContent = p.trackStock
      ? `Estoque atual: ${fmtInt(p.stockQty)}.`
      : p.stockQty <= 0
        ? "Atenção: o saldo deste produto é 0. Se ligar o controle agora, a loja mostra \"Esgotado\" até você registrar uma entrada."
        : `Saldo guardado: ${fmtInt(p.stockQty)}.`;
    openModal("stockSettingsModal");
  }

  async function submitStockMove(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const id = Number(form.elements.namedItem("id").value);
      const kind = form.elements.namedItem("kind").value;
      const raw = form.elements.namedItem("qty").value;
      await api(`/admin/stock/${id}/move`, {
        method: "POST",
        body: { kind, qty: raw === "" ? NaN : Number(raw), note: form.elements.namedItem("note").value },
        admin: true
      });
      closeModal("stockModal");
      await loadStock();
      loadCatalog().catch(() => {});
      showToast("Estoque atualizado.");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function submitStockSettings(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const id = Number(form.elements.namedItem("id").value);
      await api(`/admin/stock/${id}/settings`, {
        method: "PUT",
        body: {
          trackStock: form.elements.namedItem("trackStock").checked,
          stockMin: Number(form.elements.namedItem("stockMin").value || 0)
        },
        admin: true
      });
      closeModal("stockSettingsModal");
      await loadStock();
      loadCatalog().catch(() => {});
      showToast("Controle de estoque salvo.");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  /* ================================================================ */
  /* GPS e gasolina do delivery                                        */
  /* ================================================================ */

  const GPS_KEY = "paleta_gps_trip";
  const GPS_MAX_ACCURACY_M = 50; // ignora leituras com sinal pior que isso
  const GPS_MAX_SPEED_MS = 42; // ~150 km/h: acima disso é salto de GPS, não é percurso
  const GPS_MAX_POINTS = 1000;

  const gps = {
    status: "idle", // idle | running | paused
    finishing: false,
    watchId: null,
    points: [], // [lat, lon] só para desenhar o trajeto
    distanceM: 0,
    last: null,
    accuracy: null,
    speedMs: null,
    startedAt: null,
    elapsedBase: 0,
    runSince: null,
    error: "",
    ticker: null,
    wakeLock: null,
    restored: false
  };

  function gpsPersist() {
    try {
      if (gps.status === "idle") {
        localStorage.removeItem(GPS_KEY);
        return;
      }
      localStorage.setItem(GPS_KEY, JSON.stringify({
        startedAt: gps.startedAt,
        distanceM: gps.distanceM,
        elapsedMs: gpsElapsedMs(),
        points: gps.points
      }));
    } catch {
      /* armazenamento indisponível: o percurso segue só na memória */
    }
  }

  function gpsRestore() {
    if (gps.restored) return;
    gps.restored = true;
    try {
      const raw = localStorage.getItem(GPS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || !Number.isFinite(saved.distanceM)) return;
      gps.startedAt = saved.startedAt || new Date().toISOString();
      gps.distanceM = Math.max(0, saved.distanceM);
      gps.elapsedBase = Math.max(0, Number(saved.elapsedMs) || 0);
      gps.points = Array.isArray(saved.points) ? saved.points.slice(-GPS_MAX_POINTS) : [];
      gps.status = "paused"; // ao reabrir a página, o percurso volta pausado
    } catch {
      /* ignora dados corrompidos */
    }
  }

  function gpsReset() {
    gpsStopWatch();
    Object.assign(gps, {
      status: "idle", finishing: false, points: [], distanceM: 0, last: null, accuracy: null,
      speedMs: null, startedAt: null, elapsedBase: 0, runSince: null, error: ""
    });
    gpsPersist();
  }

  function gpsElapsedMs() {
    return gps.elapsedBase + (gps.runSince ? Date.now() - gps.runSince : 0);
  }

  function haversineM(a, b) {
    const R = 6371008.8;
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function gpsOnFix(pos) {
    const { latitude: lat, longitude: lon, accuracy, speed } = pos.coords;
    gps.accuracy = accuracy;
    gps.speedMs = Number.isFinite(speed) ? speed : null;
    gps.error = "";
    const cur = { lat, lon, t: pos.timestamp || Date.now() };

    if (accuracy <= GPS_MAX_ACCURACY_M) {
      if (!gps.last) {
        gps.last = cur;
        gps.points.push([lat, lon]);
      } else {
        const d = haversineM(gps.last, cur);
        const dt = (cur.t - gps.last.t) / 1000;
        // Parado, o GPS "treme" alguns metros: só conta o movimento que passa dessa margem
        const minStep = Math.max(8, accuracy * 0.6);
        const jump = dt > 0 && d / dt > GPS_MAX_SPEED_MS;
        if (d >= minStep && !jump) {
          gps.distanceM += d;
          gps.last = cur;
          gps.points.push([lat, lon]);
          if (gps.points.length > GPS_MAX_POINTS) {
            gps.points = gps.points.filter((_, i, arr) => i % 2 === 0 || i === arr.length - 1);
          }
          gpsPersist();
        }
      }
    }
    gpsUpdateLive();
  }

  function gpsOnError(err) {
    if (err.code === 1) {
      gps.error = "Permissão de localização negada. Libere o acesso à localização para este site no navegador e toque em Retomar.";
      gpsPause();
      return;
    }
    gps.error = err.code === 3
      ? "Procurando sinal de GPS… vá para um local aberto."
      : "Sem sinal de GPS no momento. O percurso continua assim que o sinal voltar.";
    gpsUpdateLive();
  }

  function gpsStopWatch() {
    if (gps.watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(gps.watchId);
    gps.watchId = null;
    clearInterval(gps.ticker);
    gps.ticker = null;
    if (gps.wakeLock) {
      gps.wakeLock.release().catch(() => {});
      gps.wakeLock = null;
    }
  }

  async function gpsRequestWakeLock() {
    try {
      if ("wakeLock" in navigator && gps.status === "running" && !gps.wakeLock) {
        gps.wakeLock = await navigator.wakeLock.request("screen");
        gps.wakeLock.addEventListener("release", () => { gps.wakeLock = null; });
      }
    } catch {
      /* sem wake lock: o aparelho pode apagar a tela */
    }
  }

  function gpsStart() {
    if (!navigator.geolocation) {
      gps.error = "Este navegador não tem GPS. Use o lançamento manual de km.";
      renderAdmin();
      return;
    }
    if (!window.isSecureContext) {
      gps.error = "O GPS só funciona em endereço seguro (https://) ou em localhost. Abra o painel pelo link publicado.";
      renderAdmin();
      return;
    }
    if (gps.status === "idle") {
      Object.assign(gps, { points: [], distanceM: 0, elapsedBase: 0, startedAt: new Date().toISOString() });
    }
    gps.status = "running";
    gps.finishing = false;
    gps.error = "";
    gps.last = null; // o trecho andado com o GPS pausado não é contado
    gps.runSince = Date.now();
    gps.watchId = navigator.geolocation.watchPosition(gpsOnFix, gpsOnError, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 20000
    });
    gps.ticker = setInterval(gpsUpdateLive, 1000);
    gpsRequestWakeLock();
    gpsPersist();
    renderAdmin();
  }

  function gpsPause() {
    if (gps.status === "running") {
      gps.elapsedBase = gpsElapsedMs();
      gps.runSince = null;
      gps.status = "paused";
    }
    gpsStopWatch();
    gps.last = null;
    gpsPersist();
    renderAdmin();
  }

  function gpsBeginFinish() {
    if (gps.status === "running") gpsPause();
    gps.finishing = true;
    renderAdmin();
  }

  function gpsDiscard() {
    if (!window.confirm("Descartar este percurso? A distância medida será perdida.")) return;
    gpsReset();
    renderAdmin();
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      gpsRequestWakeLock();
      gpsUpdateLive();
    }
  });

  function fmtKm(km) {
    return `${Number(km || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
  }

  function fmtLiters(l) {
    return `${Number(l || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`;
  }

  function fmtDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(total / 3600)).padStart(2, "0");
    const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const s = String(total % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function fmtDay(iso) {
    const [y, m, d] = String(iso).split("-").map(Number);
    if (!y || !m || !d) return String(iso);
    const wd = new Date(y, m - 1, d).toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
    return `${wd}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
  }

  function isoFromDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function lastDays(n) {
    const now = new Date();
    return Array.from({ length: n }, (_, i) => isoFromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
  }

  function fuelCost(km) {
    const cfg = state.delivery.config;
    return (km / cfg.kmPerLiter) * cfg.fuelPrice;
  }

  function buildTraceSvg() {
    const pts = gps.points;
    if (pts.length < 2) {
      return `<div class="gps-trace-empty">O trajeto aparece aqui assim que você começar a andar.</div>`;
    }
    const W = 320, H = 170, PAD = 14;
    const lats = pts.map((p) => p[0]);
    const lons = pts.map((p) => p[1]);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    const w = Math.max((maxLon - minLon) * k, 1e-6);
    const h = Math.max(maxLat - minLat, 1e-6);
    const scale = Math.min((W - PAD * 2) / w, (H - PAD * 2) / h);
    const offX = (W - w * scale) / 2;
    const offY = (H - h * scale) / 2;
    const xy = (p) => [offX + (p[1] - minLon) * k * scale, offY + (maxLat - p[0]) * scale];
    const line = pts.map((p) => xy(p).map((v) => v.toFixed(1)).join(",")).join(" ");
    const [sx, sy] = xy(pts[0]);
    const [ex, ey] = xy(pts[pts.length - 1]);
    return `
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trajeto percorrido até agora">
        <polyline class="gps-line" points="${line}" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        <circle class="gps-dot-start" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="5"><title>Saída</title></circle>
        <circle class="gps-dot-now" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="6" stroke-width="2"><title>Posição atual</title></circle>
      </svg>`;
  }

  function gpsUpdateLive() {
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el && el.textContent !== text) el.textContent = text;
    };
    const km = gps.distanceM / 1000;
    set("gpsKm", fmtKm(km));
    set("gpsLiters", fmtLiters(km / state.delivery.config.kmPerLiter));
    set("gpsCost", formatMoney(fuelCost(km)));
    set("gpsTime", fmtDuration(gpsElapsedMs()));
    set("gpsAcc", gps.accuracy === null ? "—" : `±${Math.round(gps.accuracy)} m${gps.accuracy > GPS_MAX_ACCURACY_M ? " (fraco)" : ""}`);
    set("gpsSpeed", gps.speedMs === null ? "—" : `${Math.round(gps.speedMs * 3.6)} km/h`);
    const err = document.getElementById("gpsError");
    if (err) {
      err.textContent = gps.error;
      err.hidden = !gps.error;
    }
    const box = document.getElementById("gpsTraceBox");
    if (box && gps.status !== "idle") box.innerHTML = buildTraceSvg();
  }

  async function loadDelivery() {
    if (state.delivery.loading) return;
    state.delivery.loading = true;
    state.delivery.error = "";
    try {
      const data = await api("/admin/delivery", { admin: true });
      state.delivery.config = data.config;
      state.delivery.trips = data.trips;
      state.delivery.loaded = true;
    } catch (err) {
      state.delivery.error = err.message;
    } finally {
      state.delivery.loading = false;
    }
    if (state.activeSubTab === "delivery_gps" && state.sessionRole) renderAdmin();
  }

  function summarizeTrips(trips) {
    return trips.reduce((acc, t) => {
      acc.km += t.distanceKm;
      acc.cost += t.cost;
      acc.liters += t.kmPerLiter > 0 ? t.distanceKm / t.kmPerLiter : 0;
      acc.deliveries += t.deliveries;
      acc.count += 1;
      return acc;
    }, { km: 0, cost: 0, liters: 0, deliveries: 0, count: 0 });
  }

  function renderGpsTracker() {
    const cfg = state.delivery.config;
    const km = gps.distanceM / 1000;
    const pill = gps.status === "running"
      ? `<span class="pill rec">● Gravando</span>`
      : gps.status === "paused" ? `<span class="pill cod">Pausado</span>` : `<span class="pill off">Parado</span>`;

    let controls;
    if (gps.finishing) {
      const today = getTodayIsoLocal();
      const deliveredToday = state.orders.filter((o) => getOrderIsoDate(o) === today && o.status === "Entregue").length;
      const alreadyCounted = state.delivery.trips.filter((t) => t.day === today).reduce((s, t) => s + t.deliveries, 0);
      const suggested = Math.max(0, deliveredToday - alreadyCounted);
      controls = `
        <form id="gpsFinishForm" class="gps-finish">
          <div class="gps-finish-sum">
            Percurso de <b>${fmtKm(km)}</b> em ${fmtDuration(gpsElapsedMs())} • gasto estimado <b>${formatMoney(fuelCost(km))}</b>
          </div>
          <div class="admin-grid gps-grid-2">
            <div class="field">
              <label for="gpsDeliveries">Entregas feitas neste percurso</label>
              <input id="gpsDeliveries" name="deliveries" type="number" min="0" max="500" step="1" inputmode="numeric" value="${suggested}">
            </div>
            <div class="field">
              <label for="gpsNotes">Observações (opcional)</label>
              <input id="gpsNotes" name="notes" maxlength="300" placeholder="Ex.: rota do bairro Centro">
            </div>
          </div>
          <div class="gps-btns">
            <button type="submit" class="btn success">Salvar percurso</button>
            <button type="button" class="btn outline" data-gps="cancel-finish">Voltar</button>
            <button type="button" class="btn danger" data-gps="discard">Descartar</button>
          </div>
        </form>`;
    } else if (gps.status === "running") {
      controls = `
        <div class="gps-btns">
          <button type="button" class="btn outline" data-gps="pause">⏸ Pausar</button>
          <button type="button" class="btn" data-gps="finish">⏹ Finalizar percurso</button>
        </div>`;
    } else if (gps.status === "paused") {
      controls = `
        <div class="gps-btns">
          <button type="button" class="btn" data-gps="start">▶ Retomar</button>
          <button type="button" class="btn outline" data-gps="finish">⏹ Finalizar e salvar</button>
          <button type="button" class="btn danger" data-gps="discard">Descartar</button>
        </div>`;
    } else {
      controls = `
        <div class="gps-btns">
          <button type="button" class="btn" data-gps="start" ${state.delivery.loaded ? "" : "disabled"}>▶ Iniciar percurso</button>
        </div>`;
    }

    return `
      <div class="admin-card gps-card">
        <div class="section-head compact">
          <div>
            <b>🛵 GPS do entregador</b>
            <p>Abra o painel no celular de quem entrega, toque em Iniciar e deixe a tela ligada. O sistema mede os km pelo GPS e calcula a gasolina.</p>
          </div>
          ${pill}
        </div>
        <div class="notice" id="gpsError" ${gps.error ? "" : "hidden"} style="margin-bottom:12px">${escapeHtml(gps.error)}</div>
        <div class="gps-stats">
          <div><small>Distância</small><b id="gpsKm">${fmtKm(km)}</b></div>
          <div><small>Gasolina</small><b id="gpsLiters">${fmtLiters(km / cfg.kmPerLiter)}</b></div>
          <div class="gps-cost"><small>Gasto estimado</small><b id="gpsCost">${formatMoney(fuelCost(km))}</b></div>
          <div><small>Tempo</small><b id="gpsTime">${fmtDuration(gpsElapsedMs())}</b></div>
        </div>
        <div class="gps-trace" id="gpsTraceBox">${buildTraceSvg()}</div>
        <p class="gps-meta">Sinal: <span id="gpsAcc">—</span> • Velocidade: <span id="gpsSpeed">—</span> • Cálculo: ${fmtKm(cfg.kmPerLiter).replace(" km", " km/L")} a ${formatMoney(cfg.fuelPrice)} o litro</p>
        ${controls}
      </div>`;
  }

  function renderGpsReports() {
    const trips = state.delivery.trips;
    const days = lastDays(14);
    const today = days[0];
    const monthPrefix = today.slice(0, 7);
    const last7 = new Set(days.slice(0, 7));

    const byDay = new Map();
    for (const t of trips) {
      if (!byDay.has(t.day)) byDay.set(t.day, []);
      byDay.get(t.day).push(t);
    }
    const sToday = summarizeTrips(byDay.get(today) || []);
    const s7 = summarizeTrips(trips.filter((t) => last7.has(t.day)));
    const sMonth = summarizeTrips(trips.filter((t) => t.day.startsWith(monthPrefix)));
    const perDelivery = sMonth.deliveries > 0 ? sMonth.cost / sMonth.deliveries : null;

    // Gráfico: gasto de gasolina dos últimos 14 dias (do mais antigo para hoje)
    const series = [...days].reverse().map((d) => ({ day: d, cost: summarizeTrips(byDay.get(d) || []).cost }));
    const max = Math.max(...series.map((s) => s.cost), 1);
    const CW = 560, CH = 170, base = 140, slot = CW / series.length, bw = Math.min(26, slot - 8);
    const bars = series.map((s, i) => {
      const h = s.cost > 0 ? Math.max(3, (s.cost / max) * (base - 24)) : 0;
      const x = i * slot + (slot - bw) / 2;
      const label = s.day.slice(8);
      return `
        <g>
          <title>${escapeHtml(fmtDay(s.day))}: ${escapeHtml(formatMoney(s.cost))}</title>
          ${h ? `<rect class="bar ${s.day === today ? "today" : ""}" x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="4"/>` : ""}
          ${s.cost > 0 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(base - h - 5).toFixed(1)}" text-anchor="middle" font-size="10" class="bar-val">${Math.round(s.cost)}</text>` : ""}
          <text x="${(x + bw / 2).toFixed(1)}" y="${base + 16}" text-anchor="middle" font-size="10" class="bar-lbl">${label}</text>
        </g>`;
    }).join("");

    const dailyRows = [...byDay.keys()].sort().reverse().slice(0, 30).map((d) => {
      const s = summarizeTrips(byDay.get(d));
      return `
        <tr>
          <td>${escapeHtml(fmtDay(d))}</td>
          <td>${s.count}</td>
          <td>${fmtKm(s.km)}</td>
          <td>${fmtLiters(s.liters)}</td>
          <td><b>${formatMoney(s.cost)}</b></td>
          <td>${s.deliveries}</td>
          <td>${s.deliveries > 0 ? formatMoney(s.cost / s.deliveries) : "—"}</td>
        </tr>`;
    }).join("");

    const tripRows = trips.slice(0, 30).map((t) => {
      const when = t.startedAt
        ? new Date(t.startedAt).toLocaleTimeString("pt-BR", { timeZone: "America/Fortaleza", hour: "2-digit", minute: "2-digit" })
        : "—";
      return `
        <tr>
          <td>${escapeHtml(fmtDay(t.day))} <small class="muted">${escapeHtml(when)}</small></td>
          <td>${fmtKm(t.distanceKm)}</td>
          <td><span class="pill ${t.source === "gps" ? "delivery" : "off"}">${t.source === "gps" ? "GPS" : "Manual"}</span></td>
          <td>${t.deliveries}</td>
          <td>${formatMoney(t.cost)}</td>
          <td>${escapeHtml(t.notes || "")}${t.username ? ` <small class="muted">(${escapeHtml(t.username)})</small>` : ""}</td>
          <td><button type="button" class="btn danger sm" data-delete-trip="${Number(t.id)}">Excluir</button></td>
        </tr>`;
    }).join("");

    return `
      <div class="kpi-row">
        <div class="kpi-card highlight"><small>Gasolina hoje</small><b>${formatMoney(sToday.cost)}</b><small>${fmtKm(sToday.km)} • ${sToday.deliveries} entrega(s)</small></div>
        <div class="kpi-card"><small>Últimos 7 dias</small><b>${formatMoney(s7.cost)}</b><small>${fmtKm(s7.km)}</small></div>
        <div class="kpi-card"><small>Este mês</small><b>${formatMoney(sMonth.cost)}</b><small>${fmtKm(sMonth.km)} • ${fmtLiters(sMonth.liters)}</small></div>
        <div class="kpi-card"><small>Gasto por entrega (mês)</small><b>${perDelivery === null ? "—" : formatMoney(perDelivery)}</b><small>${sMonth.deliveries} entrega(s) registrada(s)</small></div>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div><b>Gasto de gasolina por dia</b><p>Últimos 14 dias, em reais</p></div>
        </div>
        <div class="bar-chart">
          <svg viewBox="0 0 ${CW} ${CH}" role="img" aria-label="Gasto de gasolina por dia nos últimos 14 dias">
            <line class="bar-axis" x1="0" y1="${base}" x2="${CW}" y2="${base}"/>
            ${bars}
          </svg>
        </div>
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div><b>Resumo por dia</b><p>Soma de todos os percursos do dia</p></div>
        </div>
        ${dailyRows
          ? `<div class="table-wrap"><table class="admin-table">
              <thead><tr><th>Dia</th><th>Percursos</th><th>Distância</th><th>Gasolina</th><th>Gasto</th><th>Entregas</th><th>Gasto/entrega</th></tr></thead>
              <tbody>${dailyRows}</tbody></table></div>`
          : `<div class="empty">Nenhum percurso registrado ainda. Inicie o GPS ou lance os km manualmente.</div>`}
      </div>

      <div class="admin-card">
        <div class="section-head compact">
          <div><b>Percursos registrados</b><p>Os 30 mais recentes (o sistema guarda os últimos 90 dias aqui)</p></div>
        </div>
        ${tripRows
          ? `<div class="table-wrap"><table class="admin-table">
              <thead><tr><th>Dia</th><th>Distância</th><th>Origem</th><th>Entregas</th><th>Gasto</th><th>Observações</th><th></th></tr></thead>
              <tbody>${tripRows}</tbody></table></div>`
          : `<div class="empty">Sem percursos.</div>`}
      </div>`;
  }

  function renderDeliveryGpsBlock() {
    const d = state.delivery;
    gpsRestore();
    if (!d.loaded) {
      if (!d.loading && !d.error) loadDelivery();
      return `
        <div class="admin-card">
          ${d.error
            ? `<div class="notice">Não foi possível carregar o GPS e a gasolina: ${escapeHtml(d.error)}</div>
               <p style="margin:12px 0 0"><button type="button" class="btn sm" id="deliveryReloadBtn">Tentar de novo</button></p>`
            : `<div class="empty">Carregando…</div>`}
        </div>`;
    }
    const cfg = d.config;
    return `
      ${renderGpsTracker()}

      ${renderGpsReports()}

      <div class="gps-two">
        <div class="admin-card">
          <div class="section-head compact"><div><b>Veículo e gasolina</b><p>Usados para converter km em reais</p></div></div>
          <form id="gpsConfigForm">
            <div class="field">
              <label for="cfgVehicle">Veículo</label>
              <input id="cfgVehicle" name="vehicle" maxlength="60" value="${escapeHtml(cfg.vehicle)}" placeholder="Ex.: Moto CG 160">
            </div>
            <div class="admin-grid gps-grid-2">
              <div class="field">
                <label for="cfgFuel">Preço da gasolina (R$/L)</label>
                <input id="cfgFuel" name="fuelPrice" type="number" min="0.01" max="50" step="0.01" inputmode="decimal" value="${cfg.fuelPrice}" required>
              </div>
              <div class="field">
                <label for="cfgKml">Consumo (km por litro)</label>
                <input id="cfgKml" name="kmPerLiter" type="number" min="0.1" max="100" step="0.1" inputmode="decimal" value="${cfg.kmPerLiter}" required>
              </div>
            </div>
            <small class="muted">Percursos já salvos mantêm o preço e o consumo da época; só os próximos usam os novos valores.</small>
            <button type="submit" class="btn">Salvar</button>
          </form>
        </div>

        <div class="admin-card">
          <div class="section-head compact"><div><b>Lançar km manualmente</b><p>Para um dia em que o GPS não foi usado</p></div></div>
          <form id="gpsManualForm">
            <div class="admin-grid gps-grid-2">
              <div class="field">
                <label for="manDay">Dia</label>
                <input id="manDay" name="day" type="date" value="${escapeHtml(getTodayIsoLocal())}" max="${escapeHtml(getTodayIsoLocal())}" required>
              </div>
              <div class="field">
                <label for="manKm">Distância (km)</label>
                <input id="manKm" name="distanceKm" type="number" min="0.1" max="1000" step="0.1" inputmode="decimal" required>
              </div>
              <div class="field">
                <label for="manDeliveries">Entregas</label>
                <input id="manDeliveries" name="deliveries" type="number" min="0" max="500" step="1" inputmode="numeric" value="0">
              </div>
              <div class="field">
                <label for="manNotes">Observações</label>
                <input id="manNotes" name="notes" maxlength="300">
              </div>
            </div>
            <button type="submit" class="btn light">Lançar</button>
          </form>
        </div>
      </div>
    `;
  }

  async function submitGpsFinish(form) {
    const btn = form.querySelector('button[type="submit"]');
    const km = gps.distanceM / 1000;
    if (km < 0.1) {
      showToast("Percurso muito curto (menos de 100 m). Descarte ou continue andando.");
      return;
    }
    btn.disabled = true;
    try {
      await api("/admin/delivery/trips", {
        method: "POST",
        body: {
          distanceKm: Math.round(km * 100) / 100,
          deliveries: Number(form.elements.namedItem("deliveries").value || 0),
          notes: form.elements.namedItem("notes").value,
          source: "gps",
          startedAt: gps.startedAt,
          endedAt: new Date().toISOString()
        },
        admin: true
      });
      gpsReset();
      showToast("Percurso salvo.");
      state.delivery.loaded = false;
      await loadDelivery();
      renderAdmin();
    } catch (err) {
      showToast(err.message); // o percurso continua guardado: dá para tentar salvar de novo
      btn.disabled = false;
    }
  }

  async function submitGpsManual(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await api("/admin/delivery/trips", {
        method: "POST",
        body: {
          day: form.elements.namedItem("day").value,
          distanceKm: Number(form.elements.namedItem("distanceKm").value),
          deliveries: Number(form.elements.namedItem("deliveries").value || 0),
          notes: form.elements.namedItem("notes").value,
          source: "manual"
        },
        admin: true
      });
      showToast("Km lançados.");
      state.delivery.loaded = false;
      await loadDelivery();
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
    }
  }

  async function submitGpsConfig(form) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      state.delivery.config = await api("/admin/delivery/config", {
        method: "PUT",
        body: {
          vehicle: form.elements.namedItem("vehicle").value,
          fuelPrice: Number(form.elements.namedItem("fuelPrice").value),
          kmPerLiter: Number(form.elements.namedItem("kmPerLiter").value)
        },
        admin: true
      });
      showToast("Gasolina e consumo salvos.");
      renderAdmin();
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteTrip(id) {
    if (!window.confirm("Excluir este percurso? Isso não pode ser desfeito.")) return;
    try {
      await api(`/admin/delivery/trips/${Number(id)}`, { method: "DELETE", admin: true });
      state.delivery.trips = state.delivery.trips.filter((t) => Number(t.id) !== Number(id));
      renderAdmin();
      showToast("Percurso excluído.");
    } catch (err) {
      showToast(err.message);
    }
  }

  /* Cliques e formulários dos módulos novos (devolve true quando tratou o evento) */
  function handleModuleClick(e) {
    const stockDelete = e.target.closest("[data-delete-stock-movement]");
    if (stockDelete) { deleteStockMovement(stockDelete.dataset.deleteStockMovement); return true; }
    const stockMove = e.target.closest("[data-stock-move]");
    if (stockMove) { openStockModal(stockMove.dataset.stockMove); return true; }
    const stockSet = e.target.closest("[data-stock-settings]");
    if (stockSet) { openStockSettings(stockSet.dataset.stockSettings); return true; }
    if (e.target.closest("#stockReloadBtn")) { loadStock(); return true; }
    if (e.target.closest("#deliveryReloadBtn")) { loadDelivery(); return true; }
    if (e.target.closest("#usersReloadBtn")) { loadUsers(); return true; }

    const userPass = e.target.closest("[data-user-pass]");
    if (userPass) { openUserPasswordModal(userPass.dataset.userPass); return true; }
    const userRole = e.target.closest("[data-user-role]");
    if (userRole) { changeUserRole(userRole.dataset.userRole, userRole.dataset.role); return true; }
    const userDel = e.target.closest("[data-user-delete]");
    if (userDel) { deleteUser(userDel.dataset.userDelete); return true; }

    const gpsBtn = e.target.closest("[data-gps]");
    if (gpsBtn) {
      const action = gpsBtn.dataset.gps;
      if (action === "start") gpsStart();
      else if (action === "pause") gpsPause();
      else if (action === "finish") gpsBeginFinish();
      else if (action === "cancel-finish") { gps.finishing = false; renderAdmin(); }
      else if (action === "discard") gpsDiscard();
      return true;
    }
    const tripBtn = e.target.closest("[data-delete-trip]");
    if (tripBtn) { deleteTrip(tripBtn.dataset.deleteTrip); return true; }
    return false;
  }

  function handleModuleSubmit(e) {
    const handlers = {
      gpsFinishForm: submitGpsFinish,
      gpsManualForm: submitGpsManual,
      gpsConfigForm: submitGpsConfig,
      rulesForm: submitRules,
      passwordForm: submitPassword,
      privacyForm: submitPrivacy,
      newUserForm: submitNewUser
    };
    const fn = handlers[e.target.id];
    if (!fn) return false;
    e.preventDefault();
    fn(e.target);
    return true;
  }

  function renderAdmin() {
    const role = state.sessionRole || "company";
    const creds = ROLE_INFO[role];
    els.adminTitle.textContent = `Painel de Gestão — ${creds.label}`;
    els.adminSubtitle.textContent = creds.subtitle;

    renderSidebar();

    switch (state.activeSubTab) {
      case "overview":
        els.adminWorkspace.innerHTML = renderOverviewBlock();
        break;
      case "orders":
        els.adminWorkspace.innerHTML = renderOrdersBlock();
        break;
      case "daily_closing":
      case "cashflow":
        els.adminWorkspace.innerHTML = renderDailyClosingBlock();
        break;
      case "sales_report":
        els.adminWorkspace.innerHTML = renderAllSalesExtractBlock();
        break;
      case "top_items":
        els.adminWorkspace.innerHTML = renderTopProductsReportBlock();
        break;
      case "products":
        els.adminWorkspace.innerHTML = renderProductsBlock();
        break;
      case "settings":
        els.adminWorkspace.innerHTML = renderSettingsBlock();
        break;
      case "stock":
        els.adminWorkspace.innerHTML = renderStockBlock();
        break;
      case "delivery_gps":
        els.adminWorkspace.innerHTML = renderDeliveryGpsBlock();
        break;
      case "users_access":
        els.adminWorkspace.innerHTML = state.sessionRole === "owner" ? renderUsersBlock() : renderOrdersBlock();
        break;
      case "audit":
        els.adminWorkspace.innerHTML = state.sessionRole === "owner" ? renderAuditBlock() : renderOrdersBlock();
        break;
      default:
        els.adminWorkspace.innerHTML = renderOverviewBlock();
        break;
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-open-admin]").forEach((btn) => {
      btn.addEventListener("click", requestAdminAccess);
    });

    document.getElementById("switchAccountBtn").addEventListener("click", async () => {
      await logout();
      closeAdminSection();
      openLoginModal();
    });

    document.getElementById("closeAdminBtn").addEventListener("click", closeAdminSection);
    document.getElementById("brandHome").addEventListener("click", () => {
      closeAdminSection();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    document.getElementById("scrollProductsBtn").addEventListener("click", () => {
      document.getElementById("produtos").scrollIntoView({ behavior: "smooth" });
    });

    let searchTimer;
    els.search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.page = 1; renderProducts(); }, 200); // 10 mil produtos: evita filtrar a cada tecla
    });

    els.productPager.addEventListener("click", (e) => {
      const b = e.target.closest("[data-page]");
      if (!b || b.disabled) return;
      state.page = Number(b.dataset.page);
      renderProducts();
      document.getElementById("produtos").scrollIntoView({ behavior: "smooth" });
    });

    // "Compre por categoria" (cartões com imagem) e botões "Ver todas / Ver todos"
    document.getElementById("catCards").addEventListener("click", (e) => {
      const card = e.target.closest("[data-card-category]");
      if (!card) return;
      state.category = card.dataset.cardCategory;
      state.page = 1;
      renderCategories();
      renderProducts();
      document.getElementById("produtos").scrollIntoView({ behavior: "smooth" });
    });
    const showAll = () => {
      state.category = "Todos";
      state.page = 1;
      els.search.value = "";
      renderCategories();
      renderProducts();
      document.getElementById("produtos").scrollIntoView({ behavior: "smooth" });
    };
    document.getElementById("seeAllCategoriesBtn").addEventListener("click", showAll);
    document.getElementById("seeAllProductsBtn").addEventListener("click", showAll);

    els.productGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-add-cart]");
      if (!btn) return;
      addToCart(btn.dataset.addCart);
    });

    document.getElementById("openCartBtn").addEventListener("click", () => {
      renderCart();
      openModal("cartModal");
    });
    const openCartNav = document.getElementById("openCartNav");
    if (openCartNav) openCartNav.addEventListener("click", () => {
      renderCart();
      openModal("cartModal");
    });

    els.cartItems.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-remove-id]");
      if (rm) {
        const id = rm.dataset.removeId;
        const line = readCartLine(state.cart[id]);
        const name = (line.snapshot && line.snapshot.name) || "Produto";
        delete state.cart[id];
        safeWrite(STORAGE_KEYS.cart, state.cart);
        updateCartBadge();
        renderCart();
        showToast(`${name} removido do carrinho.`);
        return;
      }
      const btn = e.target.closest("[data-qty-id]");
      if (!btn) return;
      changeCartQty(btn.dataset.qtyId, Number(btn.dataset.qtyDelta));
    });

    document.getElementById("goCheckoutBtn").addEventListener("click", () => {
      if (!getCartEntries().length) {
        showToast("Adicione produtos ao carrinho primeiro.");
        return;
      }
      const subtotal = getCartTotal();
      if (state.rules.minOrder > 0 && subtotal < state.rules.minOrder) {
        showToast(`Pedido mínimo de ${formatMoney(state.rules.minOrder)} em produtos. Faltam ${formatMoney(state.rules.minOrder - subtotal)}.`);
        return;
      }
      closeModal("cartModal");
      renderPaymentDetails();
      openModal("checkoutModal");
    });

    document.getElementById("backToCartBtn").addEventListener("click", () => {
      closeModal("checkoutModal");
      renderCart();
      openModal("cartModal");
    });

    document.getElementById("orderZone").addEventListener("change", (e) => {
      state.zone = e.target.value;
      renderCheckoutSummary();
    });
    els.activeTracker.addEventListener("click", (e) => {
      if (e.target.closest("[data-reorder]")) reorderFromTracker();
      else if (e.target.closest("[data-open-lookup]")) openModal("lookupModal");
    });
    document.querySelectorAll("[data-open-lookup]").forEach((btn) => {
      btn.addEventListener("click", () => openModal("lookupModal"));
    });
    document.getElementById("lookupForm").addEventListener("submit", handleLookupSubmit);
    document.getElementById("userPassForm").addEventListener("submit", (e) => {
      e.preventDefault();
      submitUserPassword(e.target);
    });

    document.querySelectorAll("[data-discard-purchase]").forEach((btn) => {
      btn.addEventListener("click", discardCurrentPurchase);
    });

    els.payMethods.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pay]");
      if (!btn) return;
      state.selectedPayment = btn.dataset.pay;
      renderPaymentDetails();
    });

    els.payDetailsBox.addEventListener("click", async (e) => {
      if (!e.target.closest("#copyPixBtn")) return;
      try {
        await navigator.clipboard.writeText(state.pixKey);
        showToast("Chave Pix copiada!");
      } catch {
        showToast(`Chave Pix: ${state.pixKey}`);
      }
    });

    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".overlay").forEach((overlay) => {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeModal(overlay.id);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".overlay.show").forEach((modal) => closeModal(modal.id));
      }
    });

    els.adminSidebar.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest("[data-toggle-group]");
      if (toggleBtn) {
        const groupId = toggleBtn.dataset.toggleGroup;
        state.openGroups[groupId] = !state.openGroups[groupId];
        renderSidebar();
        return;
      }

      const subBtn = e.target.closest("[data-open-subtab]");
      if (subBtn) {
        state.activeSubTab = subBtn.dataset.openSubtab;
        renderAdmin();
      }
    });

    els.adminWorkspace.addEventListener("change", (e) => {
      if (e.target.id === "stockStatusFilter") {
        state.stock.status = e.target.value;
        state.adminPage.stock = 1;
        const wrap = document.getElementById("stockTableWrap");
        if (wrap) wrap.innerHTML = renderStockTable();
        return;
      }
      if (e.target.id === "reportDatePicker") {
        state.reportDate = e.target.value || getTodayIsoLocal();
        renderAdmin();
      }
    });

    let adminSearchTimer;
    els.adminWorkspace.addEventListener("input", (e) => {
      if (e.target.id === "adminProductSearch") {
        const value = e.target.value;
        clearTimeout(adminSearchTimer);
        adminSearchTimer = setTimeout(() => {
          state.adminProductFilter = value;
          state.adminPage.products = 1;
          const wrapP = document.getElementById("adminProductsWrap");
          if (wrapP) wrapP.innerHTML = renderAdminProductsTable(); // só a tabela: a caixa de busca mantém o foco
        }, 200);
        return;
      }
      if (e.target.id !== "stockSearch") return;
      state.stock.filter = e.target.value;
      state.adminPage.stock = 1;
      const wrap = document.getElementById("stockTableWrap");
      if (wrap) wrap.innerHTML = renderStockTable(); // só a tabela: a caixa de busca mantém o foco
    });

    els.adminWorkspace.addEventListener("click", async (e) => {
      const pgBtn = e.target.closest("[data-admin-page]");
      if (pgBtn) {
        if (pgBtn.disabled) return;
        const scope = pgBtn.dataset.scope;
        state.adminPage[scope] = Number(pgBtn.dataset.adminPage);
        const wrap = document.getElementById(scope === "stock" ? "stockTableWrap" : "adminProductsWrap");
        if (wrap) {
          wrap.innerHTML = scope === "stock" ? renderStockTable() : renderAdminProductsTable();
          wrap.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }
      if (handleModuleClick(e)) return;
      if (e.target.closest("#copyClosingBtn")) {
        const text = buildDailyClosingReportText(state.reportDate);
        try {
          await navigator.clipboard.writeText(text);
          showToast("Fechamento financeiro do dia copiado!");
        } catch {
          showToast("Não foi possível copiar automaticamente.");
        }
        return;
      }

      const statusBtn = e.target.closest("[data-set-status]");
      if (statusBtn) {
        setOrderStatus(statusBtn.dataset.setStatus, statusBtn.dataset.status);
        return;
      }
      const notifyBtn = e.target.closest("[data-notify-delivery]");
      if (notifyBtn) {
        setOrderStatus(notifyBtn.dataset.notifyDelivery, "A caminho (Delivery)");
        notifyCustomer(notifyBtn.dataset.notifyDelivery, "A caminho (Delivery)");
        return;
      }
      const notifyAny = e.target.closest("[data-notify-order]");
      if (notifyAny) {
        notifyCustomer(notifyAny.dataset.notifyOrder);
        return;
      }
      const paidBtn = e.target.closest("[data-toggle-paid]");
      if (paidBtn) {
        setOrderPaid(paidBtn.dataset.togglePaid, paidBtn.dataset.paid === "true");
        return;
      }
      const cancelBtn = e.target.closest("[data-cancel-order]");
      if (cancelBtn) {
        cancelOrder(cancelBtn.dataset.cancelOrder);
        return;
      }
      const printBtn = e.target.closest("[data-print-order]");
      if (printBtn) {
        printOrderTicket(printBtn.dataset.printOrder);
        return;
      }
      const refundBtn = e.target.closest("[data-refund-order]");
      if (refundBtn) {
        setOrderRefunded(refundBtn.dataset.refundOrder, refundBtn.dataset.refunded === "true");
        return;
      }
      const anonBtn = e.target.closest("[data-anon-order]");
      if (anonBtn) {
        anonymizeOrder(anonBtn.dataset.anonOrder);
        return;
      }
      if (e.target.closest("#auditReloadBtn")) {
        loadAudit();
        return;
      }
      const delOrderBtn = e.target.closest("[data-delete-order]");
      if (delOrderBtn) {
        deleteOrder(delOrderBtn.dataset.deleteOrder);
        return;
      }
      if (e.target.closest("#newProductBtn")) {
        openProductModal(null);
        return;
      }
      const editBtn = e.target.closest("[data-edit-product]");
      if (editBtn) {
        openProductModal(editBtn.dataset.editProduct);
        return;
      }
      const delBtn = e.target.closest("[data-delete-product]");
      if (delBtn) {
        removeProduct(delBtn.dataset.deleteProduct);
      }
    });

    document.getElementById("stockKind").addEventListener("change", syncStockKindLabel);
    document.getElementById("stockForm").addEventListener("submit", (e) => {
      e.preventDefault();
      submitStockMove(e.target);
    });
    document.getElementById("stockSettingsForm").addEventListener("submit", (e) => {
      e.preventDefault();
      submitStockSettings(e.target);
    });

    els.adminWorkspace.addEventListener("submit", async (e) => {
      if (handleModuleSubmit(e)) return;
      if (e.target.id !== "whatsappForm") return;
      e.preventDefault();
      const waInput = e.target.elements.namedItem("whatsapp");
      const pixInput = e.target.elements.namedItem("pixKey");
      try {
        const saved = await api("/admin/settings", {
          method: "PUT",
          body: { whatsapp: waInput.value, pixKey: pixInput.value },
          admin: true
        });
        state.whatsapp = sanitizePhone(saved.whatsapp);
        state.pixKey = saved.pixKey;
        updateWaFloat();
        waInput.value = state.whatsapp;
        pixInput.value = state.pixKey;
        showToast("Configurações de WhatsApp e Pix salvas.");
      } catch (err) {
        showToast(err.message);
      }
    });

    els.checkoutForm.addEventListener("submit", handleCheckoutSubmit);
    els.loginForm.addEventListener("submit", handleLoginSubmit);
    els.productForm.addEventListener("submit", handleProductSubmit);
    document.addEventListener("click", (event) => {
      if (event.target.closest("#downloadCsvTemplateBtn")) downloadCsvTemplate();
    });
    document.addEventListener("change", async (event) => {
      if (event.target.id !== "productCsvInput" || !event.target.files[0]) return;
      const file = event.target.files[0];
      try {
        if (!file.name.toLowerCase().endsWith(".csv")) throw new Error("Selecione um arquivo CSV.");
        if (!confirm("A importação pode cadastrar e atualizar produtos que tenham SKU igual. Deseja continuar?")) return;
        await importProductsCsv(file);
      } catch (err) { showToast(err.message); }
      finally { event.target.value = ""; }
    });
  }

  async function init() {
    bindEvents();
    updateDeliveryStatus();
    setInterval(updateDeliveryStatus, 30000);
    updateWaFloat();
    renderCategories();
    renderProducts();
    updateCartBadge();
    renderActiveTracker();

    // Catálogo e "meu pedido" vêm do servidor
    try {
      await loadCatalog();
    } catch (err) {
      if (firestoreReady) {
        state.products = [];
        renderCategories();
        renderProducts();
        updateCartBadge();
        showToast(`Não foi possível carregar o catálogo do Firestore: ${err.message}`);
      } else {
        state.products = DEMO_PRODUCTS;
        renderCategories();
        renderProducts();
        updateCartBadge();
        showToast("Catálogo demonstrativo carregado. Configure o PostgreSQL para ativar pedidos e salvar produtos.");
        if (!document.querySelector(".demo-notice")) {
          const notice = document.createElement("div");
          notice.className = "demo-notice";
          notice.textContent = "Modo demonstração: conecte o banco PostgreSQL para ativar pedidos, login administrativo e cadastro permanente de produtos.";
          els.productGrid.before(notice);
        }
      }
    }
    refreshMyOrder();
    startTrackerPolling();
    setInterval(() => {
      if (!document.hidden && !state.sessionRole) loadCatalog().catch(() => {});
    }, CATALOG_POLL_MS);

    // Se o login ainda está válido (cookie), o botão "Painel" abre direto
    try {
      const me = await api("/me");
      if (me.role) {
        state.sessionRole = me.role;
        state.activeSubTab = me.role === "owner" ? "overview" : "orders";
      }
    } catch {
      /* segue como visitante */
    }
  }

  init();
})();

/* ======================================================================
   BOTÃO ABERTO / FECHADO — criado e estilizado 100% por JavaScript
   (símbolo P dourado, fundo laranja, brilho, divisor, luz indicadora).
   O HTML só tem o ponto de montagem: <span id="btnStatus"></span>
   ====================================================================== */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.assign(node, props || {});
    (children || []).forEach((c) => node.appendChild(c));
    return node;
  }
  function svg(tag, attrs, children) {
    const node = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
    (children || []).forEach((c) => node.appendChild(c));
    return node;
  }

  /* ---------- estilos (aplicados pelo JS) ---------- */
  function injetarEstilos() {
    if (document.getElementById("status-btn-style")) return;
    const css = `
.status-btn{
  --sb:1em;
  position:relative; display:inline-flex; align-items:center; flex-shrink:0;
  box-sizing:border-box; height:3.7em; padding:0 1.15em 0 .75em; gap:.7em;
  font-size:13.5px; line-height:1; color:#fff; cursor:default; text-align:left;
  font-family:"Nunito","Poppins","Segoe UI","Arial Rounded MT Bold",system-ui,sans-serif;
  border-radius:999px; overflow:hidden; isolation:isolate;
  border:.14em solid #ffc21a;
  background:linear-gradient(180deg,#ff8f0a 0%,#fb6d06 48%,#e8420a 100%);
  box-shadow:
    0 0 0 .08em #f08a00,
    0 .3em 0 -.02em #c9340a,
    0 .55em 1.1em rgba(232,66,10,.38),
    0 0 1.3em rgba(255,150,20,.45),
    inset 0 .12em .12em rgba(255,236,150,.75),
    inset 0 -.2em .4em rgba(160,30,0,.35);
  transition:background .4s, box-shadow .4s, border-color .4s;
}
.status-btn::before{ /* brilho de vidro na parte de cima */
  content:""; position:absolute; z-index:-1; left:6%; right:6%; top:6%; height:38%;
  border-radius:999px; background:linear-gradient(180deg,rgba(255,255,255,.32),rgba(255,255,255,0));
  pointer-events:none;
}
.status-btn .sb-p{ width:2.7em; height:3.2em; flex:0 0 auto; overflow:visible;
  filter:drop-shadow(0 .1em .12em rgba(120,30,0,.55)); }
.status-btn .sb-div{ width:.14em; height:2.15em; border-radius:.1em; flex:0 0 auto;
  background:linear-gradient(180deg,rgba(255,240,170,.9),rgba(255,214,110,.75));
  box-shadow:0 0 .3em rgba(255,214,110,.6); }
.status-btn .sb-luz{ position:relative; width:1.05em; height:1.05em; border-radius:50%; flex:0 0 auto;
  border:.12em solid #0d6b00; background:radial-gradient(circle at 35% 30%,#8dff6a 0%,#19e60f 45%,#0cb300 100%);
  box-shadow:0 0 .35em .08em rgba(70,255,40,.85),0 0 .9em .25em rgba(255,235,60,.55); }
.status-btn .sb-texto{ display:flex; flex-direction:column; gap:.28em; min-width:0; }
.status-btn .sb-titulo{ display:block; font-size:1.42em; font-weight:900; letter-spacing:.015em; line-height:1;
  text-shadow:0 .06em .1em rgba(140,30,0,.45); }
.status-btn .sb-sub{ display:block; font-size:.9em; font-weight:800; line-height:1.15; opacity:1;
  color:#fff !important; letter-spacing:.01em;
  text-shadow:0 .07em .12em rgba(110,20,0,.95),0 0 .3em rgba(110,20,0,.65); white-space:nowrap; }

/* estado ABERTO: luz verde pulsando */
.status-btn.aberto .sb-luz{ animation:sbPulso 1.8s ease-in-out infinite; }
@keyframes sbPulso{ 0%,100%{ box-shadow:0 0 .35em .08em rgba(70,255,40,.85),0 0 .9em .25em rgba(255,235,60,.55);}
                    50%{ box-shadow:0 0 .2em .02em rgba(70,255,40,.5),0 0 .5em .1em rgba(255,235,60,.3);} }

/* estado FECHADO: corpo apagado + luz vermelha */
.status-btn.fechado{
  border-color:#b9b0aa;
  background:linear-gradient(180deg,#6d6866 0%,#4a4644 55%,#363230 100%);
  box-shadow:0 0 0 .08em #8c8480,0 .3em 0 -.02em #1f1c1b,0 .55em 1.1em rgba(0,0,0,.3),
    inset 0 .12em .12em rgba(255,255,255,.35),inset 0 -.2em .4em rgba(0,0,0,.35);
}
.status-btn.fechado .sb-luz{ border-color:#7a0a00;
  background:radial-gradient(circle at 35% 30%,#ff8a7a 0%,#ff2a1a 45%,#c40d00 100%);
  box-shadow:0 0 .35em .08em rgba(255,50,30,.85),0 0 .9em .25em rgba(255,60,40,.45); }
.status-btn.fechado .sb-div{ background:linear-gradient(180deg,rgba(255,255,255,.7),rgba(255,255,255,.4)); box-shadow:none; }

@media (max-width:700px){ .status-btn{ font-size:12.5px; } }
@media (max-width:420px){ .status-btn{ font-size:11px; padding-right:.9em; } }
@media (prefers-reduced-motion:reduce){ .status-btn.aberto .sb-luz{ animation:none; } }
`;
    const st = el("style", { id: "status-btn-style" });
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ---------- símbolo P dourado (SVG desenhado por JS) ---------- */
  function criarSimboloP() {
    const raiz = svg("svg", { class: "sb-p", viewBox: "0 0 100 120", "aria-hidden": "true", focusable: "false" });
    const defs = svg("defs", {}, [
      svg("linearGradient", { id: "sbOuro", x1: "0", y1: "0", x2: "0", y2: "1" }, [
        svg("stop", { offset: "0", "stop-color": "#fff0a0" }),
        svg("stop", { offset: "0.35", "stop-color": "#ffc928" }),
        svg("stop", { offset: "1", "stop-color": "#f08a00" })
      ])
    ]);
    raiz.appendChild(defs);

    // três traços concêntricos (haste dupla + bojo em espiral), como na referência
    const tracos = [
      "M17 110 V52 C17 27 34 11 57 11 C79 11 93 27 93 47 C93 67 79 82 59 82 H42",
      "M31 110 V54 C31 37 42 24 57 24 C71 24 80 34 80 47 C80 60 71 69 59 69 H48",
      "M47 82 C60 82 68 73 68 62 C68 51 62 44 53 44 C45 44 40 50 40 58"
    ];
    tracos.forEach((d) => {
      const base = { d, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" };
      raiz.appendChild(svg("path", { ...base, stroke: "#8a2a00", "stroke-width": "15", opacity: ".6" })); // contorno
      raiz.appendChild(svg("path", { ...base, stroke: "url(#sbOuro)", "stroke-width": "10" }));            // ouro
      raiz.appendChild(svg("path", { ...base, stroke: "#fff6b8", "stroke-width": "2.4", opacity: ".85", transform: "translate(-1.6 -1.6)" })); // brilho
    });
    return raiz;
  }

  /* ---------- monta a estrutura uma única vez ---------- */
  let refs = null;
  function construirBotao() {
    const btn = document.getElementById("btnStatus");
    if (!btn) return null;
    if (refs && refs.btn === btn) return refs;
    injetarEstilos();
    btn.className = "status-btn";
    btn.setAttribute("role", "status");
    btn.setAttribute("aria-live", "polite");
    btn.textContent = "";

    const titulo = el("strong", { id: "statusTitulo", className: "sb-titulo" });
    const sub = el("small", { id: "statusSub", className: "sb-sub" });
    btn.appendChild(criarSimboloP());
    btn.appendChild(el("span", { className: "sb-div", ariaHidden: "true" }));
    btn.appendChild(el("span", { className: "sb-luz", ariaHidden: "true" }));
    btn.appendChild(el("span", { className: "sb-texto" }, [titulo, sub]));
    refs = { btn, titulo, sub };
    return refs;
  }

  /* ---------- estado ABERTO / FECHADO (mesma lógica de horário de sempre) ---------- */
  window.atualizarStatusLoja = function atualizarStatusLoja() {
    const r = construirBotao();
    if (!r) return;
    // Loja aberta das 6h às 20h (horário de Fortaleza, igual ao resto do sistema)
    const OPEN_MIN = 6 * 60;
    const CLOSE_MIN = 20 * 60;
    const Rg = window.PaletaRules;
    let minutos;
    try {
      minutos = Rg.minutesNow(new Date(), Rg.TZ);
    } catch {
      const d = new Date();
      minutos = d.getHours() * 60 + d.getMinutes();
    }
    const aberto = minutos >= OPEN_MIN && minutos < CLOSE_MIN;

    r.btn.classList.toggle("aberto", aberto);
    r.btn.classList.toggle("fechado", !aberto);
    r.titulo.textContent = aberto ? "ABERTO" : "FECHADO";
    r.sub.textContent = aberto ? "Das 6h às 20h" : minutos < OPEN_MIN ? "Abre hoje às 6h" : "Abre amanhã às 6h";
  };

  function iniciar() {
    window.atualizarStatusLoja();
    setInterval(window.atualizarStatusLoja, 60000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
