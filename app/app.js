'use strict';

/* ============================================================
   كاشير ماركت — cashier + stock for a small supermarket
   Vanilla JS, IndexedDB, no network calls, works offline.
   ============================================================ */

const CURRENCY = 'ج.م';
const DB_NAME = 'marketpos';
const DB_VERSION = 1;

/* ---------------- IndexedDB ---------------- */

let _db = null;

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('products')) {
        const s = db.createObjectStore('products', { keyPath: 'id' });
        s.createIndex('barcode', 'barcode', { unique: false });
        s.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains('sales')) {
        const s = db.createObjectStore('sales', { keyPath: 'id' });
        s.createIndex('at', 'at', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readonly').objectStore(store).getAll());
}

async function putRec(store, value) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readwrite').objectStore(store).put(value));
}

async function delRec(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}

async function clearStore(store) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readwrite').objectStore(store).clear());
}

/* ---------------- small helpers ---------------- */

function uid() {
  return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function money(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qtyText(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

function perCartonOf(p) {
  const n = Math.floor(Number(p && p.perCarton));
  return Number.isFinite(n) && n > 1 ? n : 0;
}

function cartonText(n) {
  const v = Math.floor(Number(n)) || 0;
  if (v <= 0) return '0 كرتونة';
  if (v === 1) return 'كرتونة';
  if (v === 2) return 'كرتونتين';
  if (v <= 10) return v + ' كراتين';
  return v + ' كرتونة';
}

function isKg(p) { return !!p && p.unit === 'kg'; }
function unitWord(p) { return isKg(p) ? 'كجم' : 'قطعة'; }
function wtText(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(3);
}
function stockText(p) {
  return isKg(p) ? wtText(p.qty) + ' كجم' : qtyText(p.qty) + ' قطعة';
}
function qtyWithUnit(p, n) {
  return isKg(p) ? wtText(n) + ' كجم' : qtyText(n) + ' قطعة';
}

function costOf(p) {
  if (!p) return null;
  const raw = p.cost;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function marginPct(price, cost) {
  const pr = Number(price);
  if (!(pr > 0)) return null;
  return Math.round(((pr - cost) / pr) * 1000) / 10;
}

function soldByProduct() {
  const map = new Map();
  for (const sale of state.sales) {
    for (const it of sale.items || []) {
      const net = Number(it.qty || 0) - returnedQtyFor(sale, it.productId);
      if (net <= 0) continue;
      const cur = map.get(it.productId) || { qty: 0, money: 0, name: it.name };
      cur.qty += net;
      cur.money += net * Number(it.price || 0);
      map.set(it.productId, cur);
    }
  }
  return map;
}

function profitOfDay(sales) {
  let profit = 0;
  let missingQty = 0;
  for (const sale of sales) {
    for (const it of sale.items || []) {
      const net = Number(it.qty || 0) - returnedQtyFor(sale, it.productId);
      if (net <= 0) continue;
      const product = state.products.find((x) => x.id === it.productId);
      const cost = costOf(product);
      if (cost === null) { missingQty += net; continue; }
      profit += (Number(it.price || 0) - cost) * net;
    }
  }
  return { profit: Math.round(profit * 100) / 100, missingQty: missingQty };
}

function stockBothWays(p) {
  const pc = perCartonOf(p);
  if (!pc) return '';
  const q = Math.max(0, Math.floor(Number(p.qty) || 0));
  const full = Math.floor(q / pc);
  const rest = q % pc;
  if (full <= 0) return 'أقل من كرتونة';
  let out = cartonText(full);
  if (rest > 0) out += ' + ' + qtyText(rest) + ' قطعة';
  return out;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

function digitsOnly(s) {
  return String(s || '').replace(/[^\d]/g, '');
}

function todayStart() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function timeText(ts) {
  const d = new Date(ts);
  let h = d.getHours();
  const m = d.getMinutes();
  const suffix = h < 12 ? 'ص' : 'م';
  h = h % 12;
  if (h === 0) h = 12;
  return h + ':' + String(m).padStart(2, '0') + ' ' + suffix;
}

function dateText(ts) {
  const d = new Date(ts);
  return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear();
}

function itemsLabel(n) {
  const v = Number(n) || 0;
  if (v === 1) return 'صنف واحد';
  if (v === 2) return 'صنفين';
  if (v <= 10) return v + ' أصناف';
  return v + ' صنف';
}

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2000);
}

function buzz(ms) {
  if (navigator.vibrate) { try { navigator.vibrate(ms || 30); } catch (e) {} }
}

/* ---------------- state ---------------- */

const state = {
  shop: { name: 'سوبر ماركت النور', threshold: 5, sound: true, scanner: false, guardArmed: false, guardPinHash: '', stockPinHash: '' },
  products: [],
  sales: [],
  cart: [],
  tab: 'cashier',
  cashierQuery: '',
  stockQuery: '',
  lowOnly: false
};

const SEED = [
  { name: 'لبن جهينة كامل الدسم 1 لتر', barcode: '6221001000017', price: 42, qty: 24 },
  { name: 'بيض بلدي (طبق 30)', barcode: '6221001000024', price: 165, qty: 12 },
  { name: 'أرز مصري فاخر 1 كجم', barcode: '6221001000031', price: 48, qty: 30 },
  { name: 'سكر أبيض 1 كجم', barcode: '6221001000048', price: 38, qty: 40 },
  { name: 'زيت عافية دوار الشمس 1 لتر', barcode: '6221001000055', price: 98, qty: 18 },
  { name: 'شاي العروسة ناعم 250 جم', barcode: '6221001000062', price: 64, qty: 15 },
  { name: 'مكرونة الملكة اسباجتي 400 جم', barcode: '6221001000079', price: 22, qty: 36 },
  { name: 'صلصة طماطم هاينز 320 جم', barcode: '6221001000086', price: 19, qty: 22 },
  { name: 'جبنة رومي قديمة 250 جم', barcode: '6221001000093', price: 92, qty: 3 },
  { name: 'تونة قطع خفيفة 140 جم', barcode: '6221001000109', price: 78, qty: 20 },
  { name: 'نسكافيه جولد 100 جم', barcode: '6221001000116', price: 195, qty: 4 },
  { name: 'مياه نستله 1.5 لتر', barcode: '6221001000123', price: 8, qty: 60 },
  { name: 'كوكاكولا 1 لتر', barcode: '6221001000130', price: 26, qty: 24 },
  { name: 'شيبسي طبيعي بالملح 15 جم', barcode: '6221001000147', price: 10, qty: 50 },
  { name: 'سائل غسيل الأطباق فيري 1 لتر', barcode: '6221001000154', price: 68, qty: 9 }
];

/* ---------------- data load / seed ---------------- */

async function seedIfEmpty() {
  const products = await getAll('products');
  if (products.length === 0) {
    const now = Date.now();
    for (let i = 0; i < SEED.length; i++) {
      const p = SEED[i];
      await putRec('products', {
        id: 'seed-' + (i + 1),
        name: p.name,
        barcode: p.barcode,
        price: p.price,
        qty: p.qty,
        createdAt: now,
        updatedAt: now
      });
    }
  }
  const st = await getAll('settings');
  if (!st.some((r) => r.key === 'shop')) {
    await putRec('settings', { key: 'shop', value: { name: 'سوبر ماركت النور', threshold: 5 } });
  }
}

async function loadAll() {
  state.products = await getAll('products');
  state.sales = await getAll('sales');
  const st = await getAll('settings');
  const shop = st.find((r) => r.key === 'shop');
  if (shop && shop.value) {
    state.shop = {
      name: shop.value.name || 'محلي',
      threshold: Number(shop.value.threshold) >= 0 ? Number(shop.value.threshold) : 5,
      sound: shop.value.sound !== false,
      scanner: shop.value.scanner === true,
      guardArmed: shop.value.guardArmed === true,
      guardPinHash: shop.value.guardPinHash || '',
      stockPinHash: shop.value.stockPinHash || ''
    };
  }
  state.products.sort((a, b) => norm(a.name).localeCompare(norm(b.name), 'ar'));
  state.sales.sort((a, b) => b.at - a.at);
  const maxSeq = state.sales.reduce((m, s) => Math.max(m, invoiceSeqOf(s)), 0);
  if ((Number(state.shop.invoiceSeq) || 0) < maxSeq) state.shop.invoiceSeq = maxSeq;
}

/* ---------------- lookups ---------------- */

function findByBarcode(code) {
  const c = digitsOnly(code);
  if (!c) return null;
  return state.products.find((p) => digitsOnly(p.barcode) === c) || null;
}

function searchProducts(query, list) {
  const q = norm(query);
  if (!q) return [];
  const dq = digitsOnly(query);
  return (list || state.products).filter((p) => {
    if (norm(p.name).includes(q)) return true;
    if (dq && digitsOnly(p.barcode).includes(dq)) return true;
    return false;
  });
}

function isLow(p) {
  return Number(p.qty) <= state.shop.threshold;
}

/* ---------------- invoice numbers + Code 39 barcode ---------------- */

/* Code 39: 9 elements per character, 3 of them wide. Wide = 3 modules, narrow = 1.
   Uppercase letters and digits only, which is exactly what an invoice number needs,
   and it stays readable at close range on a phone camera. */
const CODE39 = {
  '0': '000110100', '1': '100100001', '2': '001100001', '3': '101100000', '4': '000110001',
  '5': '100110000', '6': '001110000', '7': '000100101', '8': '100100100', '9': '001100100',
  'A': '100001001', 'B': '001001001', 'C': '101001000', 'D': '000011001', 'E': '100011000',
  'F': '001011000', 'G': '000001101', 'H': '100001100', 'I': '001001100', 'J': '000011100',
  'K': '100000011', 'L': '001000011', 'M': '101000010', 'N': '000010011', 'O': '100010010',
  'P': '001010010', 'Q': '000000111', 'R': '100000110', 'S': '001000110', 'T': '000010110',
  'U': '110000001', 'V': '011000001', 'W': '111000000', 'X': '010010001', 'Y': '110010000',
  'Z': '011010000', '-': '010000101', '.': '110000100', ' ': '011000100', '$': '010101000',
  '/': '010100010', '+': '010001010', '%': '000101010', '*': '010010100'
};

function code39Svg(data, opts) {
  const height = (opts && opts.height) || 64;
  const module = (opts && opts.module) || 2;
  const clean = String(data || '').toUpperCase().replace(/[^0-9A-Z\-. $\/+%]/g, '');
  const chars = '*' + clean + '*';
  let x = 0;
  let rects = '';
  for (const ch of chars) {
    const pat = CODE39[ch];
    if (!pat) continue;
    for (let i = 0; i < 9; i++) {
      const w = pat[i] === '1' ? module * 3 : module;
      if (i % 2 === 0) rects += '<rect x="' + x + '" y="0" width="' + w + '" height="' + height + '"/>';
      x += w;
    }
    x += module; // gap between characters
  }
  const svg = '<svg viewBox="0 0 ' + x + ' ' + height + '" width="100%" height="' + height +
    '" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="' + esc(clean) +
    '"><g fill="#06112E">' + rects + '</g></svg>';
  return { width: x, svg: svg };
}

function normInvoice(v) {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function invoiceSeqOf(sale) {
  const n = normInvoice(sale && sale.invoiceNo).replace(/^INV/, '');
  const num = Number(n);
  return Number.isFinite(num) ? num : 0;
}

function nextInvoiceNo() {
  const seq = (Number(state.shop.invoiceSeq) || 0) + 1;
  state.shop.invoiceSeq = seq;
  return 'INV' + String(seq).padStart(5, '0');
}

function findSaleByInvoice(value) {
  const n = normInvoice(value);
  if (!n) return null;
  const exact = state.sales.find((s) => normInvoice(s.invoiceNo) === n);
  if (exact) return exact;
  const digits = n.replace(/^INV/, '');
  if (/^\d+$/.test(digits)) {
    const num = Number(digits);
    return state.sales.find((s) => invoiceSeqOf(s) === num) || null;
  }
  return null;
}

function saleReturnedTotal(sale) {
  return (sale.returns || []).reduce((a, r) => a + Number(r.total || 0), 0);
}

function returnedQtyFor(sale, productId) {
  return (sale.returns || []).reduce((a, r) =>
    a + (r.items || []).filter((x) => x.productId === productId).reduce((b, x) => b + Number(x.qty || 0), 0), 0);
}

function saleNet(sale) {
  return Math.round((Number(sale.total || 0) - saleReturnedTotal(sale)) * 100) / 100;
}

function saleStatus(sale) {
  if (!sale.returns || !sale.returns.length) return 'open';
  const fully = (sale.items || []).every((it) => returnedQtyFor(sale, it.productId) >= it.qty);
  return fully ? 'returned' : 'partial';
}

function saleStatusBadge(sale) {
  const st = saleStatus(sale);
  if (st === 'returned') return '<span class="badge out">مرتجع بالكامل</span>';
  if (st === 'partial') return '<span class="badge low">مرتجع جزئي</span>';
  return '';
}

/* ---------------- cart ---------------- */

function cartTotals() {
  let count = 0;
  let total = 0;
  for (const l of state.cart) {
    count += l.qty;
    total += l.qty * l.price;
  }
  return { count, total: Math.round(total * 100) / 100 };
}

/* keep the freshly scanned line between the camera panel and the pay bar,
   instead of letting the browser scroll it under the sticky panel */
function keepLineVisible(el) {
  const panel = document.getElementById('scanPanel');
  const panelOpenNow = panel && !panel.classList.contains('hidden');
  const top = panelOpenNow ? panel.getBoundingClientRect().bottom + 8 : 8;
  const payBar = document.getElementById('payBar');
  const bottom = window.innerHeight - (payBar ? payBar.offsetHeight : 0) - 76;
  const r = el.getBoundingClientRect();
  if (r.top < top) window.scrollBy(0, r.top - top);
  else if (r.bottom > bottom) window.scrollBy(0, r.bottom - bottom);
}

function inCartQty(productId) {
  const l = state.cart.find((x) => x.productId === productId);
  return l ? l.qty : 0;
}

function stockLeft(product) {
  return Math.max(0, (Number(product.qty) || 0) - inCartQty(product.id));
}

function refusalText(product, res) {
  const kg = isKg(product);
  const left = (n) => (kg ? wtText(n) + ' كجم' : qtyText(n));
  if (res.reason === 'out') return 'خلص من المخزن: ' + product.name;
  if (res.reason === 'all-in-cart') return 'متبقي ' + left(product.qty) + ' بس — وكلهم في الفاتورة';
  return 'متبقي ' + left(res.left) + ' بس: ' + product.name;
}

/* Returns { ok:true } or { ok:false, reason:'out'|'all-in-cart'|'over', left }.
   Nothing is ever added past what is on hand. */
function addToCart(product, qty) {
  const q = Number(qty) || 1;
  const stock = Number(product.qty) || 0;
  const available = stockLeft(product);

  if (stock <= 0) return { ok: false, reason: 'out', left: 0 };
  if (available <= 0) return { ok: false, reason: 'all-in-cart', left: 0 };
  if (q > available) return { ok: false, reason: 'over', left: available };

  const line = state.cart.find((l) => l.productId === product.id);
  if (line) {
    line.qty += q;
  } else {
    state.cart.push({ productId: product.id, name: product.name, price: Number(product.price), qty: q });
  }
  renderCart();
  buzz(25);
  const el = document.querySelector('#cartList .line[data-pid="' + product.id + '"]');
  if (el) {
    el.classList.add('new');
    keepLineVisible(el);
    setTimeout(() => el.classList.remove('new'), 520);
  }
  return { ok: true };
}

const badTimers = new WeakMap();

function markLineBad(productId) {
  const el = document.querySelector('#cartList .line[data-pid="' + productId + '"]');
  if (!el) return;
  el.classList.remove('new');
  const prev = badTimers.get(el);
  if (prev) clearTimeout(prev);
  el.classList.add('bad');
  const t = setTimeout(() => { el.classList.remove('bad'); badTimers.delete(el); }, 1550);
  badTimers.set(el, t);
}

/* one place for every refused add: red line, red bar, red tone */
function refuseAdd(product, res) {
  const msg = refusalText(product, res);
  beepError();
  flashPanel(true);
  markLineBad(product.id);
  showScanAlert(msg);
  setScanLast('⛔ ' + msg);
  toast(msg);
  return msg;
}

function changeQty(index, delta) {
  const line = state.cart[index];
  if (!line) return;
  const product = state.products.find((p) => p.id === line.productId);
  const step = isKg(product) ? 0.25 : 1;
  const d = delta > 0 ? step : -step;
  if (d > 0 && product) {
    const stock = Number(product.qty) || 0;
    if (line.qty + d > stock + 1e-9) {
      const msg = stock <= 0
        ? 'خلص من المخزن: ' + product.name
        : 'متبقي ' + (isKg(product) ? wtText(stock) + ' كجم' : qtyText(stock)) + ' بس: ' + product.name;
      beepError();
      markLineBad(product.id);
      if (panelOpen()) showScanAlert(msg);
      setScanLast('⛔ ' + msg);
      toast(msg);
      return;
    }
  }
  line.qty = Math.round((line.qty + d) * 1000) / 1000;
  if (line.qty <= 0) state.cart.splice(index, 1);
  renderCart();
}

function removeLine(index) {
  state.cart.splice(index, 1);
  renderCart();
}

/* ---------------- rendering ---------------- */

function renderHeader() {
  document.getElementById('shopName').textContent = state.shop.name;
  document.getElementById('screenTitle').textContent =
    state.tab === 'cashier' ? 'الكاشير' : state.tab === 'stock' ? 'المخزن' : 'الإعدادات';
}

function renderCashierResults() {
  const host = document.getElementById('cashierResults');
  const q = state.cashierQuery.trim();
  if (!q) { host.innerHTML = ''; return; }
  const found = searchProducts(q).slice(0, 12);
  let html = '';
  if (found.length) {
    html += found.map((p) => `
      <button class="result" data-add="${esc(p.id)}" type="button">
        <span class="add"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
        <span class="grow">
          <span class="nm">${esc(p.name)}</span>
          <span class="sub num">${esc(p.barcode || 'بدون باركود')} • متبقي ${stockText(p)}${stockBothWays(p) ? ' (' + esc(stockBothWays(p)) + ')' : ''}</span>
        </span>
        <span class="price num">${money(p.price)}</span>
      </button>`).join('');
  }
  const dq = digitsOnly(q);
  if (dq && dq.length >= 4 && !findByBarcode(dq)) {
    html += `
      <button class="result" data-newbarcode="${esc(dq)}" type="button">
        <span class="add"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
        <span class="grow">
          <span class="nm">الباركود ${esc(dq)} مش في المخزن</span>
          <span class="sub">دوس تضيفه كصنف جديد</span>
        </span>
      </button>`;
  }
  if (!html) html = '<div class="empty">مفيش نتايج — جرّب اسم تاني أو اكتب الباركود كامل</div>';
  host.innerHTML = html;
}

function renderCart() {
  const list = document.getElementById('cartList');
  const empty = document.getElementById('cartEmpty');
  const { count, total } = cartTotals();
  document.getElementById('cartCount').textContent = count ? '(' + qtyText(count) + ')' : '';
  document.getElementById('cartTotal').textContent = money(total);
  document.getElementById('btnPay').disabled = state.cart.length === 0;
  const clearBtn = document.getElementById('btnClearCart');
  if (clearBtn) clearBtn.classList.toggle('hidden', state.cart.length === 0);

  if (!state.cart.length) {
    list.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  list.innerHTML = state.cart.map((l, i) => {
    const prod = state.products.find((x) => x.id === l.productId);
    const lp = isKg(prod)
      ? `${wtText(l.qty)} كجم × ${money(l.price)}`
      : `${money(l.price)} × ${qtyText(l.qty)}`;
    return `
    <li class="line" data-pid="${esc(l.productId)}">
      <span class="grow">
        <span class="nm"><span class="idx num">${i + 1}</span>${esc(l.name)}</span>
        <span class="lp num">${lp}</span>
      </span>
      <span class="rt num">${money(l.price * l.qty)}</span>
      <span class="stepper">
        <button data-minus="${i}" type="button" aria-label="أقل">−</button>
        <span class="q num">${isKg(prod) ? wtText(l.qty) : qtyText(l.qty)}</span>
        <button data-plus="${i}" type="button" aria-label="أكتر">+</button>
      </span>
    </li>`;
  }).join('');
}

function todaySales() {
  const start = todayStart();
  return state.sales.filter((s) => s.at >= start);
}

function renderStock() {
  const lowCount = state.products.filter(isLow).length;
  const tSales = todaySales();
  const tTotal = tSales.reduce((a, s) => a + saleNet(s), 0);
  const startOfDay = todayStart();
  const tReturns = state.sales.reduce((a, s) =>
    a + (s.returns || []).filter((r) => r.at >= startOfDay).reduce((b, r) => b + Number(r.total || 0), 0), 0);

  document.getElementById('stProducts').textContent = state.products.length;
  document.getElementById('stLow').textContent = lowCount;
  document.getElementById('stSalesTotal').textContent = money(tTotal);
  document.getElementById('stSalesCount').textContent = tSales.length;
  const profit = profitOfDay(tSales);
  const profitEl = document.getElementById('stProfit');
  if (profitEl) profitEl.textContent = money(profit.profit);
  const profitNote = document.getElementById('profitNote');
  if (profitNote) {
    if (profit.missingQty > 0) {
      profitNote.classList.remove('hidden');
      profitNote.textContent = 'الرقم ده جزئي: ' + qtyText(profit.missingQty) + ' قطعة اتباعت من غير سعر شراء.';
    } else {
      profitNote.classList.add('hidden');
      profitNote.textContent = '';
    }
  }
  const retLine = document.getElementById('todayReturns');
  if (retLine) retLine.textContent = tReturns > 0 ? 'مرتجع النهاردة: ' + money(tReturns) + ' ' + CURRENCY : '';

  let list = state.products;
  if (state.lowOnly) list = list.filter(isLow);
  if (state.stockQuery.trim()) list = searchProducts(state.stockQuery, list);

  const host = document.getElementById('stockList');
  if (!list.length) {
    host.innerHTML = '<div class="empty">مفيش أصناف هنا</div>';
  } else {
    host.innerHTML = list.map((p) => {
      const badge = Number(p.qty) <= 0
        ? '<span class="badge out">خلص</span>'
        : isLow(p) ? '<span class="badge low">قرب يخلص</span>' : '';
      const both = stockBothWays(p);
      return `
        <button class="prow" data-edit="${esc(p.id)}" type="button">
          <span class="grow">
            <span class="nm">${esc(p.name)} ${badge}</span>
            <span class="sub num">${esc(p.barcode || 'بدون باركود')} • ${money(p.price)} ${CURRENCY}</span>
          </span>
          <span class="qty num">${isKg(p) ? wtText(p.qty) : qtyText(p.qty)} <small>${isKg(p) ? 'كجم' : 'قطعة'}</small>${both ? `<span class="ct num">${esc(both)}</span>` : ''}</span>
        </button>`;
    }).join('');
  }

  // today's sales list
  const salesHost = document.getElementById('todaySales');
  if (!tSales.length) {
    salesHost.innerHTML = '<div class="empty">لسه مفيش مبيعات النهاردة</div>';
  } else {
    salesHost.innerHTML = tSales.slice(0, 20).map((s) => `
      <button class="sale" data-sale="${esc(s.id)}" type="button">
        <span>
          <span class="t num">${esc(timeText(s.at))}</span>
          <span class="t num"> • ${esc(s.invoiceNo || '')}</span>
        </span>
        ${saleStatusBadge(s)}
        <span class="tot num">${money(saleNet(s))} ${CURRENCY}</span>
      </button>`).join('');
  }

  // aggregated items sold today
  const agg = {};
  for (const s of tSales) {
    for (const it of s.items || []) {
      const k = it.productId || it.name;
      if (!agg[k]) agg[k] = { name: it.name, qty: 0, total: 0 };
      agg[k].qty += it.qty;
      agg[k].total += it.qty * it.price;
    }
  }
  // best sellers and the reorder list, ranked by what actually sold
  const sold = soldByProduct();
  const topHost = document.getElementById('topSellers');
  const reorderHost = document.getElementById('reorderList');
  const ranked = [...sold.entries()]
    .map(([id, v]) => ({ id: id, qty: v.qty, money: v.money, name: (state.products.find((x) => x.id === id) || {}).name || v.name }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 10);
  if (topHost) {
    topHost.innerHTML = ranked.length
      ? ranked.map((r, i) => {
          const prod = state.products.find((x) => x.id === r.id);
          return `<div class="sale">
            <span class="t num">${i + 1}</span>
            <span class="grow">${esc(r.name)}</span>
            <span class="t num">${qtyWithUnit(prod, r.qty)}</span>
            <span class="tot num">${money(r.money)} ${CURRENCY}</span>
          </div>`;
        }).join('')
      : '<div class="empty">لسه مفيش مبيعات كفاية للترتيب — أول ما تبيع هيتعمل هنا.</div>';
  }
  if (reorderHost) {
    const low = state.products.filter(isLow).map((p) => {
      const s = sold.get(p.id);
      return { p: p, soldQty: s ? s.qty : 0 };
    }).sort((a, b) => (b.soldQty - a.soldQty) || (Number(a.p.qty) - Number(b.p.qty)));
    reorderHost.innerHTML = low.length
      ? low.map((r) => `<div class="sale">
          <span class="grow">${esc(r.p.name)}</span>
          <span class="t num">${r.soldQty > 0 ? 'اتبيع ' + qtyWithUnit(r.p, r.soldQty) : 'لسه مفيش مبيعات'}</span>
          <span class="tot num">متبقي ${qtyWithUnit(r.p, r.p.qty)}</span>
        </div>`).join('')
      : '<div class="empty">مفيش أصناف قرب تخلص.</div>';
  }

  const rows = Object.values(agg).sort((a, b) => b.total - a.total);
  const itemsHost = document.getElementById('todayItems');
  itemsHost.innerHTML = rows.length
    ? '<div class="items-sold">' + rows.map((r) =>
        `<div><span>${esc(r.name)} <span class="muted num">× ${qtyText(r.qty)}</span></span><span class="num">${money(r.total)}</span></div>`
      ).join('') + '</div>'
    : '';
}

function renderSettings() {
  document.getElementById('setShop').value = state.shop.name;
  document.getElementById('setThreshold').value = String(state.shop.threshold);
  const sc = document.getElementById('setScanner');
  if (sc) sc.checked = state.shop.scanner === true;
  syncGuardUI();
}

function renderAll() {
  renderHeader();
  renderCashierResults();
  renderCart();
  renderStock();
  renderSettings();
  document.getElementById('chipAll').classList.toggle('on', !state.lowOnly);
  document.getElementById('chipLow').classList.toggle('on', state.lowOnly);
  syncHeaderHeight();
}

/* ---------------- sheets ---------------- */

const sheetHost = document.getElementById('sheetHost');
const sheetEl = document.getElementById('sheet');

function openSheet(html, opts) {
  sheetEl.innerHTML = '<button class="sheet-close" id="sheetClose" type="button" aria-label="إغلاق"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button>' + html;
  sheetHost.classList.add('on');
  const onClose = (opts && opts.onClose) || null;
  const close = () => { sheetHost.classList.remove('on'); sheetEl.innerHTML = ''; if (onClose) onClose(); };
  document.getElementById('sheetClose').onclick = close;
  document.getElementById('backdrop').onclick = close;
  sheetEl._close = close;
  return close;
}

function closeSheet() {
  if (sheetEl._close) sheetEl._close();
  setTimeout(hwFocus, 80);
}

/* ---------------- cashier flows ---------------- */

let addDraft = null;
let addSheetTab = 'stock';

function barcodeIssue(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return { level: 'warn', text: 'من غير باركود مابتعرفش تمسحه بالكاميرا — لو الصنف ليه باركود امسحه.' };
  if (/[^\d\s-]/.test(txt)) return { level: 'bad', text: 'الباركود أرقام بس — شيل الحروف والرموز.' };
  const digits = digitsOnly(txt);
  if (digits.length < 6) return { level: 'bad', text: 'الباركود قصير أوي — أقل حاجة 6 أرقام.' };
  if (digits.length > 14) return { level: 'bad', text: 'الباركود طويل أوي — أقصى حاجة 14 رقم.' };
  return null;
}

function duplicateOf(barcode, ignoreId) {
  const c = digitsOnly(barcode);
  if (!c) return null;
  return state.products.find((p) => digitsOnly(p.barcode) === c && p.id !== ignoreId) || null;
}

function openAddProductSheet(prefill, opts) {
  const p0 = prefill || {};
  const o = opts || {};
  if (o.fresh) addDraft = null;
  if (!o.resume) addSheetTab = state.tab;
  const d = Object.assign({ name: '', barcode: '', price: '', qty: '0', perCarton: '', cost: '' }, addDraft || {}, p0);
  const addAfter = !!o.addToCart;

  openSheet(`
    <h3>صنف جديد</h3>
    <div class="sub">امسح باركود الصنف أو اكتبه</div>
    <label class="field"><span>اسم الصنف</span>
      <input id="npName" class="input" placeholder="مثال: لبن جهينة 1 لتر" autocomplete="off" value="${esc(d.name || '')}"></label>
    <label class="field"><span>الباركود</span>
      <div class="bc-row">
        <input id="npBarcode" class="input num" inputmode="numeric" autocomplete="off" value="${esc(d.barcode || '')}">
        <button class="btn soft" id="npScan" type="button">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7.5 12h9"/></svg>
          مسح
        </button>
      </div>
    </label>
    <div class="note" id="npNote"></div>
    <div class="dup hidden" id="npDup"></div>
    <div class="row" style="gap:10px">
      <label class="field grow"><span>السعر (${CURRENCY})</span>
        <input id="npPrice" class="input num" inputmode="decimal" placeholder="0.00" value="${esc(d.price || '')}"></label>
      <label class="field grow"><span>الكمية في المخزن</span>
        <input id="npQty" class="input num" inputmode="numeric" value="${esc(d.qty || '0')}"></label>
    </div>
    <div class="field"><span>الوحدة</span>
      <div class="seg" id="npUnit">
        <button data-u="piece" type="button" class="${d.unit === 'kg' ? '' : 'on'}">قطعة</button>
        <button data-u="kg" type="button" class="${d.unit === 'kg' ? 'on' : ''}">كيلو</button>
      </div>
    </div>
    <label class="field"><span>سعر الشراء (${CURRENCY}) — اختياري</span>
      <input id="npCost" class="input num" inputmode="decimal" placeholder="سيبه فاضي لو مش عارفه" value="${esc(d.cost || '')}"></label>
    <label class="field"><span>الكرتونة فيها كام؟ (اختياري)</span>
      <input id="npPerCarton" class="input num" inputmode="numeric" placeholder="مثال: 12" value="${esc(d.perCarton || '')}"></label>
    <div class="note">سيبه فاضي لو بتشتري بالقطعة. لو كتبت الرقم، هتقدر تضيف المخزون بعد كده بالكرتونة على طول.</div>
    <div class="sheet-actions">
      <button class="btn block" id="npSave" type="button">حفظ الصنف</button>
    </div>
  `);

  const nameEl = document.getElementById('npName');
  const bcEl = document.getElementById('npBarcode');
  const priceEl = document.getElementById('npPrice');
  const qtyEl = document.getElementById('npQty');
  const noteEl = document.getElementById('npNote');
  const dupEl = document.getElementById('npDup');
  const saveBtn = document.getElementById('npSave');

  let npUnit = d.unit === 'kg' ? 'kg' : 'piece';
  const npUnitEl = document.getElementById('npUnit');
  if (npUnitEl) {
    npUnitEl.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        npUnit = b.dataset.u;
        npUnitEl.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.u === npUnit));
      };
    });
  }

  let duplicate = null;

  function remember() {
    addDraft = {
      name: nameEl.value,
      barcode: bcEl.value,
      price: priceEl.value,
      qty: qtyEl.value,
      cost: (document.getElementById('npCost') || {}).value || '',
      perCarton: (document.getElementById('npPerCarton') || {}).value || ''
    };
  }

  function check() {
    remember();
    const issue = barcodeIssue(bcEl.value);
    noteEl.className = 'note' + (issue ? ' ' + issue.level : '');
    noteEl.textContent = issue ? issue.text : '';

    duplicate = duplicateOf(bcEl.value, null);
    if (duplicate) {
      dupEl.classList.remove('hidden');
      dupEl.innerHTML = `
        <h4>الصنف ده متسجل قبل كده</h4>
        <div class="d-name">${esc(duplicate.name)}</div>
        <div class="d-sub num">الباركود ${esc(duplicate.barcode)} • متبقي ${qtyText(duplicate.qty)} في المخزن${stockBothWays(duplicate) ? ' (' + esc(stockBothWays(duplicate)) + ')' : ''}</div>
        <div class="d-actions">
          <button class="btn ghost" id="npOpenExisting" type="button">افتح الصنف</button>
          <button class="btn" id="npAddStock" type="button">ضيف كمية</button>
        </div>`;
      document.getElementById('npOpenExisting').onclick = () => {
        addDraft = null;
        closeSheet();
        switchTab('stock');
        openProductSheet(duplicate.id);
      };
      document.getElementById('npAddStock').onclick = () => {
        addDraft = null;
        closeSheet();
        switchTab('stock');
        openProductSheet(duplicate.id, { focusQty: true });
      };
    } else {
      dupEl.classList.add('hidden');
      dupEl.innerHTML = '';
    }

    const blocked = !!duplicate || (issue && issue.level === 'bad');
    saveBtn.disabled = blocked;
    saveBtn.textContent = duplicate ? 'الباركود مستخدم — افتح الصنف الموجود' : 'حفظ الصنف';
  }

  bcEl.addEventListener('input', check);
  bcEl.addEventListener('blur', check);
  document.getElementById('npScan').onclick = () => {
    remember();
    closeSheet();
    switchTab('cashier');
    startScan('newproduct');
  };
  check();
  nameEl.focus();

  saveBtn.onclick = async () => {
    const name = nameEl.value.trim();
    const bc = digitsOnly(bcEl.value);
    const price = Number(priceEl.value);
    const qty = Number(qtyEl.value || 0);
    const issue = barcodeIssue(bcEl.value);

    if (!name) { toast('اكتب اسم الصنف'); nameEl.focus(); return; }
    if (!(price > 0)) { toast('اكتب سعر صحيح'); priceEl.focus(); return; }
    if (issue && issue.level === 'bad') { toast(issue.text); bcEl.focus(); return; }
    if (duplicateOf(bc, null)) { check(); toast('الصنف ده متسجل قبل كده'); return; }

    const pcRaw = String((document.getElementById('npPerCarton') || {}).value || '').trim();
    let perCarton = 0;
    if (pcRaw !== '') {
      const n = Number(pcRaw);
      if (!Number.isFinite(n) || Math.floor(n) !== n || n < 1) { toast('عدد القطع في الكرتونة لازم يكون رقم صحيح — أو سيبه فاضي'); return; }
      perCarton = n >= 2 ? n : 0;
    }

    const costRaw = String((document.getElementById('npCost') || {}).value || '').trim();
    let costVal = null;
    if (costRaw !== '') {
      const c = Number(costRaw);
      if (!Number.isFinite(c) || c < 0) { toast('سعر الشراء لازم يكون رقم — أو سيبه فاضي'); return; }
      costVal = Math.round(c * 100) / 100;
    }

    const now = Date.now();
    const product = { id: uid(), name, barcode: bc, price, qty: Number.isFinite(qty) ? qty : 0, createdAt: now, updatedAt: now };
    if (perCarton > 0) product.perCarton = perCarton;
    if (costVal !== null) product.cost = costVal;
    if (npUnit === 'kg') product.unit = 'kg';
    await putRec('products', product);
    addDraft = null;
    await loadAll();
    if (addSheetTab && addSheetTab !== state.tab) switchTab(addSheetTab);
    renderAll();
    closeSheet();
    toast('اتضاف: ' + name);
    if (addAfter) {
      const r = addToCart(product, 1);
      if (!r.ok) refuseAdd(product, r);
    }
  };
}

function openWeightSheet(product, opts) {
  const o = opts || {};
  const p = product;
  const editing = o.index != null && state.cart[o.index];
  const start = editing ? state.cart[o.index].qty : 1;
  const others = state.cart.reduce((a, l, i) =>
    a + (l.productId === p.id && i !== o.index ? l.qty : 0), 0);
  const available = Math.round((Number(p.qty) - others) * 1000) / 1000;
  openSheet(`
    <h3>${esc(p.name)}</h3>
    <div class="sub num">${money(p.price)} ${CURRENCY} للكيلو • متاح ${wtText(Math.max(available, 0))} كجم</div>
    <label class="field"><span>الوزن (كجم)</span>
      <input id="wtIn" class="input num" inputmode="decimal" value="${wtText(start)}"></label>
    <div class="quick">
      <button data-w="0.25" type="button" dir="ltr">0.250</button>
      <button data-w="0.5" type="button" dir="ltr">0.500</button>
      <button data-w="0.75" type="button" dir="ltr">0.750</button>
      <button data-w="1" type="button" dir="ltr">1.000</button>
    </div>
    <div class="kv"><span>الإجمالي</span><b id="wtTotal" class="num">0.00</b></div>
    <div class="sheet-actions"><button class="btn block" id="wtAdd" type="button">${editing ? 'تعديل الوزن' : 'ضيف للسلة'}</button></div>
  `);
  const inp = document.getElementById('wtIn');
  const tot = document.getElementById('wtTotal');
  const readW = () => Math.round((Number(inp.value) || 0) * 1000) / 1000;
  const upd = () => { tot.textContent = money(readW() * Number(p.price)) + ' ' + CURRENCY; };
  inp.oninput = upd;
  document.querySelectorAll('.quick [data-w]').forEach((b) => {
    b.onclick = () => { inp.value = wtText(Number(b.dataset.w)); upd(); };
  });
  upd();
  try { inp.focus(); inp.select(); } catch (e) {}

  document.getElementById('wtAdd').onclick = () => {
    const w = readW();
    if (!(w > 0)) { toast('اكتب وزن صحيح'); return; }
    if (w > available + 1e-9) {
      toast('متبقي ' + wtText(Math.max(available, 0)) + ' كجم بس: ' + p.name);
      return;
    }
    if (editing) {
      state.cart[o.index].qty = w;
      closeSheet();
      renderCart();
      return;
    }
    const r = addToCart(p, w);
    closeSheet();
    if (!r.ok) refuseAdd(p, r);
  };
}

function openProductSheet(productId, opts) {
  const p = state.products.find((x) => x.id === productId);
  if (!p) return;
  const focusQty = !!(opts && opts.focusQty);
  const pc = isKg(p) ? 0 : perCartonOf(p);
  const both = stockBothWays(p);
  const cost0 = costOf(p);
  openSheet(`
    <h3>${esc(p.name)}</h3>
    <div class="sub num">${esc(p.barcode || 'بدون باركود')} • متبقي ${stockText(p)}${both ? ' (' + esc(both) + ')' : ''} • ${money(p.price)} ${CURRENCY}${isKg(p) ? ' للكيلو' : ''}</div>
    <div class="profit-line hidden" id="epProfit">
      <span>مكسب القطعة: <b class="num" id="epProfitUnit">—</b></span>
      <span>نسبة المكسب: <b class="num" id="epProfitPct">—</b></span>
    </div>

    ${pc ? `<div class="seg" id="epMode">
      <button data-m="piece" class="on" type="button">بالقطعة</button>
      <button data-m="carton" type="button">بالكرتونة</button>
    </div>` : ''}

    <div id="epPieceBox">
      <label class="field"><span>كمية تدخل المخزن</span>
        <input id="epAdd" class="input num" inputmode="numeric" placeholder="اكتب الكمية"></label>
      <div class="quick">
        <button data-q="1" type="button" dir="ltr">+1</button>
        <button data-q="6" type="button" dir="ltr">+6</button>
        <button data-q="12" type="button" dir="ltr">+12</button>
        <button data-q="24" type="button" dir="ltr">+24</button>
      </div>
    </div>

    ${pc ? `<div id="epCartonBox" class="hidden">
      <label class="field"><span>عدد الكراتين (الكرتونة ${qtyText(pc)} قطعة)</span>
        <input id="epCartons" class="input num" inputmode="numeric" placeholder="اكتب عدد الكراتين"></label>
      <div class="conv num" id="epConv">اكتب عدد الكراتين</div>
    </div>` : ''}

    <button class="btn block" id="epAddSave" type="button">إضافة للمخزن</button>

    <h3 style="font-size:16px;margin:18px 0 10px">تعديل بيانات الصنف</h3>
    <label class="field"><span>الاسم</span><input id="epName" class="input" value="${esc(p.name)}"></label>
    <label class="field"><span>الباركود</span><input id="epBarcode" class="input num" inputmode="numeric" value="${esc(p.barcode)}"></label>
    <div class="field"><span>الوحدة</span>
      <div class="seg" id="epUnit">
        <button data-u="piece" type="button" class="${isKg(p) ? '' : 'on'}">قطعة</button>
        <button data-u="kg" type="button" class="${isKg(p) ? 'on' : ''}">كيلو</button>
      </div>
    </div>
    <label class="field"><span>السعر (${CURRENCY})</span><input id="epPrice" class="input num" inputmode="decimal" value="${esc(p.price)}"></label>
    <label class="field"><span>سعر الشراء (${CURRENCY})</span>
      <input id="epCost" class="input num" inputmode="decimal" placeholder="سيبه فاضي لو مش عارفه" value="${cost0 !== null ? cost0 : ''}"></label>
    <label class="field"><span>الكرتونة فيها كام؟</span>
      <input id="epPerCarton" class="input num" inputmode="numeric" placeholder="مثال: 12" value="${pc ? pc : ''}"></label>
    <div class="note">لو غيّرت عدد القطع في الكرتونة، الكمية اللي في المخزن مابتتغيرش — التغيير بيمشي على الإضافات الجديدة بس.</div>
    <div class="sheet-actions">
      <button class="btn ghost block" id="epSave" type="button">حفظ التعديلات</button>
      <button class="btn danger block" id="epDelete" type="button">حذف الصنف</button>
    </div>
  `);

  document.querySelectorAll('.quick button').forEach((b) => {
    b.onclick = () => { document.getElementById('epAdd').value = b.dataset.q; };
  });
  if (focusQty) document.getElementById('epAdd').focus();

  function epShowProfit() {
    const box = document.getElementById('epProfit');
    if (!box) return;
    const pr = Number(document.getElementById('epPrice').value);
    const raw = String(document.getElementById('epCost').value || '').trim();
    const c = raw === '' ? null : Number(raw);
    const okBoth = c !== null && Number.isFinite(c) && c >= 0 && pr > 0;
    if (!okBoth) { box.classList.add('hidden'); return; }
    document.getElementById('epProfitUnit').textContent = money(pr - c) + ' ' + CURRENCY;
    document.getElementById('epProfitPct').textContent = marginPct(pr, c) + '%';
    box.classList.remove('hidden');
  }
  document.getElementById('epPrice').addEventListener('input', epShowProfit);
  document.getElementById('epCost').addEventListener('input', epShowProfit);
  epShowProfit();

  let epUnit = isKg(p) ? 'kg' : 'piece';
  const epUnitEl = document.getElementById('epUnit');
  if (epUnitEl) {
    epUnitEl.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        epUnit = b.dataset.u;
        epUnitEl.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.u === epUnit));
      };
    });
  }

  let epMode = 'piece';
  const epModeEl = document.getElementById('epMode');
  const epConvEl = document.getElementById('epConv');
  const epCartonsEl = document.getElementById('epCartons');

  function epConv() {
    if (!epConvEl || !epCartonsEl) return;
    const n = Math.floor(Number(epCartonsEl.value));
    if (!Number.isFinite(n) || n <= 0) { epConvEl.textContent = 'اكتب عدد الكراتين'; epConvEl.className = 'conv num'; return; }
    epConvEl.textContent = cartonText(n) + ' = ' + qtyText(n * pc) + ' قطعة';
    epConvEl.className = 'conv num on';
  }
  function epSetMode(m) {
    epMode = m;
    if (epModeEl) epModeEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
    const pb = document.getElementById('epPieceBox');
    const cb = document.getElementById('epCartonBox');
    if (pb) pb.classList.toggle('hidden', m !== 'piece');
    if (cb) cb.classList.toggle('hidden', m !== 'carton');
    if (m === 'carton' && epCartonsEl) { epConv(); epCartonsEl.focus(); }
  }
  if (epModeEl) {
    epModeEl.querySelectorAll('button').forEach((b) => { b.onclick = () => epSetMode(b.dataset.m); });
    epCartonsEl.addEventListener('input', epConv);
    epSetMode('piece');
  }

  document.getElementById('epAddSave').onclick = async () => {
    let add = 0;
    if (epMode === 'carton' && pc) {
      const n = Math.floor(Number(epCartonsEl.value));
      if (!Number.isFinite(n) || n <= 0) { toast('اكتب عدد الكراتين'); epCartonsEl.focus(); return; }
      add = n * pc;
    } else {
      add = Number(document.getElementById('epAdd').value);
      if (!Number.isFinite(add) || add === 0) { toast('اكتب كمية'); return; }
    }
    p.qty = Number(p.qty) + add;
    p.updatedAt = Date.now();
    await putRec('products', p);
    await loadAll();
    renderAll();
    closeSheet();
    const bothNow = stockBothWays(p);
    toast('المخزون بقى ' + qtyText(p.qty) + (bothNow ? ' — ' + bothNow : ''));
  };

  document.getElementById('epSave').onclick = async () => {
    const name = document.getElementById('epName').value.trim();
    const bc = digitsOnly(document.getElementById('epBarcode').value);
    const price = Number(document.getElementById('epPrice').value);
    if (!name) { toast('اكتب اسم الصنف'); return; }
    if (!(price > 0)) { toast('اكتب سعر صحيح'); return; }
    const clash = bc ? findByBarcode(bc) : null;
    if (clash && clash.id !== p.id) { toast('الباركود ده مستخدم في صنف تاني'); return; }
    const costRaw = String(document.getElementById('epCost').value || '').trim();
    let costVal = null;
    if (costRaw !== '') {
      const c = Number(costRaw);
      if (!Number.isFinite(c) || c < 0) { toast('سعر الشراء لازم يكون رقم — أو سيبه فاضي'); return; }
      costVal = Math.round(c * 100) / 100;
    }
    const pcRaw = document.getElementById('epPerCarton').value.trim();
    let perCarton = 0;
    if (pcRaw !== '') {
      const n = Number(pcRaw);
      if (!Number.isFinite(n) || Math.floor(n) !== n || n < 1) { toast('عدد القطع في الكرتونة لازم يكون رقم صحيح — أو سيبه فاضي'); return; }
      perCarton = n >= 2 ? n : 0;
    }
    p.name = name; p.barcode = bc; p.price = price; p.updatedAt = Date.now();
    if (perCarton > 0) p.perCarton = perCarton; else delete p.perCarton;
    if (costVal !== null) p.cost = costVal; else delete p.cost;
    if (epUnit === 'kg') { p.unit = 'kg'; delete p.perCarton; } else { delete p.unit; }
    await putRec('products', p);
    await loadAll();
    renderAll();
    closeSheet();
    toast('اتحفظ');
  };

  document.getElementById('epDelete').onclick = () => {
    confirmSheet('حذف الصنف؟', 'هيتشال من المخزن نهائي. الفواتير القديمة مابتتأثرش.', async () => {
      await delRec('products', p.id);
      await loadAll();
      renderAll();
      closeSheet();
      toast('اتحذف');
    });
  };
}

