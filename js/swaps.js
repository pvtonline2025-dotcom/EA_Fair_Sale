/**
 * EA Fair Sale - เปลี่ยนสินค้า (ค้างสลับ) • V19
 *
 * ลูกค้าเอาของมาเปลี่ยน เช่น คืน 50% ดำ → เอา 50% เขียว จ่ายเพิ่ม 10 บาท
 *  - สต็อกในแอปสลับทันที (ตรงกับของจริง ตรวจนับไม่เพี้ยน)
 *  - เงินส่วนต่าง = "เงินค้างสลับ" ยังไม่เข้ายอดขาย / รายงานวันนี้ไม่มีรายการนี้ (ฝ่ายขายไม่เห็น)
 *  - ครั้งถัดไปที่ขาย "ของคืน" (ดำ) ได้ → รายงานส่งฝ่ายขายลงเป็น "ของที่ลูกค้าเอาไป" (เขียว) ราคาเขียว
 *    และดึงเงินค้างสลับเข้ายอดวันนั้นเอง → ฝ่ายขายตัดสต็อกถูก โดยไม่มีรายการติดลบ
 *  - การจับคู่คำนวณจากบิลจริง (ขายของคืนชิ้นแรกหลังเวลาเปลี่ยน) ทุกเครื่องได้ผลเหมือนกัน
 */