function confirmSheet(title, sub, onYes) {
  openSheet(`
    <h3>${esc(title)}</h3>
    <div class="sub">${esc(sub || '')}</div>
    <div class="sheet-actions">
      <button class="btn danger block" id="cfYes" type="button">أيوه</button>
      <button class="btn ghost block" id="cfNo" type="button">إلغاء</button>
    </div>
  `);
  document.getElementById('cfNo').onclick = closeSheet;
  document.getElementById('cfYes').onclick = onYes;
}

/* ---------------- payment ---------------- */

function openPaySheet() {
  const { count, total } = cartTotals();
  if (!state.cart.length) { toast('السلة فاضية'); return; }
  openSheet(`
    <h3>الدفع</h3>
    <div class="sub">${itemsLabel(count)}</div>
    <div class="receipt-total num" style="margin:0 0 6px">${money(total)} <span style="font-size:18px">${CURRENCY}</span></div>
    <label class="field"><span>المبلغ اللي اتدفع كاش</span>
      <input id="payCash" class="input num" inputmode="decimal" placeholder="${money(total)}"></label>
    <div class="quick">
      <button data-cash="${total}" type="button">المبلغ بالظبط</button>
      <button data-cash="50" type="button">50</button>
      <button data-cash="100" type="button">100</button>
      <button data-cash="200" type="button">200</button>
      <button data-cash="500" type="button">500</button>
    </div>
    <div class="kv"><span>الباقي</span><b id="payChange" class="num">0.00</b></div>
    <div class="sheet-actions">
      <button class="btn block" id="payConfirm" type="button">تم الدفع</button>
    </div>
  `);
  const cashEl = document.getElementById('payCash');
  const changeEl = document.getElementById('payChange');
  const upd = () => {
    const cash = Number(cashEl.value);
    const ch = Number.isFinite(cash) && cash > 0 ? cash - total : 0;
    changeEl.textContent = money(Math.max(ch, 0));
    changeEl.style.color = ch < -0.001 ? 'var(--danger)' : 'var(--ink)';
  };
  cashEl.oninput = upd;
  document.querySelectorAll('.quick [data-cash]').forEach((b) => {
    b.onclick = () => { cashEl.value = Number(b.dataset.cash).toFixed(2); upd(); };
  });
  document.getElementById('payConfirm').onclick = async () => {
    const cashRaw = cashEl.value.trim();
    const cash = cashRaw === '' ? total : Number(cashRaw);
    if (!Number.isFinite(cash)) { toast('اكتب مبلغ صحيح'); return; }
    if (cash + 0.001 < total) { toast('المبلغ أقل من الإجمالي'); return; }
    await finishSale(cash);
  };
}

async function finishSale(cash) {
  const { total } = cartTotals();
  const sale = {
    id: uid(),
    invoiceNo: nextInvoiceNo(),
    at: Date.now(),
    items: state.cart.map((l) => ({ productId: l.productId, name: l.name, price: l.price, qty: l.qty })),
    total: Math.round(total * 100) / 100,
    cash: Math.round(Number(cash) * 100) / 100,
    change: Math.round((Number(cash) - total) * 100) / 100,
    payment: 'cash',
    returns: []
  };

  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['sales', 'products'], 'readwrite');
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.objectStore('sales').put(sale);
    const ps = t.objectStore('products');
    for (const it of sale.items) {
      const get = ps.get(it.productId);
      get.onsuccess = () => {
        const p = get.result;
        if (!p) return;
        p.qty = Math.max(0, Number(p.qty) - Number(it.qty));
        p.updatedAt = Date.now();
        ps.put(p);
      };
    }
  });

  await putRec('settings', { key: 'shop', value: state.shop });

  state.cart = [];
  await loadAll();
  renderAll();
  buzz(60);
  showReceipt(sale, true);
  /* طابعة الإيصالات: تطبع الفاتورة لوحدها لو الخيار شغال */
  if (printerCfg().auto === true && printerConnected()) setTimeout(() => printSale(sale), 700);
}