(function () {
  const st = () => window.getEaAppState?.() || null;
  const sb = () => window.getEaSupabaseClient?.() || null;
  const esc = s => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const toast = (m, ms) => (typeof window.toast === 'function' ? window.toast(m, ms) : console.log(m));
  const money = n => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtQty = n => { const v = Number(n || 0); return Number.isInteger(v) ? String(v) : v.toLocaleString('th-TH', { maximumFractionDigits: 3 }); };
  const r2 = n => Math.round(Number(n || 0) * 100) / 100;
  const r3 = n => Math.round(Number(n || 0) * 1000) / 1000;
  const $ = id => document.getElementById(id);
  const todayISO = () => (window.todayISO ? window.todayISO() : (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date()));
  const isQr = m => /promptpay|qr|transfer|โอน/i.test(String(m || ''));
  const CACHE = 'ea_swaps_cache';

  let list = (() => { try { const v = JSON.parse(localStorage.getItem(CACHE) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } })();
  let cloud = 'unknown';   // on | off (ยังไม่ได้รัน V19) | offline
  let lastErr = '';

  // ---------- โหลด / ซิงค์ ----------
  const missing = e => /ea_swap|PGRST20[25]|42P01|42883|does not exist|schema cache/i.test(`${e?.code || ''} ${e?.message || ''}`);
  let loading = null, live = false;
  function load() {
    if (loading) return loading;
    loading = (async () => {
      const c = sb(); if (!c) { cloud = 'offline'; return; }
      const { data, error } = await c.from('ea_swaps').select('*').order('created_at', { ascending: true }).limit(2000);
      if (error) { cloud = missing(error) ? 'off' : 'offline'; lastErr = error.message || ''; return; }
      cloud = 'on'; lastErr = '';
      const before = JSON.stringify(list);
      list = data || [];
      try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
      if (!live) {
        live = true;
        try { c.channel('ea-swaps-live').on('postgres_changes', { event: '*', schema: 'public', table: 'ea_swaps' }, () => { setTimeout(() => load(), 300); }).subscribe(); } catch (_) {}
      }
      if (JSON.stringify(list) !== before) changed();
    })().catch(e => { cloud = 'offline'; lastErr = String(e?.message || e); }).finally(() => { loading = null; });
    return loading;
  }
  function changed() {
    memo.key = '';
    window.dispatchEvent(new Event('ea:swaps-changed'));
    const s = st(); if (!s || document.querySelector('dialog[open]:not(#swapDialog)')) return;
    try {
      if (s.page === 'home') window.renderHome?.();
      else if (s.page === 'cashbox') window.renderCashbox?.();
      else if (s.page === 'hub') window.renderHub?.();
    } catch (_) {}
    if ($('swapDialog')?.open) renderDialog();
  }

  // ---------- จับคู่: ขายของคืนชิ้นถัดไปหลังเวลาเปลี่ยน ----------
  const saleTs = s => Date.parse(s.created_at || '') || Date.parse(`${s.sale_date || ''}T${s.sale_time || '00:00:00'}`) || 0;
  let memo = { key: '', val: null };
  function matches() {
    const s = st();
    const sales = (s?.sales || []).filter(x => !x.is_cancelled);
    const items = s?.saleItems || [];
    const active = list.filter(w => w.status !== 'cancelled');
    const key = `${active.map(w => w.id).join(',')}|${sales.length}|${items.length}|${sales.length ? sales[sales.length - 1].id : ''}`;
    if (memo.key === key && memo.val) return memo.val;
    const saleById = new Map(sales.map(x => [x.id, x]));
    // รายการขายเรียงตามเวลา (เก่า → ใหม่) แยกตามสินค้า
    const byProd = new Map();
    for (const it of items) {
      const sale = saleById.get(it.sale_id); if (!sale || !it.product_id) continue;
      if (!byProd.has(it.product_id)) byProd.set(it.product_id, []);
      byProd.get(it.product_id).push({ it, sale, ts: saleTs(sale), left: Number(it.qty || 0) });
    }
    byProd.forEach(arr => arr.sort((a, b) => a.ts - b.ts));
    const bySwap = new Map(), byItem = new Map();
    for (const w of active.slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
      let need = Number(w.qty || 0);
      const parts = [];
      const t0 = Date.parse(w.created_at) || 0;
      for (const row of byProd.get(w.back_product_id) || []) {
        if (need <= 0) break;
        if (row.ts <= t0 || row.left <= 0) continue;
        const q = r3(Math.min(need, row.left));
        row.left = r3(row.left - q); need = r3(need - q);
        const part = { swap: w, sale: row.sale, item: row.it, qty: q, date: row.sale.sale_date, diff: r2(Number(w.diff || 0) * q / Number(w.qty || 1)) };
        parts.push(part);
        if (!byItem.has(row.it.id || row.it)) byItem.set(row.it.id || row.it, []);
        byItem.get(row.it.id || row.it).push(part);
      }
      const done = r3(parts.reduce((a, p) => a + p.qty, 0));
      bySwap.set(w.id, { parts, done, settled: done >= Number(w.qty || 0) - 1e-9 });
    }
    memo = { key, val: { bySwap, byItem } };
    return memo.val;
  }

  // รายการขายของวัน → แทนของคืนด้วยของที่ลูกค้าเอาไป (สำหรับรายงานส่งฝ่ายขาย)
  function transformItems(date, items) {
    if (!list.length || !Array.isArray(items) || !items.length) return items;
    const { byItem } = matches();
    if (!byItem.size) return items;
    const products = st()?.products || [];
    const out = [];
    for (const it of items) {
      const parts = (byItem.get(it.id || it) || []).filter(p => !date || p.date === date);
      if (!parts.length) { out.push(it); continue; }
      const used = r3(parts.reduce((a, p) => a + p.qty, 0));
      const rest = r3(Number(it.qty || 0) - used);
      if (rest > 0) out.push({ ...it, qty: rest, line_total: r2(rest * Number(it.unit_price || 0)) });
      for (const p of parts) {
        const w = p.swap;
        const per = Number(w.qty || 1) ? (Number(w.out_price || 0) - Number(w.back_price || 0)) : 0;
        const price = r2(Number(it.unit_price || 0) + per);
        const op = products.find(x => x.id === w.out_product_id);
        out.push({ ...it, id: `${it.id || ''}~sw~${w.id}`, product_id: w.out_product_id, product_name: op?.product_name || w.out_name,
          unit: op?.unit || it.unit, qty: p.qty, unit_price: price, original_price: price, line_total: r2(p.qty * price), _swap: w.swap_no });
      }
    }
    return out;
  }

  // เงินค้างสลับที่ปิด (เข้ายอด) ในวันนั้น
  function settledOn(date, devOk) {
    const { bySwap } = matches();
    let total = 0, cash = 0, qr = 0, n = 0;
    bySwap.forEach(m => m.parts.forEach(p => {
      if (p.date !== date) return;
      if (devOk && !devOk(p.swap.terminal)) return;
      total += p.diff; n++;
      if (isQr(p.swap.pay_method)) qr += p.diff; else cash += p.diff;
    }));
    return { total: r2(total), cash: r2(cash), qr: r2(qr), n };
  }
  // เงินค้างสลับที่ยังไม่ปิด (เงินสดในซอง)
  function held() {
    const { bySwap } = matches();
    let cash = 0, qr = 0, n = 0;
    for (const w of list) {
      if (w.status === 'cancelled') continue;
      const m = bySwap.get(w.id);
      const leftQty = r3(Number(w.qty || 0) - (m?.done || 0));
      if (leftQty <= 0) continue;
      const amt = r2(Number(w.diff || 0) * leftQty / Number(w.qty || 1));
      n++;
      if (isQr(w.pay_method)) qr += amt; else cash += amt;
    }
    return { cash: r2(cash), qr: r2(qr), n };
  }
  // ค้างสลับของสินค้าชิ้นนี้ (ใช้เตือนตอนขาย)
  function pendingFor(productId) {
    const { bySwap } = matches();
    return list.filter(w => w.status !== 'cancelled' && w.back_product_id === productId && !bySwap.get(w.id)?.settled);
  }

  // ---------- หน้าเปลี่ยนสินค้า (เต็มจอ) ----------
  let form = null, saving = false;
  const products = () => (st()?.products || []).filter(p => p.is_active !== false);
  const pById = id => (st()?.products || []).find(p => p.id === id);
  function freshForm() { return { back: null, out: null, qty: 1, backPrice: 0, outPrice: 0, pay: 'cash', note: '', tab: 'new' }; }
  function open(tab) {
    if (!form) form = freshForm();
    if (tab) form.tab = tab;
    let dlg = $('swapDialog');
    if (!dlg) {
      dlg = document.createElement('dialog'); dlg.id = 'swapDialog'; dlg.className = 'swp-dialog';
      document.body.appendChild(dlg);
      dlg.addEventListener('close', () => { if (!saving) form = null; });
    }
    renderDialog();
    if (!dlg.open) dlg.showModal();
    load();
    setTimeout(() => { if (form?.tab === 'new' && !form.back) $('swpBackInput')?.focus({ preventScroll: true }); }, 50);
  }
  function close() { const d = $('swapDialog'); if (d?.open) d.close(); }

  function productPicker(which, p) {
    const label = which === 'back' ? '① ของที่ลูกค้าเอามาคืน' : '② ของที่ลูกค้าเอาไปแทน';
    const hint = which === 'back' ? 'ร้านได้ของชิ้นนี้คืน (สต็อก +)' : 'ลูกค้าเอาไป (สต็อก −)';
    return `
      <div class="swp-pick ${which}">
        <div class="swp-pick-h"><b>${label}</b><small>${hint}</small></div>
        ${p ? `
          <div class="swp-chosen">
            <div><div class="swp-chosen-name">${esc(p.product_name)}</div><small>${esc(p.product_code || '')} • คงเหลือ ${fmtQty(p.stock_qty)} ${esc(p.unit || 'ชิ้น')}</small></div>
            <button type="button" class="swp-x" onclick="eaSwapPick('${which}', null)" title="เลือกใหม่">✕</button>
          </div>
          <label class="swp-price"><span>ราคา/${esc(p.unit || 'ชิ้น')}</span>
            <input type="text" inputmode="decimal" value="${which === 'back' ? form.backPrice : form.outPrice}" onfocus="this.select()" oninput="eaSwapSet('${which === 'back' ? 'backPrice' : 'outPrice'}', this.value)"></label>
        ` : `
          <input id="swp${which === 'back' ? 'Back' : 'Out'}Input" class="swp-search" type="search" list="swpProducts" placeholder="สแกนบาร์โค้ด หรือพิมพ์ชื่อสินค้า"
            onkeydown="if(event.key==='Enter'){event.preventDefault();eaSwapFind('${which}', this.value)}" onchange="eaSwapFind('${which}', this.value, true)">
        `}
      </div>`;
  }
  function renderDialog() {
    const dlg = $('swapDialog'); if (!dlg || !form) return;
    const { bySwap } = matches();
    const back = form.back ? pById(form.back) : null, out = form.out ? pById(form.out) : null;
    const qty = Number(form.qty || 0);
    const diff = r2((Number(form.outPrice || 0) - Number(form.backPrice || 0)) * qty);
    const h = held();
    const rows = list.slice().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const pend = rows.filter(w => w.status !== 'cancelled' && !bySwap.get(w.id)?.settled);
    dlg.innerHTML = `
      <div class="swp-head">
        <strong>🔄 เปลี่ยนสินค้า</strong>
        <div class="swp-tabs">
          <button type="button" class="${form.tab === 'new' ? 'on' : ''}" onclick="eaSwapTab('new')">เปลี่ยนสินค้า</button>
          <button type="button" class="${form.tab === 'list' ? 'on' : ''}" onclick="eaSwapTab('list')">ค้างสลับ <span class="swp-badge">${pend.length}</span></button>
        </div>
        <button type="button" class="swp-close" onclick="eaSwapClose()" aria-label="ปิด">✕</button>
      </div>
      ${cloud === 'off' ? '<div class="swp-warn">ยังไม่ได้รัน SQL V19 ใน Supabase • รันไฟล์ migration_v19_swaps.sql ก่อนใช้งาน</div>' : ''}
      <datalist id="swpProducts">${products().map(p => `<option value="${esc(p.product_name)}">`).join('')}</datalist>
      <div class="swp-body">
      ${form.tab === 'new' ? `
        <div class="swp-grid">
          ${productPicker('back', back)}
          <div class="swp-arrow">→</div>
          ${productPicker('out', out)}
        </div>
        <div class="swp-row">
          <label class="swp-qty"><span>จำนวน</span>
            <span class="swp-step"><button type="button" onclick="eaSwapSet('qty', ${Math.max(1, qty - 1)}, true)">−</button>
            <input type="text" inputmode="decimal" value="${fmtQty(qty)}" onfocus="this.select()" oninput="eaSwapSet('qty', this.value)">
            <button type="button" onclick="eaSwapSet('qty', ${qty + 1}, true)">+</button></span></label>
          <div class="swp-pay">
            <span>รับ/ทอนเงินด้วย</span>
            <div class="swp-seg">
              <button type="button" class="${form.pay === 'cash' ? 'on' : ''}" onclick="eaSwapSet('pay', 'cash', true)">💵 เงินสด</button>
              <button type="button" class="${form.pay === 'promptpay' ? 'on' : ''}" onclick="eaSwapSet('pay', 'promptpay', true)">📱 โอน/QR</button>
            </div>
          </div>
        </div>
        <div id="swpDiff" class="swp-diff ${diff > 0 ? 'plus' : diff < 0 ? 'minus' : 'zero'}">${diffText(diff)}</div>
        <input class="swp-note" type="text" maxlength="200" placeholder="หมายเหตุ (ถ้ามี) เช่น เปลี่ยนสี" value="${esc(form.note)}" oninput="eaSwapSet('note', this.value)">
        <div class="swp-explain">
          ✓ สต็อกในแอปสลับทันที • ✓ เงินส่วนต่างแยกเป็น <b>เงินค้างสลับ</b> (ยังไม่เข้ายอดวันนี้ • รายงานวันนี้ไม่มีรายการนี้)<br>
          ✓ ครั้งถัดไปที่ขาย <b>${back ? esc(back.product_name) : 'ของคืน'}</b> ได้ → รายงานส่งฝ่ายขายจะลงเป็น <b>${out ? esc(out.product_name) : 'ของที่ลูกค้าเอาไป'}</b> และดึงเงินค้างสลับเข้ายอดวันนั้นเอง
        </div>
      ` : `
        <div class="swp-held">ซองเงินค้างสลับ: <b>฿${money(h.cash)}</b> เงินสด${h.qr ? ` • ฿${money(h.qr)} โอน` : ''} • ${h.n} รายการ</div>
        ${rows.length ? `<div class="swp-list">${rows.map(w => {
          const m = bySwap.get(w.id);
          const st8 = w.status === 'cancelled' ? 'cancel' : m?.settled ? 'done' : 'wait';
          const lastPart = m?.parts?.[m.parts.length - 1];
          return `
            <div class="swp-item ${st8}">
              <div class="swp-item-main">
                <div><b>${esc(w.back_name)}</b> <span class="swp-to">→</span> <b>${esc(w.out_name)}</b> × ${fmtQty(w.qty)}</div>
                <small>${esc(w.swap_no)} • ${new Date(w.created_at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น. • ${isQr(w.pay_method) ? 'โอน' : 'เงินสด'} ${Number(w.diff) >= 0 ? '+' : '−'}฿${money(Math.abs(w.diff))}${w.note ? ` • ${esc(w.note)}` : ''}</small>
              </div>
              <div class="swp-item-st">
                ${st8 === 'cancel' ? '<span class="tag cancel">ยกเลิกแล้ว</span>'
                  : st8 === 'done' ? `<span class="tag done">✓ สลับครบแล้ว</span><small>บิล ${esc(lastPart?.sale?.sale_no || '')} • ${esc(lastPart?.date || '')}</small>`
                  : `<span class="tag wait">⏳ รอขาย ${esc(w.back_name)}${m?.done ? ` (เหลือ ${fmtQty(r3(w.qty - m.done))})` : ''}</span>
                     ${m?.done ? '' : `<button type="button" class="swp-cancel" onclick="eaSwapCancel('${w.id}')">ยกเลิก</button>`}`}
              </div>
            </div>`;
        }).join('')}</div>` : '<div class="swp-empty">ยังไม่มีรายการเปลี่ยนสินค้า</div>'}
      `}
      </div>
      ${form.tab === 'new' ? `
      <div class="swp-foot">
        <button type="button" class="swp-btn" onclick="eaSwapClose()">ปิด</button>
        <button type="button" id="swpGo" class="swp-btn primary" ${back && out && qty > 0 && back.id !== out.id ? '' : 'disabled'} onclick="eaSwapSave()">✓ บันทึกเปลี่ยนสินค้า</button>
      </div>` : ''}`;
  }
  function diffText(diff) {
    return diff > 0 ? `ลูกค้าจ่ายเพิ่ม <b>฿${money(diff)}</b> → ใส่ซองเงินค้างสลับ`
      : diff < 0 ? `ทอนเงินคืนลูกค้า <b>฿${money(-diff)}</b> (หยิบจากซองค้างสลับ/กล่อง)`
      : 'ราคาเท่ากัน • ไม่ต้องรับ/ทอนเงิน';
  }
  function updateDiff() {
    const qty = Number(form.qty || 0);
    const diff = r2((Number(form.outPrice || 0) - Number(form.backPrice || 0)) * qty);
    const d = $('swpDiff'); if (d) { d.innerHTML = diffText(diff); d.className = `swp-diff ${diff > 0 ? 'plus' : diff < 0 ? 'minus' : 'zero'}`; }
    const b = $('swpGo'); const back = form.back && pById(form.back), out = form.out && pById(form.out);
    if (b) b.disabled = !(back && out && qty > 0 && back.id !== out.id);
  }
  function find(which, v, silent) {
    const q = String(v || '').trim(); if (!q) return;
    let p = window.productByBarcode ? window.productByBarcode(q) : null;
    if (!p) p = products().find(x => x.product_name === q || String(x.product_code || '').toLowerCase() === q.toLowerCase());
    if (!p) { const hits = products().filter(x => x.product_name.toLowerCase().includes(q.toLowerCase())); if (hits.length === 1) p = hits[0]; }
    if (!p) { if (!silent) toast('ไม่พบสินค้า • ลองพิมพ์ชื่อให้ชัดขึ้น'); return; }
    pick(which, p.id);
  }
  function pick(which, id) {
    if (!form) return;
    const p = id ? pById(id) : null;
    if (which === 'back') { form.back = p?.id || null; form.backPrice = p ? Number(p.sale_price || 0) : 0; }
    else { form.out = p?.id || null; form.outPrice = p ? Number(p.sale_price || 0) : 0; }
    renderDialog();
    setTimeout(() => { if (!form.back) $('swpBackInput')?.focus({ preventScroll: true }); else if (!form.out) $('swpOutInput')?.focus({ preventScroll: true }); }, 30);
  }
  function set(k, v, rerender) {
    if (!form) return;
    if (k === 'qty' || k === 'backPrice' || k === 'outPrice') { const n = Number(String(v).replace(/[^\d.]/g, '')); form[k] = isNaN(n) ? 0 : n; }
    else form[k] = v;
    if (rerender) renderDialog(); else updateDiff();
  }
  function tab(t) { if (form) { form.tab = t; renderDialog(); } }

  async function save() {
    if (!form || saving) return;
    const back = pById(form.back), out = pById(form.out), qty = Number(form.qty || 0);
    if (!back || !out || back.id === out.id || !(qty > 0)) return;
    const c = sb(); if (!c || !navigator.onLine) { toast('ต้องออนไลน์ถึงจะบันทึกเปลี่ยนสินค้าได้', 3000); return; }
    saving = true;
    const btn = $('swpGo'); if (btn) { btn.disabled = true; btn.textContent = 'กำลังบันทึก…'; }
    const s = st();
    const payload = { action: 'create', client_id: 'sw-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      back_id: back.id, out_id: out.id, qty, back_price: Number(form.backPrice || 0), out_price: Number(form.outPrice || 0),
      pay_method: form.pay, terminal: s?.terminal || '', note: form.note || '' };
    const { data, error } = await c.rpc('ea_swap', { p: payload });
    saving = false;
    if (error) {
      if (btn) { btn.disabled = false; btn.textContent = '✓ บันทึกเปลี่ยนสินค้า'; }
      toast(missing(error) ? 'ยังไม่ได้รัน SQL V19 ใน Supabase' : `บันทึกไม่สำเร็จ: ${error.message || error}`, 4000);
      return;
    }
    // สต็อกในเครื่องอัปเดตทันที
    back.stock_qty = r3(Number(back.stock_qty || 0) + qty);
    out.stock_qty = r3(Number(out.stock_qty || 0) - qty);
    if (data && !list.some(w => w.id === data.id)) list.push(data);
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
    window.saveLocalState?.();
    const diff = Number(data?.diff ?? 0);
    toast(`🔄 บันทึก ${data?.swap_no || ''} แล้ว • ${diff > 0 ? `ใส่ซองค้างสลับ ฿${money(diff)}` : diff < 0 ? `ทอนลูกค้า ฿${money(-diff)}` : 'ไม่มีส่วนต่าง'}`, 3500);
    form = freshForm(); form.tab = 'list';
    renderDialog();
    changed();
    load();
  }
  async function cancel(id) {
    const w = list.find(x => x.id === id); if (!w) return;
    if (matches().bySwap.get(id)?.done) { toast('รายการนี้สลับไปแล้วบางส่วน ยกเลิกไม่ได้'); return; }
    if (!window.confirm(`ยกเลิก ${w.swap_no}?\nสต็อกจะกลับเหมือนก่อนเปลี่ยน (${w.back_name} −${fmtQty(w.qty)} • ${w.out_name} +${fmtQty(w.qty)})\nและต้องคืน/รับเงินส่วนต่าง ฿${money(Math.abs(w.diff))} เอง`)) return;
    const c = sb(); if (!c) { toast('ต้องออนไลน์ก่อน'); return; }
    const { data, error } = await c.rpc('ea_swap', { p: { action: 'cancel', id } });
    if (error) { toast(`ยกเลิกไม่สำเร็จ: ${error.message || error}`, 4000); return; }
    if (w.status !== 'cancelled') {
      const b = pById(w.back_product_id), o = pById(w.out_product_id);
      if (b) b.stock_qty = r3(Number(b.stock_qty || 0) - Number(w.qty));
      if (o) o.stock_qty = r3(Number(o.stock_qty || 0) + Number(w.qty));
    }
    Object.assign(w, data || { status: 'cancelled' });
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
    window.saveLocalState?.();
    toast(`ยกเลิก ${w.swap_no} แล้ว`);
    renderDialog(); changed();
  }

  // ---------- เริ่มทำงาน ----------
  window.addEventListener('ea:data-refreshed', () => { memo.key = ''; load(); });
  window.addEventListener('online', () => load());
  setTimeout(() => load(), 2500);

  Object.assign(window, {
    eaSwapOpen: open, eaSwapClose: close, eaSwapPick: pick, eaSwapFind: find, eaSwapSet: set, eaSwapTab: tab, eaSwapSave: save, eaSwapCancel: cancel,
    eaSwapTransformItems: transformItems, eaSwapSettledOn: settledOn, eaSwapHeld: held, eaSwapPendingFor: pendingFor,
    eaSwapList: () => list, eaSwapLoad: load
  });
})();