function receiptText(sale) {
  const date = dateText(sale.at);
  const time = timeText(sale.at);
  const lines = (sale.items || []).map((it) =>
    qtyText(it.qty) + ' × ' + it.name + ' = ' + money(it.qty * it.price)
  );
  return [
    '🧾 ' + state.shop.name,
    'فاتورة ' + (sale.invoiceNo || ''),
    date + ' - ' + time,
    '--------------------',
    ...lines,
    '--------------------',
    'الإجمالي: ' + money(sale.total) + ' ' + CURRENCY,
    ...(saleReturnedTotal(sale) > 0 ? ['مرتجع: ' + money(saleReturnedTotal(sale)) + ' ' + CURRENCY, 'الصافي: ' + money(saleNet(sale)) + ' ' + CURRENCY] : []),
    'المدفوع: ' + money(sale.cash) + ' ' + CURRENCY,
    'الباقي: ' + money(sale.change) + ' ' + CURRENCY,
    'شكراً لزيارتكم'
  ].join('\n');
}

function showReceipt(sale, isNew) {
  const bc = code39Svg(sale.invoiceNo || '', { height: 64, module: 2 });
  const returned = saleReturnedTotal(sale);
  const net = saleNet(sale);
  const status = saleStatus(sale);
  const returnsBlock = returned > 0 ? `
    <div class="kv" style="margin-top:6px"><span>مرتجع</span><b class="num">${money(returned)} ${CURRENCY}</b></div>
    ${(sale.returns || []).map((r) => `
      <div class="kv"><span class="muted">${esc(timeText(r.at))} — ${(r.items || []).map((x) => esc(x.name) + ' ×' + qtyText(x.qty)).join('، ')}</span><b class="num">${money(r.total)}</b></div>
    `).join('')}
  ` : '';

  openSheet(`
    <div class="center">
      <div class="ok-ico"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></div>
      <h3>${isNew ? 'تم البيع' : 'فاتورة'} ${saleStatusBadge(sale)}</h3>
      <div class="sub num">${esc(sale.invoiceNo || '')} • ${esc(dateText(sale.at))} • ${esc(timeText(sale.at))}</div>
      <div class="receipt-total num">${money(net)} <span style="font-size:18px">${CURRENCY}</span></div>
    </div>
    <div class="barcode-box">${bc.svg}<div class="barcode-num num">${esc(sale.invoiceNo || '')}</div></div>
    <div style="margin:10px 0">
      ${(sale.items || []).map((it) => {
        const rq = returnedQtyFor(sale, it.productId);
        const lineNet = Math.max(0, it.qty - rq) * it.price;
        return `<div class="kv"><span>${esc(it.name)} <span class="muted num">× ${qtyText(it.qty)}</span>${rq > 0 ? ' <span class="badge low">اترجع ' + qtyText(rq) + '</span>' : ''}</span><b class="num">${money(lineNet)}</b></div>`;
      }).join('')}
      <div class="kv"><span>المدفوع</span><b class="num">${money(sale.cash)}</b></div>
      <div class="kv"><span>الباقي</span><b class="num">${money(sale.change)}</b></div>
      ${returnsBlock}
    </div>
    <div class="sheet-actions">
      ${printerReady() ? '<button class="btn block" id="rcPrint" type="button">اطبع الفاتورة</button>' : ''}
      <button class="btn ghost block" id="rcShare" type="button">إرسال الفاتورة</button>
      <button class="btn ghost block" id="rcReturn" type="button">مرتجع من الفاتورة دي</button>
      <button class="btn block" id="rcDone" type="button">تمام</button>
    </div>
  `);
  document.getElementById('rcDone').onclick = closeSheet;
  const rcPrint = document.getElementById('rcPrint');
  if (rcPrint) rcPrint.onclick = () => printSale(sale);
  document.getElementById('rcReturn').onclick = () => openReturnSheet(sale.id);
  document.getElementById('rcShare').onclick = async () => {
    const text = receiptText(sale);
    /* جسر أندرويد (Tauri): شير النظام الأصلي بدل navigator.share */
    if (window.AndroidMarket && typeof AndroidMarket.shareText === 'function') {
      try { AndroidMarket.shareText('فاتورة ' + state.shop.name, text); return; } catch (e) { /* fall through */ }
    }
    if (navigator.share) {
      try { await navigator.share({ title: 'فاتورة ' + state.shop.name, text }); return; } catch (e) { /* user cancelled */ }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast('الفاتورة اتنسخت — الصقها في واتساب');
    } catch (e) {
      toast('المتصفح مابيسمحش بالإرسال');
    }
  };
}

/* ---------------- returns ---------------- */

function openReturnsEntry() {
  openSheet(`
    <h3>مرتجع بفاتورة</h3>
    <div class="sub">امسح باركود الفاتورة، أو اكتب رقمها.</div>
    <label class="field"><span>رقم الفاتورة</span>
      <input id="retNo" class="input num" inputmode="text" placeholder="INV00001" autocomplete="off"></label>
    <div class="sheet-actions">
      <button class="btn block" id="retScan" type="button">مسح باركود الفاتورة</button>
      <button class="btn ghost block" id="retOpen" type="button">افتح بالرقم</button>
    </div>
  `);
  document.getElementById('retNo').focus();
  document.getElementById('retScan').onclick = () => {
    closeSheet();
    switchTab('cashier');
    startScan('invoice');
  };
  document.getElementById('retOpen').onclick = () => {
    const v = document.getElementById('retNo').value;
    const sale = findSaleByInvoice(v);
    if (!sale) { beepError(); toast('مفيش فاتورة بالرقم ده'); return; }
    closeSheet();
    openReturnSheet(sale.id);
  };
}

function openReturnSheet(saleId) {
  const sale = state.sales.find((s) => s.id === saleId);
  if (!sale) { toast('الفاتورة مش موجودة'); return; }

  const rows = (sale.items || []).map((it) => {
    const returned = returnedQtyFor(sale, it.productId);
    return {
      productId: it.productId,
      name: it.name,
      price: it.price,
      sold: it.qty,
      returned: returned,
      left: Math.max(0, it.qty - returned)
    };
  });

  if (!rows.some((r) => r.left > 0)) {
    openSheet(`
      <h3>فاتورة ${esc(sale.invoiceNo || '')}</h3>
      <div class="sub">الفاتورة دي اترجعت بالكامل — مفيش حاجة تترجع تاني.</div>
      <div class="sheet-actions"><button class="btn block" id="rDone2" type="button">تمام</button></div>
    `);
    document.getElementById('rDone2').onclick = closeSheet;
    return;
  }

  const sel = rows.map(() => 0);
  const paint = () => {
    document.getElementById('retRows').innerHTML = rows.map((r, i) => `
      <div class="ret-line">
        <span class="grow">
          <span class="nm">${esc(r.name)}</span>
          <span class="lp num">اتبيع ${qtyText(r.sold)} • اترجع ${qtyText(r.returned)} • متبقي ${qtyText(r.left)}</span>
        </span>
        <span class="stepper">
          <button data-rm="${i}" type="button" aria-label="أقل">−</button>
          <span class="q num">${qtyText(sel[i])}</span>
          <button data-rp="${i}" type="button" aria-label="أكتر">+</button>
        </span>
      </div>`).join('');
    const total = rows.reduce((a, r, i) => a + sel[i] * r.price, 0);
    document.getElementById('retTotal').textContent = money(total) + ' ' + CURRENCY;
    document.getElementById('retConfirm').disabled = total <= 0;
  };

  openSheet(`
    <h3>مرتجع — فاتورة ${esc(sale.invoiceNo || '')}</h3>
    <div class="sub num">${esc(dateText(sale.at))} • ${esc(timeText(sale.at))} • ${itemsLabel((sale.items || []).length)}</div>
    <div class="ret-list" id="retRows"></div>
    <div class="kv"><span>قيمة المرتجع</span><b id="retTotal" class="num">0.00</b></div>
    <div class="sheet-actions">
      <button class="btn block" id="retConfirm" type="button" disabled>تأكيد المرتجع</button>
      <button class="btn ghost block" id="retAll" type="button">رجّع كل المتبقي</button>
    </div>
  `);

  document.getElementById('retRows').addEventListener('click', (e) => {
    const plus = e.target.closest('[data-rp]');
    const minus = e.target.closest('[data-rm]');
    if (plus) { const i = Number(plus.dataset.rp); sel[i] = Math.min(rows[i].left, sel[i] + 1); paint(); }
    if (minus) { const i = Number(minus.dataset.rm); sel[i] = Math.max(0, sel[i] - 1); paint(); }
  });
  document.getElementById('retAll').onclick = () => { rows.forEach((r, i) => { sel[i] = r.left; }); paint(); };
  document.getElementById('retConfirm').onclick = async () => {
    const lines = rows
      .map((r, i) => ({ productId: r.productId, name: r.name, price: r.price, qty: sel[i] }))
      .filter((l) => l.qty > 0);
    await applyReturn(sale.id, lines);
  };
  paint();
}

async function applyReturn(saleId, lines) {
  const sale = state.sales.find((s) => s.id === saleId);
  if (!sale || !lines.length) return;
  const rec = {
    at: Date.now(),
    items: lines.map((l) => ({ productId: l.productId, name: l.name, price: l.price, qty: l.qty })),
    total: Math.round(lines.reduce((a, l) => a + l.qty * l.price, 0) * 100) / 100
  };
  sale.returns = sale.returns || [];
  sale.returns.push(rec);

  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['sales', 'products'], 'readwrite');
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.objectStore('sales').put(sale);
    const ps = t.objectStore('products');
    for (const l of lines) {
      const g = ps.get(l.productId);
      g.onsuccess = () => {
        const p = g.result;
        if (!p) return;
        p.qty = Number(p.qty) + Number(l.qty);
        p.updatedAt = Date.now();
        ps.put(p);
      };
    }
  });

  await loadAll();
  renderAll();
  toast('تم المرتجع: ' + money(rec.total) + ' ' + CURRENCY);
  const fresh = state.sales.find((s) => s.id === saleId);
  if (fresh) showReceipt(fresh, false);
}

/* ---------------- sound (Web Audio, generated in code) ---------------- */

let audioCtx = null;

function ensureAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) {
    audioCtx = null;
  }
}

function tone(freq, delay, dur, type, vol, ctx) {
  const c = ctx || audioCtx;
  if (!c || !state.shop.sound) return;
  try {
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    // 4ms attack: a hard edge that cuts through shop noise instead of a polite blip
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.4, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  } catch (e) {}
}

// scanner double blip — the item went into the receipt
function beepSuccess(ctx) {
  tone(2050, 0, 0.045, 'square', 0.50, ctx);
  tone(2600, 0.062, 0.075, 'square', 0.45, ctx);
}
// low descending buzz — barcode not in the catalogue
function beepUnknown(ctx) {
  tone(520, 0, 0.11, 'square', 0.40, ctx);
  tone(380, 0.13, 0.18, 'square', 0.40, ctx);
}
// short harsh triple — rejected
function beepError(ctx) {
  tone(300, 0, 0.09, 'sawtooth', 0.42, ctx);
  tone(225, 0.11, 0.09, 'sawtooth', 0.42, ctx);
  tone(165, 0.22, 0.15, 'sawtooth', 0.40, ctx);
}

/* ---------------- continuous scan panel ---------------- */

const ICON_SCAN = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7.5 12h9"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';
const ICON_SOUND_ON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6.5 9H3v6h3.5L11 19z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
const ICON_SOUND_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6.5 9H3v6h3.5L11 19z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';

const scanState = {
  stream: null,
  timer: null,
  busy: false,
  detector: null,
  lastCode: '',
  lastAt: 0,
  misses: 0,
  mode: 'cart'
};

function syncSoundButton() {
  const b = document.getElementById('btnSound');
  if (!b) return;
  b.innerHTML = state.shop.sound ? ICON_SOUND_ON : ICON_SOUND_OFF;
  b.classList.toggle('off', !state.shop.sound);
  b.setAttribute('aria-pressed', state.shop.sound ? 'true' : 'false');
}

function panelOpen() {
  return !document.getElementById('scanPanel').classList.contains('hidden');
}

function setScanLast(t) {
  const el = document.getElementById('scanLast');
  if (el) el.textContent = t;
}

function flashPanel(bad) {
  const f = document.getElementById('scanFlash');
  if (!f) return;
  f.classList.toggle('bad', !!bad);
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), bad ? 260 : 150);
}

function showScanAlert(text) {
  const el = document.getElementById('scanAlert');
  if (!el) return;
  if (!text) { el.classList.remove('on'); el.textContent = ''; return; }
  el.textContent = text;
  el.classList.add('on');
}

function showScanMsg(text) {
  document.getElementById('scanMsgText').textContent = text;
  document.getElementById('scanMsg').classList.remove('hidden');
  document.getElementById('cameraVideo').style.visibility = 'hidden';
}

function hideScanMsg() {
  document.getElementById('scanMsg').classList.add('hidden');
  document.getElementById('cameraVideo').style.visibility = 'visible';
}

function setScanButton(active) {
  const btn = document.getElementById('btnScan');
  btn.classList.toggle('on', !!active);
  document.getElementById('btnScanIco').innerHTML = active ? ICON_STOP : ICON_SCAN;
  document.getElementById('btnScanLbl').textContent = active ? 'إيقاف' : 'مسح';
}

function stopScan() {
  /* نطفي الفلاش قبل ما نقفل الكاميرا */
  try { if (scanState.torch) setTorch(false); } catch (e) {}
  scanState.torch = false;
  const torchBtn = document.getElementById('btnTorch');
  if (torchBtn) torchBtn.classList.add('hidden');
  if (scanState.timer) { clearInterval(scanState.timer); scanState.timer = null; }
  if (scanState.stream) {
    scanState.stream.getTracks().forEach((t) => t.stop());
    scanState.stream = null;
  }
  const v = document.getElementById('cameraVideo');
  if (v) v.srcObject = null;
  scanState.detector = null;
  scanState.lastCode = '';
  scanState.misses = 0;
  document.getElementById('scanPanel').classList.add('hidden');
  showScanAlert(null);
  hideScanMsg();
  setScanButton(false);
  document.getElementById('scanTitle').textContent = 'مسح متواصل';
  setScanLast('وجّه الكاميرا على الباركود');
  scanState.mode = 'cart';
}

function typeInstead() {
  const wasInvoice = scanState.mode === 'invoice';
  stopScan();
  if (wasInvoice) { openReturnsEntry(); return; }
  const input = document.getElementById('cashierSearch');
  input.focus();
  input.select();
}

async function startScan(mode) {
  const nextMode = mode === 'invoice' ? 'invoice' : mode === 'newproduct' ? 'newproduct' : 'cart';
  if (panelOpen()) {
    if (scanState.mode === nextMode) { stopScan(); return; }
    stopScan();
  }

  scanState.mode = nextMode;
  ensureAudio(); // created on the tap so the browser allows the beeps
  document.getElementById('scanPanel').classList.remove('hidden');
  showScanAlert(null);
  document.getElementById('scanTitle').textContent =
    nextMode === 'invoice' ? 'مسح فاتورة' : nextMode === 'newproduct' ? 'باركود الصنف الجديد' : 'مسح متواصل';
  setScanButton(true);
  hideScanMsg();
  setScanLast(nextMode === 'invoice' ? 'امسح باركود الفاتورة'
    : nextMode === 'newproduct' ? 'امسح باركود الصنف الجديد'
    : 'وجّه الكاميرا على الباركود');

  if (!('BarcodeDetector' in window)) {
    beepError();
    showScanMsg('المتصفح ده مابيقراش باركود بالكاميرا. اكتب الباركود أو ابحث بالاسم.');
    setScanLast('اكتب الباركود');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    beepError();
    showScanMsg('مفيش كاميرا متاحة هنا. اكتب الباركود أو ابحث بالاسم.');
    setScanLast('اكتب الباركود');
    return;
  }

  try {
    const formats = window.BarcodeDetector.getSupportedFormats
      ? await window.BarcodeDetector.getSupportedFormats()
      : [];
    const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
    const use = formats && formats.length ? wanted.filter((f) => formats.includes(f)) : wanted;
    scanState.detector = new window.BarcodeDetector(use.length ? { formats: use } : undefined);
  } catch (e) {
    beepError();
    showScanMsg('قارئ الباركود مابيشتغلش هنا. اكتب الباركود أو ابحث بالاسم.');
    setScanLast('اكتب الباركود');
    return;
  }

  try {
    scanState.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
  } catch (e) {
    beepError();
    showScanMsg('مش قادر أفتح الكاميرا. اسمح بالكاميرا من إعدادات المتصفح، أو اكتب الباركود.');
    setScanLast('الكاميرا مقفولة');
    return;
  }

  const video = document.getElementById('cameraVideo');
  video.srcObject = scanState.stream;
  try { await video.play(); } catch (e) {}

  /* الفلاش: زراره بيظهر لما الجهاز يدعمه (كاميرا أو جسر أندرويد) */
  scanState.torch = false;
  const torchBtn = document.getElementById('btnTorch');
  if (torchBtn) torchBtn.classList.toggle('hidden', !torchSupported());
  syncTorchButton();

  scanState.timer = setInterval(tickScan, 300);
}

async function tickScan() {
  if (scanState.busy || !scanState.detector) return;
  // never fire while a sheet (payment, add product, receipt) is on screen
  if (document.getElementById('sheetHost').classList.contains('on')) return;
  const video = document.getElementById('cameraVideo');
  if (!video || !video.videoWidth) return;
  scanState.busy = true;
  try {
    const codes = await scanState.detector.detect(video);
    if (codes && codes.length) {
      scanState.misses = 0;
      const value = String(codes[0].rawValue || '').trim();
      if (value) onScanDetected(value);
    } else {
      // the code has to leave the frame before it can be read again, so one pass
      // never adds the same item twice, and moving to the next item re-arms it
      scanState.misses++;
      if (scanState.misses >= 3) scanState.lastCode = '';
    }
  } catch (e) {
    /* a bad frame is not worth stopping for */
  } finally {
    scanState.busy = false;
  }
}

function onScanDetected(code) {
  const now = Date.now();
  // the same barcode stays in front of the camera for many frames: it is the same
  // item until it leaves the frame (three empty frames re-arm the scanner)
  if (code === scanState.lastCode && now - scanState.lastAt < 400) return;
  if (code === scanState.lastCode) return;
  scanState.lastCode = code;
  scanState.lastAt = now;
  scanState.misses = 0;

  if (scanState.mode === 'newproduct') {
    const existing = duplicateOf(code, null);
    if (existing) {
      beepError();
      flashPanel(true);
      setScanLast('الصنف ده متسجل قبل كده');
      stopScan();
      openAddProductSheet({ barcode: digitsOnly(code) }, { resume: true });
      return;
    }
    beepSuccess();
    flashPanel();
    stopScan();
    openAddProductSheet({ barcode: digitsOnly(code) }, { resume: true });
    return;
  }

  if (scanState.mode === 'invoice') {
    const sale = findSaleByInvoice(code);
    if (sale) {
      beepSuccess();
      flashPanel();
      setScanLast('فاتورة ' + (sale.invoiceNo || ''));
      stopScan();
      openReturnSheet(sale.id);
    } else {
      beepError();
      setScanLast('مفيش فاتورة بالرقم ده');
      toast('مفيش فاتورة بالرقم ده');
    }
    return;
  }

  const product = findByBarcode(code);
  if (!product) {
    beepUnknown();
    setScanLast('باركود جديد: ' + digitsOnly(code));
    openAddProductSheet({ barcode: digitsOnly(code) }, { addToCart: true });
    return;
  }

  const res = addToCart(product, 1);
  if (!res.ok) {
    refuseAdd(product, res);
    return;
  }
  beepSuccess();
  flashPanel();
  showScanAlert(null);
  setScanLast('✓ ' + product.name + ' — ' + money(product.price));
  if (isKg(product)) {
    const idx = state.cart.findIndex((l) => l.productId === product.id);
    openWeightSheet(product, { index: idx });
  }
}

/* ---------------- guard mode: charger alarm ----------------
   The guard only works while this page is open on screen. If the charger is
   pulled it screams; it stops only when charging returns or the PIN is typed. */

const GUARD_HOLD_MS = 1000;
const guard = { alarm: false, battery: null, holdTimer: null, siren: null, vibTimer: null, wakeLock: null };

function guardBatteryApi() {
  return typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function';
}

async function guardHash(text) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('guard:' + text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    let h = 0;
    const str = 'guard:' + text;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return 'f' + (h >>> 0).toString(16);
  }
}

function syncGuardUI() {
  const box = document.getElementById('setGuard');
  if (box) box.checked = state.shop.guardArmed === true;
  const banner = document.getElementById('guardBanner');
  if (banner) banner.classList.toggle('hidden', state.shop.guardArmed !== true);
  document.body.classList.toggle('guard-on', state.shop.guardArmed === true);
  const note = document.getElementById('guardNote');
  if (note) {
    note.textContent = guardBatteryApi()
      ? 'الحماية شغالة طول ما البرنامج مفتوح على الشاشة. لو حد وقّف صوت الموبايل أو قفل البرنامج، مفيش حماية — ده رادع مش قفل.'
      : 'المتصفح ده مابيقولناش إذا كان الموبايل على الشاحن، فالحماية مابشتغلش عليه.';
  }
  const pinBtn = document.getElementById('btnGuardPin');
  if (pinBtn) pinBtn.classList.toggle('hidden', !state.shop.guardPinHash);
  const stockPinBtn = document.getElementById('btnStockPin');
  if (stockPinBtn) stockPinBtn.textContent = state.shop.stockPinHash ? 'تغيير كود المخزن' : 'حط كود للمخزن';
  const stockPinOff = document.getElementById('btnStockPinOff');
  if (stockPinOff) stockPinOff.classList.toggle('hidden', !state.shop.stockPinHash);
}

async function guardWake() {
  if (!('wakeLock' in navigator) || !navigator.wakeLock) return;
  try { guard.wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { guard.wakeLock = null; }
}

function guardReleaseWake() {
  try { if (guard.wakeLock) guard.wakeLock.release(); } catch (e) {}
  guard.wakeLock = null;
}

async function guardListen() {
  if (!guardBatteryApi()) return false;
  if (!guard.battery) {
    try { guard.battery = await navigator.getBattery(); } catch (e) { guard.battery = null; return false; }
    if (guard.battery && guard.battery.addEventListener) guard.battery.addEventListener('chargingchange', onChargingChange);
  }
  return !!guard.battery;
}

function onChargingChange() {
  if (state.shop.guardArmed !== true || !guard.battery) return;
  const charging = guard.battery.charging === true;
  if (charging) {
    clearTimeout(guard.holdTimer);
    guard.holdTimer = null;
    if (guard.alarm) guardSilence('replug');
    return;
  }
  if (guard.alarm) return;
  clearTimeout(guard.holdTimer);
  guard.holdTimer = setTimeout(() => {
    guard.holdTimer = null;
    if (state.shop.guardArmed === true && !guard.alarm && guard.battery && guard.battery.charging === false) guardFire();
  }, GUARD_HOLD_MS);
}

function sirenStart() {
  ensureAudio();
  if (!audioCtx || guard.siren) return;
  try {
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const lfo = audioCtx.createOscillator();
    const lfoGain = audioCtx.createGain();
    const gain = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(820, t);
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(2.2, t);
    lfoGain.gain.setValueAtTime(420, t);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.9, t + 0.06);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t);
    lfo.start(t);
    guard.siren = { osc: osc, lfo: lfo, gain: gain };
  } catch (e) {
    guard.siren = null;
  }
}

function sirenStop() {
  const s = guard.siren;
  guard.siren = null;
  if (!s || !audioCtx) return;
  try {
    const t = audioCtx.currentTime;
    s.gain.gain.cancelScheduledValues(t);
    s.gain.gain.setValueAtTime(s.gain.gain.value || 0.9, t);
    s.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    s.osc.stop(t + 0.12);
    s.lfo.stop(t + 0.12);
  } catch (e) {}
}

function guardFire() {
  if (guard.alarm) return;
  guard.alarm = true;
  const box = document.getElementById('guardAlarm');
  if (box) box.classList.remove('hidden');
  const pin = document.getElementById('gaPin');
  if (pin) { pin.value = ''; }
  const msg = document.getElementById('gaMsg');
  if (msg) msg.textContent = '';
  sirenStart();
  try { navigator.vibrate([600, 250, 600, 250, 600]); } catch (e) {}
  guard.vibTimer = setInterval(() => {
    try { navigator.vibrate([600, 250, 600, 250, 600]); } catch (e) {}
  }, 2000);
}

async function guardSilence(reason) {
  if (!guard.alarm) return;
  guard.alarm = false;
  sirenStop();
  clearInterval(guard.vibTimer);
  guard.vibTimer = null;
  try { navigator.vibrate(0); } catch (e) {}
  const box = document.getElementById('guardAlarm');
  if (box) box.classList.add('hidden');
  if (reason === 'pin') {
    state.shop.guardArmed = false;
    await putRec('settings', { key: 'shop', value: state.shop });
    guardReleaseWake();
    toast('اتقفل — وضع الحماية اتلغى');
  }
  syncGuardUI();
}

async function guardArm() {
  if (!guardBatteryApi()) { toast('المتصفح ده مابيدعمش قراية حالة الشاحن'); syncGuardUI(); return; }
  ensureAudio();
  const okListen = await guardListen();
  if (!okListen) { toast('مابقدرش أقرا حالة الشاحن'); syncGuardUI(); return; }
  state.shop.guardArmed = true;
  await putRec('settings', { key: 'shop', value: state.shop });
  await guardWake();
  syncGuardUI();
  toast('وضع الحماية شغال — سيبه على الشاحن');
}

async function guardDisarm() {
  state.shop.guardArmed = false;
  await putRec('settings', { key: 'shop', value: state.shop });
  clearTimeout(guard.holdTimer);
  guard.holdTimer = null;
  guardReleaseWake();
  if (guard.alarm) await guardSilence('off');
  syncGuardUI();
  toast('وضع الحماية مقفول');
}

function openStockLockSheet() {
  openSheet(`
    <h3>كود المخزن</h3>
    <div class="sub">اكتب الكود اللي حطيته عشان تفتح المخزن.</div>
    <label class="field"><span>الكود</span>
      <input id="slPin" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <div class="note bad" id="slMsg"></div>
    <div class="sheet-actions"><button class="btn block" id="slOpen" type="button">افتح المخزن</button></div>
  `);
  const el = document.getElementById('slPin');
  const msg = document.getElementById('slMsg');
  el.focus();
  const attempt = async () => {
    const v = digitsOnly(el.value).slice(0, 4);
    if (v.length !== 4) { msg.textContent = 'الكود ٤ أرقام'; return; }
    const okPin = state.shop.stockPinHash && (await guardHash(v)) === state.shop.stockPinHash;
    if (!okPin) { msg.textContent = 'الكود غلط'; el.value = ''; el.focus(); return; }
    closeSheet();
    switchTab('stock');
  };
  document.getElementById('slOpen').onclick = attempt;
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); attempt(); } });
}

function requestStockAccess() {
  if (!state.shop.stockPinHash) { switchTab('stock'); return; }
  openStockLockSheet();
}

function openStockPinSetup() {
  openSheet(`
    <h3>كود المخزن</h3>
    <div class="sub">٤ أرقام تعرفها إنت بس. هيتطلب كل مرة تفتح فيها المخزن.</div>
    <label class="field"><span>الكود</span>
      <input id="spPin" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <label class="field"><span>الكود تاني</span>
      <input id="spPin2" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <div class="note bad" id="spMsg"></div>
    <div class="sheet-actions"><button class="btn block" id="spSave" type="button">حفظ الكود</button></div>
  `);
  const p1 = document.getElementById('spPin');
  const p2 = document.getElementById('spPin2');
  const msg = document.getElementById('spMsg');
  p1.focus();
  document.getElementById('spSave').onclick = async () => {
    const a = digitsOnly(p1.value);
    const b = digitsOnly(p2.value);
    if (a.length !== 4) { msg.textContent = 'الكود ٤ أرقام'; p1.focus(); return; }
    if (a !== b) { msg.textContent = 'الكودين مش زي بعض'; p2.focus(); return; }
    state.shop.stockPinHash = await guardHash(a);
    await putRec('settings', { key: 'shop', value: state.shop });
    closeSheet();
    syncGuardUI();
    toast('قفل المخزن شغال');
  };
}

function askStockPin(reason, then) {
  openSheet(`
    <h3>كود المخزن الحالي</h3>
    <div class="sub">${esc(reason)}</div>
    <label class="field"><span>الكود</span>
      <input id="askPin" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <div class="note bad" id="askMsg"></div>
    <div class="sheet-actions"><button class="btn block" id="askGo" type="button">تأكيد</button></div>
  `);
  const el = document.getElementById('askPin');
  const msg = document.getElementById('askMsg');
  el.focus();
  document.getElementById('askGo').onclick = async () => {
    const v = digitsOnly(el.value).slice(0, 4);
    if (v.length !== 4) { msg.textContent = 'الكود ٤ أرقام'; return; }
    if ((await guardHash(v)) !== state.shop.stockPinHash) { msg.textContent = 'الكود غلط'; el.value = ''; return; }
    closeSheet();
    setTimeout(then, 120);
  };
}

function openGuardPinSheet(thenArm) {
  openSheet(`
    <h3>كود الحماية</h3>
    <div class="sub">٤ أرقام تعرفها إنت بس. بيه توقف الصوت لو الشاحن اتفصل.</div>
    <label class="field"><span>الكود</span>
      <input id="gpPin" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <label class="field"><span>الكود تاني</span>
      <input id="gpPin2" class="input num" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off"></label>
    <div class="note bad" id="gpMsg"></div>
    <div class="sheet-actions"><button class="btn block" id="gpSave" type="button">حفظ الكود</button></div>
  `);
  const p1 = document.getElementById('gpPin');
  const p2 = document.getElementById('gpPin2');
  const msg = document.getElementById('gpMsg');
  p1.focus();
  document.getElementById('gpSave').onclick = async () => {
    const a = digitsOnly(p1.value);
    const b = digitsOnly(p2.value);
    if (a.length !== 4) { msg.textContent = 'الكود ٤ أرقام'; p1.focus(); return; }
    if (a !== b) { msg.textContent = 'الكودين مش زي بعض'; p2.focus(); return; }
    state.shop.guardPinHash = await guardHash(a);
    await putRec('settings', { key: 'shop', value: state.shop });
    closeSheet();
    syncGuardUI();
    toast('الكود اتحفظ');
    if (thenArm) await guardArm();
  };
}

/* ---------------- hardware scanner (Zebra DataWedge) ----------------
   DataWedge sends the barcode to the page as keystrokes and ends with Enter.
   A hidden input holds those keystrokes; the buffer is treated as one barcode
   when Enter arrives, or when the keystrokes stop for a moment.            */

const HW_MIN_LEN = 6;
const HW_IDLE_MS = 120;
let hwIdle = null;

function hwActive() { return state.shop.scanner === true; }
function hwEl() { return document.getElementById('hwInput'); }

function hwClear() {
  clearTimeout(hwIdle);
  hwIdle = null;
  const el = hwEl();
  if (el && el.value) el.value = '';
}

function hwFlush() {
  const el = hwEl();
  const code = String(el ? el.value : '').trim();
  hwClear();
  if (code.length < HW_MIN_LEN) return;
  if (document.getElementById('sheetHost').classList.contains('on')) return;
  hwHandle(code);
}

function hwTouch() {
  clearTimeout(hwIdle);
  hwIdle = setTimeout(hwFlush, HW_IDLE_MS);
}

function hwHandle(raw) {
  const code = digitsOnly(raw);
  if (code.length < HW_MIN_LEN) return;
  const product = findByBarcode(code);
  if (!product) {
    beepUnknown();
    toast('باركود جديد: ' + code);
    openAddProductSheet({ barcode: code }, { addToCart: true });
    return;
  }
  const res = addToCart(product, 1);
  if (!res.ok) { refuseAdd(product, res); return; }
  beepSuccess();
  setScanLast('✓ ' + product.name + ' — ' + money(product.price));
  if (isKg(product)) {
    const idx = state.cart.findIndex((l) => l.productId === product.id);
    openWeightSheet(product, { index: idx });
  }
}

function hwFocus() {
  if (!hwActive()) return;
  if (state.tab !== 'cashier') return;
  if (document.getElementById('sheetHost').classList.contains('on')) return;
  const el = hwEl();
  if (!el) return;
  const a = document.activeElement;
  if (a === el) return;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
  try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
}

function wireHardwareScanner() {
  const el = hwEl();
  if (!el) return;
  el.addEventListener('input', () => { if (hwActive()) hwTouch(); });
  el.addEventListener('keydown', (e) => {
    if (!hwActive()) return;
    if (e.key === 'Enter') { e.preventDefault(); hwFlush(); }
  });
  document.addEventListener('keydown', (e) => {
    if (!hwActive()) return;
    const t = e.target;
    if (t === el) return;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.getElementById('sheetHost').classList.contains('on')) return;
    if (e.key === 'Enter') { e.preventDefault(); hwFlush(); return; }
    if (e.key && e.key.length === 1) { el.value += e.key; hwTouch(); }
  });
  document.addEventListener('touchend', () => setTimeout(hwFocus, 120), true);
  document.addEventListener('focusout', () => setTimeout(hwFocus, 150));
}

/* ---------------- monthly report ---------------- */

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
let rpMonth = null;

function rpRange(d) {
  const from = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  return { from: from, to: to };
}

function openReport() {
  const now = new Date();
  rpMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  document.getElementById('reportView').classList.remove('hidden');
  renderReport();
}

function closeReport() {
  document.getElementById('reportView').classList.add('hidden');
}

function renderReport() {
  if (!rpMonth) return;
  const { from, to } = rpRange(rpMonth);
  const sales = state.sales.filter((s) => s.at >= from && s.at < to);
  const gross = sales.reduce((a, s) => a + Number(s.total || 0), 0);
  const net = sales.reduce((a, s) => a + saleNet(s), 0);
  const returns = sales.reduce((a, s) =>
    a + (s.returns || []).filter((r) => r.at >= from && r.at < to).reduce((b, r) => b + Number(r.total || 0), 0), 0);
  const cash = sales.reduce((a, s) => a + (Number(s.cash || 0) - Number(s.change || 0)), 0);
  const profit = profitOfDay(sales);

  document.getElementById('rpShop').textContent = state.shop.name;
  document.getElementById('rpSub').textContent = 'تقرير شهر ' + AR_MONTHS[rpMonth.getMonth()] + ' ' + rpMonth.getFullYear();
  document.getElementById('rpMonthLabel').textContent = AR_MONTHS[rpMonth.getMonth()] + ' ' + rpMonth.getFullYear();

  const stats = [
    { label: 'إجمالي المبيعات', value: money(net) + ' ' + CURRENCY },
    { label: 'عدد الفواتير', value: String(sales.length) },
    { label: 'المكسب', value: money(profit.profit) + ' ' + CURRENCY },
    { label: 'المرتجع', value: money(returns) + ' ' + CURRENCY },
    { label: 'كاش اتدفع', value: money(cash) + ' ' + CURRENCY },
    { label: 'مبيعات قبل المرتجع', value: money(gross) + ' ' + CURRENCY }
  ];
  document.getElementById('rpStats').innerHTML = stats.map((x) =>
    `<div class="rp-stat"><b class="num">${x.value}</b><span>${x.label}</span></div>`).join('');

  const map = new Map();
  for (const sale of sales) {
    for (const it of sale.items || []) {
      const q = Number(it.qty || 0) - returnedQtyFor(sale, it.productId);
      if (q <= 0) continue;
      const cur = map.get(it.productId) || { qty: 0, money: 0, name: it.name };
      cur.qty += q;
      cur.money += q * Number(it.price || 0);
      map.set(it.productId, cur);
    }
  }
  const top = [...map.entries()]
    .map(([id, v]) => ({ id: id, qty: v.qty, money: v.money, name: (state.products.find((x) => x.id === id) || {}).name || v.name }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 10);

  const host = document.getElementById('rpTop');
  if (!top.length) {
    host.innerHTML = '<div class="rp-empty">مفيش مبيعات في الشهر ده.</div>';
  } else {
    host.innerHTML = '<table class="rp-table"><thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>القيمة</th></tr></thead><tbody>' +
      top.map((r, i) => {
        const prod = state.products.find((x) => x.id === r.id);
        return `<tr><td class="num">${i + 1}</td><td>${esc(r.name)}</td><td class="num">${qtyWithUnit(prod, r.qty)}</td><td class="num">${money(r.money)} ${CURRENCY}</td></tr>`;
      }).join('') + '</tbody></table>';
  }

  const partial = document.getElementById('rpPartial');
  if (partial) {
    if (profit.missingQty > 0) {
      partial.classList.remove('hidden');
      partial.textContent = 'المكسب جزئي: ' + qtyText(profit.missingQty) + ' قطعة اتباعت من غير سعر شراء، فمش محسوبة في رقم المكسب.';
    } else {
      partial.classList.add('hidden');
      partial.textContent = '';
    }
  }
}

/* ---------------- export / import ---------------- */

function exportData() {
  const payload = {
    app: 'market-pos',
    version: 1,
    exportedAt: new Date().toISOString(),
    shop: state.shop,
    products: state.products.map((p) => ({
      id: p.id, name: p.name, barcode: p.barcode, price: p.price, cost: p.cost, qty: p.qty,
      createdAt: p.createdAt, updatedAt: p.updatedAt
    })),
    sales: state.sales
  };
  const json = JSON.stringify(payload, null, 2);
  const d = new Date();
  const stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const filename = 'market-pos-backup-' + stamp + '.json';
  /* جسر أندرويد (Tauri): الـWebView مابينزّلش blob — بنحفظ في «التنزيلات» */
  if (window.AndroidMarket && typeof AndroidMarket.saveDownload === 'function') {
    let saved = '';
    try { saved = String(AndroidMarket.saveDownload(filename, json, 'application/json') || ''); } catch (e) { saved = ''; }
    toast(saved ? 'النسخة اتحفظت في التنزيلات: ' + filename : 'مقدرتش أحفظ النسخة الاحتياطية');
    return;
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('اتصدّر ملف النسخة الاحتياطية');
}

async function importData(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    toast('الملف مش مقروء');
    return;
  }
  if (!data || !Array.isArray(data.products)) { toast('الملف مش نسخة احتياطية صح'); return; }
  const ok = await new Promise((resolve) => {
    openSheet(`
      <h3>استيراد البيانات؟</h3>
      <div class="sub">هيتم استبدال الأصناف والمبيعات الحالية باللي في الملف (${data.products.length} صنف${Array.isArray(data.sales) ? ' و' + data.sales.length + ' فاتورة' : ''}).</div>
      <div class="sheet-actions">
        <button class="btn block" id="imYes" type="button">استورد</button>
        <button class="btn ghost block" id="imNo" type="button">إلغاء</button>
      </div>
    `);
    document.getElementById('imYes').onclick = () => { closeSheet(); resolve(true); };
    document.getElementById('imNo').onclick = () => { closeSheet(); resolve(false); };
  });
  if (!ok) return;

  await clearStore('products');
  await clearStore('sales');
  const now = Date.now();
  for (const p of data.products) {
    await putRec('products', {
      id: p.id || uid(),
      name: String(p.name || 'صنف'),
      barcode: digitsOnly(p.barcode),
      price: Number(p.price) || 0,
      qty: Number(p.qty) || 0,
      createdAt: p.createdAt || now,
      updatedAt: p.updatedAt || now
    });
  }
  for (const s of (data.sales || [])) {
    if (s && s.items) await putRec('sales', s);
  }
  if (data.shop && data.shop.name) {
    await putRec('settings', { key: 'shop', value: { name: data.shop.name, threshold: Number(data.shop.threshold) || 5 } });
  }
  state.cart = [];
  await loadAll();
  renderAll();
  toast('اتستورد');
}

/* ---------------- wiring ---------------- */

function switchTab(tab) {
  if (tab !== 'cashier' && typeof stopScan === 'function') stopScan();
  state.tab = tab;
  document.getElementById('view-cashier').classList.toggle('hidden', tab !== 'cashier');
  document.getElementById('view-stock').classList.toggle('hidden', tab !== 'stock');
  document.getElementById('view-settings').classList.toggle('hidden', tab !== 'settings');
  document.getElementById('tabCashier').classList.toggle('on', tab === 'cashier');
  document.getElementById('tabStock').classList.toggle('on', tab === 'stock');
  document.getElementById('payBar').style.display = tab === 'cashier' ? 'flex' : 'none';
  renderHeader();
  window.scrollTo(0, 0);
  setTimeout(hwFocus, 60);
}

function wire() {
  document.getElementById('tabCashier').onclick = () => switchTab('cashier');
  document.getElementById('tabStock').onclick = () => requestStockAccess();
  document.getElementById('btnSettings').onclick = () => switchTab('settings');
  document.getElementById('btnReturn').onclick = openReturnsEntry;
  document.getElementById('btnScanType').onclick = typeInstead;
  document.getElementById('btnSound').onclick = async () => {
    state.shop.sound = !state.shop.sound;
    await putRec('settings', { key: 'shop', value: state.shop });
    syncSoundButton();
    toast(state.shop.sound ? 'الصوت شغال' : 'الصوت مقفول');
    if (state.shop.sound) beepSuccess();
  };

  const cs = document.getElementById('cashierSearch');
  cs.addEventListener('input', () => { state.cashierQuery = cs.value; renderCashierResults(); });
  cs.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = cs.value.trim();
    if (!q) return;
    const exact = findByBarcode(q);
    if (exact) {
      const r = addToCart(exact, 1);
      if (!r.ok) { refuseAdd(exact, r); return; }
      cs.value = ''; state.cashierQuery = ''; renderCashierResults(); return;
    }
    const found = searchProducts(q);
    if (found.length === 1) {
      const r = addToCart(found[0], 1);
      if (!r.ok) { refuseAdd(found[0], r); return; }
      cs.value = ''; state.cashierQuery = ''; renderCashierResults(); return;
    }
    if (digitsOnly(q).length >= 4) { openAddProductSheet({ barcode: digitsOnly(q) }, { addToCart: true }); return; }
    if (!found.length) toast('مفيش صنف بالاسم ده');
  });

  document.getElementById('cashierResults').addEventListener('click', (e) => {
    const addBtn = e.target.closest('[data-add]');
    if (addBtn) {
      const p = state.products.find((x) => x.id === addBtn.dataset.add);
      if (p) {
        if (isKg(p)) { openWeightSheet(p); return; }
        const r = addToCart(p, 1);
        if (!r.ok) refuseAdd(p, r);
      }
      return;
    }
    const newBtn = e.target.closest('[data-newbarcode]');
    if (newBtn) openAddProductSheet({ barcode: newBtn.dataset.newbarcode }, { addToCart: true });
  });

  document.getElementById('cartList').addEventListener('click', (e) => {
    const plus = e.target.closest('[data-plus]');
    if (plus) { changeQty(Number(plus.dataset.plus), 1); return; }
    const minus = e.target.closest('[data-minus]');
    if (minus) { changeQty(Number(minus.dataset.minus), -1); return; }
  });

  document.getElementById('btnClearCart').onclick = () => {
    if (!state.cart.length) return;
    confirmSheet('تفريغ السلة؟', 'هترجع تبدأ من الأول.', () => { state.cart = []; renderCart(); closeSheet(); });
  };

  document.getElementById('btnPay').onclick = openPaySheet;
  document.getElementById('btnScan').onclick = () => startScan('cart');
  document.getElementById('btnCameraClose').onclick = stopScan;

  const ss = document.getElementById('stockSearch');
  ss.addEventListener('input', () => { state.stockQuery = ss.value; renderStock(); });

  document.getElementById('chipAll').onclick = () => { state.lowOnly = false; renderAll(); };
  document.getElementById('chipLow').onclick = () => { state.lowOnly = true; renderAll(); };

  document.getElementById('stockList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-edit]');
    if (btn) openProductSheet(btn.dataset.edit);
  });

  document.getElementById('todaySales').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sale]');
    if (!btn) return;
    const sale = state.sales.find((s) => s.id === btn.dataset.sale);
    if (sale) showReceipt(sale, false);
  });

  document.getElementById('btnNewProduct').onclick = () => openAddProductSheet({}, { fresh: true });

  const reportBtn = document.getElementById('btnReport');
  if (reportBtn) reportBtn.onclick = openReport;
  const rpBack = document.getElementById('rpBack');
  if (rpBack) rpBack.onclick = closeReport;
  const rpPrint = document.getElementById('rpPrint');
  if (rpPrint) rpPrint.onclick = () => {
    /* جسر أندرويد (Tauri): الـWebView مافيهوش window.print — طابعة النظام (حفظ PDF أو طباعة A4) */
    if (window.AndroidMarket && typeof AndroidMarket.printPage === 'function') {
      try { AndroidMarket.printPage(); return; } catch (e) { /* fall back */ }
    }
    window.print();
  };
  const rpPrev = document.getElementById('rpPrev');
  if (rpPrev) rpPrev.onclick = () => { rpMonth = new Date(rpMonth.getFullYear(), rpMonth.getMonth() - 1, 1); renderReport(); };
  const rpNext = document.getElementById('rpNext');
  if (rpNext) rpNext.onclick = () => { rpMonth = new Date(rpMonth.getFullYear(), rpMonth.getMonth() + 1, 1); renderReport(); };

  const stockPinBtn = document.getElementById('btnStockPin');
  if (stockPinBtn) {
    stockPinBtn.onclick = () => {
      if (!state.shop.stockPinHash) { openStockPinSetup(); return; }
      askStockPin('اكتب الكود الحالي الأول عشان تغيّره.', () => openStockPinSetup());
    };
  }
  const stockPinOff = document.getElementById('btnStockPinOff');
  if (stockPinOff) {
    stockPinOff.onclick = () => {
      askStockPin('اكتب الكود الحالي عشان تشيل القفل.', async () => {
        state.shop.stockPinHash = '';
        await putRec('settings', { key: 'shop', value: state.shop });
        syncGuardUI();
        toast('قفل المخزن اتشال');
      });
    };
  }

  const guardBox = document.getElementById('setGuard');
  if (guardBox) {
    guardBox.onchange = async () => {
      if (guardBox.checked) {
        if (!guardBatteryApi()) { guardBox.checked = false; toast('المتصفح ده مابيدعمش قراية حالة الشاحن'); return; }
        if (!state.shop.guardPinHash) { syncGuardUI(); openGuardPinSheet(true); return; }
        await guardArm();
      } else {
        await guardDisarm();
      }
    };
  }
  const guardPinBtn = document.getElementById('btnGuardPin');
  if (guardPinBtn) guardPinBtn.onclick = () => openGuardPinSheet(false);

  const gaPinEl = document.getElementById('gaPin');
  if (gaPinEl) {
    gaPinEl.addEventListener('input', async () => {
      const v = digitsOnly(gaPinEl.value).slice(0, 4);
      gaPinEl.value = v;
      if (v.length !== 4) return;
      const okPin = state.shop.guardPinHash && (await guardHash(v)) === state.shop.guardPinHash;
      if (okPin) { await guardSilence('pin'); }
      else { gaPinEl.value = ''; document.getElementById('gaMsg').textContent = 'الكود غلط'; }
    });
  }

  const scannerBox = document.getElementById('setScanner');
  if (scannerBox) {
    scannerBox.onchange = async () => {
      state.shop.scanner = scannerBox.checked;
      await putRec('settings', { key: 'shop', value: state.shop });
      hwClear();
      if (state.shop.scanner) {
        hwFocus();
        toast('الماسح الخارجي شغال — الزناد هيضيف للسلة');
      } else {
        toast('الماسح الخارجي مقفول');
      }
    };
  }

  document.getElementById('btnSaveSettings').onclick = async () => {
    const name = document.getElementById('setShop').value.trim() || 'محلي';
    const th = Number(document.getElementById('setThreshold').value);
    state.shop = {
      name,
      threshold: Number.isFinite(th) && th >= 0 ? th : 5,
      sound: state.shop.sound !== false,
      scanner: state.shop.scanner === true,
      guardArmed: state.shop.guardArmed === true,
      guardPinHash: state.shop.guardPinHash || '',
      stockPinHash: state.shop.stockPinHash || '',
      invoiceSeq: Number(state.shop.invoiceSeq) || 0
    };
    await putRec('settings', { key: 'shop', value: state.shop });
    renderAll();
    toast('اتحفظ');
  };

  document.getElementById('btnExport').onclick = exportData;
  document.getElementById('btnImport').onclick = () => document.getElementById('importFile').click();
  document.getElementById('importFile').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) await importData(f);
  });

  document.getElementById('btnReset').onclick = () => {
    confirmSheet('رجّع بيانات العرض؟', 'كل الأصناف والمبيعات الحالية هتتمسح وترجع الـ15 صنف الافتراضيين.', async () => {
      closeSheet();
      await clearStore('products');
      await clearStore('sales');
      await seedIfEmpty();
      state.cart = [];
      await loadAll();
      renderAll();
      toast('رجعت بيانات العرض');
    });
  };

  window.addEventListener('beforeunload', stopScan);
}

function syncHeaderHeight() {
  const h = document.getElementById('topbar');
  if (h) document.documentElement.style.setProperty('--header-h', Math.round(h.getBoundingClientRect().height) + 'px');
  const tab = document.getElementById('tabbar');
  if (tab) document.documentElement.style.setProperty('--tab-h', Math.round(tab.getBoundingClientRect().height) + 'px');
  const pay = document.getElementById('payBar');
  if (pay && pay.getBoundingClientRect().height > 0) {
    document.documentElement.style.setProperty('--pay-h', Math.round(pay.getBoundingClientRect().height) + 'px');
  }
}

/* ============================================================================
   الفلاش · طابعة الإيصالات (بلوتوث) · التحديث
   كلها بتشتغل في نسخة الأندرويد عن طريق الجسر window.AndroidMarket،
   ونسخة المتصفح بتتعامل معاها بهدوء (مفيش أزرار وهمية).
   ============================================================================ */

/* ---------------- الفلاش (torch) ---------------- */

function torchTrack() {
  try {
    return scanState.stream && scanState.stream.getVideoTracks ? (scanState.stream.getVideoTracks()[0] || null) : null;
  } catch (e) {
    return null;
  }
}

function torchSupported() {
  const track = torchTrack();
  if (track && typeof track.getCapabilities === 'function') {
    try {
      const caps = track.getCapabilities();
      if (caps && caps.torch) return true;
    } catch (e) {}
  }
  return !!(window.AndroidMarket && typeof AndroidMarket.torch === 'function');
}

function syncTorchButton() {
  const b = document.getElementById('btnTorch');
  if (!b) return;
  const on = scanState.torch === true;
  b.classList.toggle('off', !on);
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
}

async function setTorch(on) {
  const track = torchTrack();
  let applied = false;
  if (track && typeof track.applyConstraints === 'function') {
    try {
      await track.applyConstraints({ advanced: [{ torch: !!on }] });
      applied = true;
    } catch (e) {
      applied = false;
    }
  }
  if (!applied && window.AndroidMarket && typeof AndroidMarket.torch === 'function') {
    try {
      AndroidMarket.torch(!!on);
      applied = true;
    } catch (e) {
      applied = false;
    }
  }
  scanState.torch = !!on && applied;
  syncTorchButton();
  return scanState.torch;
}

async function toggleTorch() {
  const want = scanState.torch !== true;
  const ok = await setTorch(want);
  if (want && !ok) toast('الفلاش مش متاح على الجهاز ده');
}

/* ---------------- طابعة الإيصالات (بلوتوث · ESC/POS) ---------------- */

const PRINT_FONT = '"Thmanyah Sans","Segoe UI",Tahoma,Arial,sans-serif';

function printerCfg() {
  if (!state.shop.printer || typeof state.shop.printer !== 'object') state.shop.printer = {};
  return state.shop.printer;
}

function printerWidth() {
  return Number(printerCfg().width) === 576 ? 576 : 384;
}

function printerConnected() {
  return !!(printerCfg().addr && printerCfg().name);
}

function printerReady() {
  return !!(window.AndroidMarket && printerConnected());
}

function printerSave() {
  putRec('settings', { key: 'shop', value: state.shop });
}

function syncPrinterUI() {
  const cfg = printerCfg();
  const now = document.getElementById('printerNow');
  if (now) now.textContent = cfg.name || 'مش متوصلة';
  const sel = document.getElementById('setPrinterWidth');
  if (sel) sel.value = String(printerWidth());
  const note = document.getElementById('printerNote');
  if (note) {
    if (!window.AndroidMarket) note.textContent = 'الطباعة على طابعة البلوتوث متاحة في نسخة الأندرويد بس.';
    else if (cfg.name) note.textContent = 'لو الطابعة فصلت، افتحها ودوس «اختار طابعة» ووصلها تاني.';
    else note.textContent = 'اقترن بالطابعة من إعدادات البلوتوث في الموبايل الأول، وبعدها دوس «اختار طابعة».';
  }
  const auto = document.getElementById('setPrinterAuto');
  if (auto) auto.checked = cfg.auto === true;
}

/** ردود الطابعة من الجسر الأصلي */
window.__kriPrinter = function (payload) {
  let msg = payload;
  if (typeof payload === 'string') {
    try { msg = JSON.parse(payload); } catch (e) { return; }
  }
  if (!msg || !msg.op) return;
  if (msg.op === 'list') {
    if (!msg.ok) { toast(msg.error || 'مش قادر أجيب الطابعات'); return; }
    printerPickSheet(msg.devices || []);
    return;
  }
  if (msg.op === 'connect') {
    if (msg.ok) {
      const cfg = printerCfg();
      cfg.name = msg.name || cfg.name || 'طابعة';
      printerSave();
      syncPrinterUI();
      closeSheet();
      toast('اتوصلنا بـ' + cfg.name);
    } else {
      toast(msg.error || 'التوصيل فشل — افتح الطابعة وجرّب تاني');
    }
    return;
  }
  if (msg.op === 'print') {
    toast(msg.ok ? 'اتطبعت' : (msg.error || 'الطباعة فشلت'));
    return;
  }
  if (msg.op === 'disconnect') {
    toast('اتفصلنا من الطابعة');
    return;
  }
  if (msg.op === 'permission') toast(msg.error || 'محتاج إذن البلوتوث عشان أوصل بالطابعة');
};

function printerChoose() {
  if (!window.AndroidMarket || typeof AndroidMarket.printerList !== 'function') {
    toast('الطباعة متاحة في نسخة الأندرويد بس');
    return;
  }
  toast('بندوّر على الطابعات…');
  try { AndroidMarket.printerList(); } catch (e) { toast('مش قادر أفتح البلوتوث'); }
}

function printerPickSheet(devices) {
  const cur = printerCfg().addr || '';
  const rows = devices.length
    ? devices.map((d) => {
        const parts = String(d).split('|');
        const nm = parts[0] || 'طابعة';
        const ad = parts[1] || '';
        const on = ad && ad === cur;
        return `<button class="dev-item${on ? ' on' : ''}" data-addr="${esc(ad)}" data-name="${esc(nm)}" type="button">
          <span><span class="nm">${esc(nm)}</span><br><span class="ad">${esc(ad)}</span></span>
          <span class="chip add">${on ? 'متوصلة' : 'وصل'}</span>
        </button>`;
      }).join('')
    : '<p class="muted" style="margin:6px 2px">مفيش طابعات مقترنة بالموبايل. اقترن بالطابعة من إعدادات البلوتوث الأول، وبعدها ارجع هنا.</p>';
  openSheet(`
    <h3>اختار طابعة</h3>
    <div class="sub">الطابعات المقترنة بالموبايل (إيصالات 58 مم أو 80 مم).</div>
    <div class="dev-list">${rows}</div>
    <div class="sheet-actions">
      <button class="btn ghost block" id="pkBt" type="button">إعدادات البلوتوث</button>
      <button class="btn ghost block" id="pkAgain" type="button">حدّث القايمة</button>
    </div>
  `);
  document.getElementById('pkBt').onclick = () => {
    try { AndroidMarket.openBluetoothSettings(); } catch (e) {}
  };
  document.getElementById('pkAgain').onclick = () => printerChoose();
  Array.from(document.querySelectorAll('.dev-item')).forEach((el) => {
    el.onclick = () => {
      const cfg = printerCfg();
      cfg.addr = el.dataset.addr || '';
      cfg.name = el.dataset.name || 'طابعة';
      printerSave();
      syncPrinterUI();
      closeSheet();
      toast('بيتوصل بـ' + cfg.name + '…');
      try { AndroidMarket.printerConnect(cfg.addr); } catch (e) { toast('التوصيل فشل'); }
    };
  });
}

function printerForget() {
  const cfg = printerCfg();
  cfg.addr = '';
  cfg.name = '';
  printerSave();
  syncPrinterUI();
  try { AndroidMarket.printerDisconnect(); } catch (e) {}
}

/* ---------- رسم الفاتورة كصورة (أحسن طريقة للعربي على إيصالات ESC/POS) ---------- */

function drawCode39(g, value, y, height, width) {
  const clean = String(value || '').toUpperCase().replace(/[^0-9A-Z\-. $\/+%]/g, '');
  if (!clean) return;
  const chars = '*' + clean + '*';
  const module = 2;
  let total = 0;
  for (const ch of chars) {
    const pat = CODE39[ch];
    if (!pat) continue;
    for (let i = 0; i < 9; i++) total += pat[i] === '1' ? module * 3 : module;
  }
  let x = Math.max(4, Math.round((width - total) / 2));
  const barsH = height - 18;
  for (const ch of chars) {
    const pat = CODE39[ch];
    if (!pat) continue;
    for (let i = 0; i < 9; i++) {
      const w = pat[i] === '1' ? module * 3 : module;
      if (i % 2 === 0) g.fillRect(x, y, w, barsH);
      x += w;
    }
  }
  g.textAlign = 'center';
  g.font = '700 13px ' + PRINT_FONT;
  g.fillText(clean, Math.round(width / 2), y + barsH + 2);
}

/** صورة الفاتورة (dataURL) بعرض الورق المختار */
function receiptImage(sale) {
  const W = printerWidth();
  const pad = Math.round(W * 0.055);
  const inner = W - pad * 2;
  const ops = [];
  const measure = document.createElement('canvas').getContext('2d');
  let y = pad;

  function line(str, size, opts) {
    opts = opts || {};
    measure.font = (opts.bold ? 'bold ' : '') + size + 'px ' + PRINT_FONT;
    const words = String(str == null ? '' : str).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (measure.measureText(t).width > inner && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    lines.push(cur || '');
    for (const l of lines) {
      ops.push({ k: 't', s: l, size, bold: !!opts.bold, align: opts.align || 'right', y });
      y += Math.round(size * 1.55);
    }
    y += opts.gap || 0;
  }
  function rule() { y += 4; ops.push({ k: 'l', y }); y += 12; }
  function kv(label, value, bold) { ops.push({ k: 'k', s: label, v: value, size: 17, bold: !!bold, y }); y += 27; }

  line(state.shop.name || 'المحل', 26, { bold: true, align: 'center', gap: 2 });
  line('فاتورة ' + (sale.invoiceNo || ''), 18, { bold: true, align: 'center', gap: 2 });
  line(dateText(sale.at) + '  ' + timeText(sale.at), 15, { align: 'center', gap: 6 });
  rule();
  (sale.items || []).forEach((it) => {
    line(it.name, 17, { gap: 2 });
    line(qtyText(it.qty) + ' × ' + money(it.price) + ' = ' + money(it.qty * it.price), 16, { align: 'left', gap: 4 });
  });
  rule();
  const ret = saleReturnedTotal(sale);
  kv('الإجمالي', money(sale.total) + ' ' + CURRENCY, true);
  if (ret > 0) {
    kv('مرتجع', money(ret) + ' ' + CURRENCY);
    kv('الصافي', money(saleNet(sale)) + ' ' + CURRENCY, true);
  }
  kv('المدفوع', money(sale.cash) + ' ' + CURRENCY);
  kv('الباقي', money(sale.change) + ' ' + CURRENCY);
  if (sale.invoiceNo) {
    y += 8;
    ops.push({ k: 'bc', v: String(sale.invoiceNo), y });
    y += 72;
  }
  line('شكراً لزيارتكم', 16, { align: 'center', gap: 2 });

  const H = Math.max(140, y + pad);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#000';
  g.textBaseline = 'top';
  for (const op of ops) {
    if (op.k === 't') {
      g.font = (op.bold ? 'bold ' : '') + op.size + 'px ' + PRINT_FONT;
      g.textAlign = op.align;
      const x = op.align === 'center' ? Math.round(W / 2) : op.align === 'left' ? pad : W - pad;
      g.fillText(op.s, x, op.y);
    } else if (op.k === 'l') {
      g.fillRect(pad, op.y, inner, 2);
    } else if (op.k === 'k') {
      g.font = (op.bold ? 'bold ' : '') + op.size + 'px ' + PRINT_FONT;
      g.textAlign = 'right';
      g.fillText(op.s, W - pad, op.y);
      g.textAlign = 'left';
      g.fillText(op.v, pad, op.y);
    } else if (op.k === 'bc') {
      drawCode39(g, op.v, op.y, 70, W);
    }
  }
  return c.toDataURL('image/png');
}

function sendToPrinter(png) {
  try {
    AndroidMarket.printerPrint(png, String(printerWidth()));
    toast('بنطبع…');
    return true;
  } catch (e) {
    toast('الطباعة فشلت');
    return false;
  }
}

function printSale(sale) {
  if (!window.AndroidMarket) {
    toast('الطباعة على الطابعة في نسخة الأندرويد بس');
    return;
  }
  if (!printerConnected()) {
    toast('اختار طابعة الأول من الإعدادات');
    return;
  }
  let png = '';
  try { png = receiptImage(sale); } catch (e) { png = ''; }
  if (!png) { toast('مقدرتش أجهّز الفاتورة'); return; }
  sendToPrinter(png);
}

function printTest() {
  if (!window.AndroidMarket) {
    toast('الطباعة على الطابعة في نسخة الأندرويد بس');
    return;
  }
  if (!printerConnected()) {
    toast('اختار طابعة الأول');
    return;
  }
  const demo = {
    invoiceNo: '1000',
    at: Date.now(),
    items: [{ name: 'صنف تجربة', qty: 2, price: 7.5 }],
    total: 15,
    cash: 20,
    change: 5,
    returns: []
  };
  printSale(demo);
}

/* ---------------- التحديث ---------------- */

const UPDATE_MANIFEST = 'https://el-sheikhai.github.io/market-pos-releases/latest.json';
const UPDATE_API = 'https://api.github.com/repos/El-SheikhAI/market-pos-releases/releases/latest';
const DOWNLOAD_PAGE = 'https://el-sheikhai.github.io/market-pos-releases/';
const SITE_URL = 'https://kashrio.com';
const UPDATE_CHECK_KEY = 'kri.update.lastCheck';

let pendingUpdate = null;

function currentVersion() {
  if (window.AndroidMarket && typeof AndroidMarket.appVersion === 'function') {
    try { return String(AndroidMarket.appVersion() || ''); } catch (e) {}
  }
  return '';
}

function cmpVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function normalizeManifest(data) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.version === 'string' && data.version) {
    return {
      version: data.version,
      url: data.url || data.apk_url || '',
      sha256: data.sha256 || '',
      notes: data.notes || '',
      page: data.page || DOWNLOAD_PAGE
    };
  }
  if (typeof data.tag_name === 'string' && data.tag_name) {
    const asset = (data.assets || []).filter((a) => /\.apk$/i.test(a.name || ''))[0];
    return {
      version: data.tag_name.replace(/^v/i, ''),
      url: asset ? asset.browser_download_url : '',
      sha256: '',
      notes: data.body || '',
      page: data.html_url || DOWNLOAD_PAGE
    };
  }
  return null;
}

async function fetchManifest() {
  const urls = [UPDATE_MANIFEST + '?t=' + Date.now(), UPDATE_API];
  for (const u of urls) {
    try {
      const res = await fetch(u, { cache: 'no-store' });
      if (!res.ok) continue;
      const info = normalizeManifest(await res.json());
      if (info) return info;
    } catch (e) {}
  }
  return null;
}

async function checkUpdates(manual) {
  if (manual) toast('بندوّر على تحديث…');
  const info = await fetchManifest();
  if (!info) {
    if (manual) toast('مش قادر أوصل لسيرفر التحديثات دلوقتي');
    return;
  }
  try { localStorage.setItem(UPDATE_CHECK_KEY, String(Date.now())); } catch (e) {}
  const cur = currentVersion();
  /* لو مش عارفين النسخة الحالية (نسخة الويب) مفيش مقارنة — بنعرض لو المستخدم طلب بنفسه */
  const newer = cur ? cmpVersion(info.version, cur) > 0 : false;
  if (!newer) {
    if (manual) toast(cur ? 'إنت على آخر نسخة (' + cur + ')' : 'شوف صفحة التحميل');
    if (!cur && manual) openLink(info.page);
    return;
  }
  updateSheet(info);
}

function openLink(url) {
  if (!url) return;
  if (window.AndroidMarket && typeof AndroidMarket.openUrl === 'function') {
    try { AndroidMarket.openUrl(url); return; } catch (e) {}
  }
  try { window.open(url, '_blank'); } catch (e) {}
}

function updateSheet(info) {
  pendingUpdate = info;
  const cur = currentVersion();
  openSheet(`
    <div class="center">
      <span class="upd-badge">نسخة جديدة</span>
      <h3 style="margin-top:10px">كاشير ماركت ${esc(info.version)}</h3>
      <div class="sub">إنت على ${esc(cur || '—')} · الجديدة ${esc(info.version)}</div>
    </div>
    ${info.notes ? '<div class="upd-notes">' + esc(String(info.notes).slice(0, 600)) + '</div>' : ''}
    <div class="sheet-actions">
      <button class="btn block" id="updGo" type="button">نزّل التحديث وثبّته</button>
      <button class="btn ghost block" id="updPage" type="button">افتح صفحة التحميل</button>
      <button class="btn ghost block" id="updLater" type="button">بعدين</button>
    </div>
    <div class="note" id="updNote"></div>
  `);
  document.getElementById('updLater').onclick = closeSheet;
  document.getElementById('updPage').onclick = () => openLink(info.page || DOWNLOAD_PAGE);
  document.getElementById('updGo').onclick = () => {
    if (!window.AndroidMarket || typeof AndroidMarket.downloadUpdate !== 'function' || !info.url) {
      openLink(info.page || DOWNLOAD_PAGE);
      return;
    }
    const note = document.getElementById('updNote');
    if (note) note.textContent = 'بنزّل النسخة الجديدة…';
    document.getElementById('updGo').disabled = true;
    try {
      AndroidMarket.downloadUpdate(info.url, info.sha256 || '', 'kashrio-market-' + info.version + '.apk');
    } catch (e) {
      if (note) note.textContent = 'التنزيل فشل — جرّب من صفحة التحميل.';
    }
  };
}

/** ردود التحديث من الجسر الأصلي */
window.__kriUpdate = function (state) {
  const note = document.getElementById('updNote');
  const go = document.getElementById('updGo');
  const s = String(state || '');
  if (s === 'ok') {
    if (note) note.textContent = 'التحديث اتنزّل وبصمته سليمة. دوس «ثبّت دلوقتي» — النظام هيطلب تأكيد التثبيت مرة واحدة.';
    if (go) {
      go.disabled = false;
      go.textContent = 'ثبّت دلوقتي';
      go.onclick = () => {
        try { AndroidMarket.installUpdate(); } catch (e) { /* ignore */ }
      };
    }
    return;
  }
  if (s === 'settings') {
    if (note) note.textContent = 'اسمح للتطبيق إنه يثبّت التحديثات، وبعدين دوس «نزّل التحديث» تاني.';
    if (go) go.disabled = false;
    return;
  }
  if (s.indexOf('error:') === 0) {
    if (note) note.textContent = s.slice(6) || 'التنزيل فشل';
    if (go) go.disabled = false;
    return;
  }
  if (s === 'installing' || s === 'done') {
    if (note) note.textContent = 'التثبيت بدأ…';
  }
};

function syncAppUI() {
  const v = document.getElementById('appVersion');
  const ch = document.getElementById('appChannel');
  const android = !!window.AndroidMarket;
  if (v) v.textContent = android ? (currentVersion() || '—') : 'نسخة الويب';
  if (ch) ch.textContent = android ? 'أندرويد' : 'متصفح';
  const check = document.getElementById('btnCheckUpdate');
  if (check) check.textContent = android ? 'تحقق من التحديثات' : 'افتح صفحة التحميل';
  syncPrinterUI();
  syncTorchButton();
}

/* ---------------- ربط أزرار الإعدادات ---------------- */

function wireExtras() {
  const torchBtn = document.getElementById('btnTorch');
  if (torchBtn) torchBtn.classList.add('hidden');
  if (torchBtn) torchBtn.onclick = () => toggleTorch();

  const pick = document.getElementById('btnPrinterPick');
  if (pick) pick.onclick = () => printerChoose();
  const forget = document.getElementById('btnPrinterDisconnect');
  if (forget) forget.onclick = () => printerForget();
  const test = document.getElementById('btnPrinterTest');
  if (test) test.onclick = () => printTest();
  const width = document.getElementById('setPrinterWidth');
  if (width) {
    width.onchange = () => {
      printerCfg().width = Number(width.value) === 576 ? 576 : 384;
      printerSave();
      toast('عرض الورق اتظبط');
    };
  }
  const auto = document.getElementById('setPrinterAuto');
  if (auto) {
    auto.onchange = () => {
      printerCfg().auto = auto.checked === true;
      printerSave();
    };
  }
  const checkBtn = document.getElementById('btnCheckUpdate');
  if (checkBtn) {
    checkBtn.onclick = () => {
      if (window.AndroidMarket) checkUpdates(true);
      else openLink(DOWNLOAD_PAGE);
    };
  }
  const site = document.getElementById('btnSite');
  if (site) site.onclick = () => openLink(SITE_URL);
}

/** فحص التحديث الصامت: مرة كل ٢٤ ساعة، في نسخة الأندرويد بس */
function autoUpdateCheck() {
  if (!window.AndroidMarket) return;
  let last = 0;
  try { last = Number(localStorage.getItem(UPDATE_CHECK_KEY) || 0); } catch (e) { last = 0; }
  if (last && Date.now() - last < 24 * 60 * 60 * 1000) return;
  checkUpdates(false);
}

/* ---------------- service worker (offline) ---------------- */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  /* جوه تطبيق أندرويد (Tauri): الملفات مدمجة في التطبيق أصلاً، وسجّل السيرفس
     وركر هيفضل بكاشه القديم ويخبّي تحديثات النسخ الجاية — فمنسجّلوش هناك. */
  if (window.AndroidMarket) return;
  const go = () => {
    navigator.serviceWorker.register('sw.js').catch((e) => {
      console.warn('service worker: ' + (e && e.message));
    });
  };
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { once: true });
}

/* ---------------- boot ---------------- */

async function boot() {
  try {
    await openDB();
    await seedIfEmpty();
    await loadAll();
  } catch (e) {
    document.body.insertAdjacentHTML('afterbegin',
      '<div style="background:var(--danger-soft);color:var(--danger);padding:12px;font-size:15px">مشكلة في تخزين البيانات على المتصفح ده: ' + esc(String(e && e.message || e)) + '</div>');
  }
  wire();
  renderAll();
  syncSoundButton();
  syncHeaderHeight();
  wireHardwareScanner();
  window.addEventListener('resize', syncHeaderHeight);
  window.addEventListener('orientationchange', () => setTimeout(syncHeaderHeight, 300));
  switchTab('cashier');
  if (state.shop.scanner) hwFocus();
  if (state.shop.guardArmed) {
    guardListen().then(() => { if (state.shop.guardArmed) guardWake(); });
  }
  syncGuardUI();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.shop.guardArmed) guardWake();
  });

  /* الفلاش · الطابعة · التحديث */
  wireExtras();
  syncAppUI();
  autoUpdateCheck();

  registerServiceWorker();
}

boot();
