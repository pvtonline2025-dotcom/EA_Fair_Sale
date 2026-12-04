/**
 * EA Fair Sale - เปลี่ยนสินค้า (ค้างสลับ) • V19 + V20 (หลายรายการ / แก้ไขใบ)
 *
 * ใบเปลี่ยนสินค้า: ลูกค้าคืนได้หลายรายการ เอาไปได้หลายรายการ ข้ามประเภทได้
 *  - สต็อกในแอปสลับทันที (ตรงกับของจริง)
 *  - เงินส่วนต่างที่รับ/ทอนจริง ลงกล่องเงินทันที (+/−) แต่ "ยังไม่เข้ารายงาน" (ค้างสลับ → เก็บในซอง)
 *  - ครั้งถัดไปที่ขาย "ของคืน" ได้ → รายงานส่งฝ่ายขายลงเป็น "ของที่ลูกค้าเอาไป" แทน
 *    (ของคืนแต่ละชิ้นพาของที่เอาไปติดไปด้วยตามสัดส่วน) → ฝ่ายขายตัดสต็อกถูก ไม่มีรายการติดลบ
 *    และเงินในซองค่อยๆ เข้ารายงานตามวันที่ขายได้ จนครบส่วนต่างทั้งใบ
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
  let cloud = 'unknown';   // on | off (ยังไม่ได้รัน SQL) | offline
  let multiOk = true;      // V20 (หลายรายการ) พร้อมหรือยัง

  // ---------- โหลด / ซิงค์ ----------
  const missing = e => /ea_swap|PGRST20[25]|42P01|42883|does not exist|schema cache/i.test(`${e?.code || ''} ${e?.message || ''}`);
  let loading = null, live = false;
  function load() {
    if (loading) return loading;
    loading = (async () => {
      const c = sb(); if (!c) { cloud = 'offline'; return; }
      const { data, error } = await c.from('ea_swaps').select('*').order('created_at', { ascending: true }).limit(2000);
      if (error) { cloud = missing(error) ? 'off' : 'offline'; return; }
      cloud = 'on';
      multiOk = !(data || []).length || Object.prototype.hasOwnProperty.call(data[0], 'back_items');
      const before = JSON.stringify(list);
      list = data || [];
      try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
      if (!live) {
        live = true;
        try { c.channel('ea-swaps-live').on('postgres_changes', { event: '*', schema: 'public', table: 'ea_swaps' }, () => { setTimeout(() => load(), 300); }).subscribe(); } catch (_) {}
      }
      if (JSON.stringify(list) !== before) changed();
    })().catch(() => { cloud = 'offline'; }).finally(() => { loading = null; });
    return loading;
  }
  function changed() {
    memo.key = '';
    window.dispatchEvent(new Event('ea:swaps-changed'));
    const s = st();
    if ($('swapDialog')?.open) renderDialog();
    if (!s || document.querySelector('dialog[open]')) return;
    try {
      if (s.page === 'home') window.renderHome?.();
      else if (s.page === 'cashbox') window.renderCashbox?.();
      else if (s.page === 'hub') window.renderHub?.();
      else if (s.page === 'sale') window.render?.();
    } catch (_) {}
  }

  // ---------- รายการในใบ (รองรับใบแบบเดิม 1 ต่อ 1) ----------
  function lines(w, side) {
    const arr = side === 'back' ? w.back_items : w.out_items;
    if (Array.isArray(arr) && arr.length) return arr.map(x => ({ product_id: x.product_id, name: x.name, unit: x.unit || '', qty: Number(x.qty || 0), price: Number(x.price || 0) }));
    return side === 'back'
      ? [{ product_id: w.back_product_id, name: w.back_name, unit: '', qty: Number(w.qty || 1), price: Number(w.back_price || 0) }]
      : [{ product_id: w.out_product_id, name: w.out_name, unit: '', qty: Number(w.qty || 1), price: Number(w.out_price || 0) }];
  }
  // แตกเป็นหน่วย (ชิ้นละ 1) แล้วแบ่งของที่เอาไปให้ของคืนแต่ละชิ้นตามลำดับ
  function units(ls) {
    const out = [];
    ls.forEach(l => {
      const q = Number(l.qty || 0);
      if (Number.isInteger(q)) for (let i = 0; i < q; i++) out.push({ ...l, uq: 1 });
      else if (q > 0) out.push({ ...l, uq: q });
    });
    return out;
  }
  function plan(w) {
    if (w._plan) return w._plan;
    const B = units(lines(w, 'back')), O = units(lines(w, 'out'));
    const slots = B.map(b => ({ back: b, outs: [] }));
    if (slots.length) O.forEach((o, k) => slots[Math.min(slots.length - 1, Math.floor(k * slots.length / O.length))].outs.push(o));
    Object.defineProperty(w, '_plan', { value: slots, enumerable: false, configurable: true });
    return slots;
  }

  // ---------- จับคู่: ขายของคืนได้เมื่อไหร่ ----------
  const saleTs = s => Date.parse(s.created_at || '') || Date.parse(`${s.sale_date || ''}T${s.sale_time || '00:00:00'}`) || 0;
  let memo = { key: '', val: null };
  function matches() {
    const s = st();
    const sales = (s?.sales || []).filter(x => !x.is_cancelled);
    const items = s?.saleItems || [];
    const active = list.filter(w => w.status !== 'cancelled');
    const key = `${active.map(w => w.id).join(',')}|${sales.length}|${items.length}|${sales.length ? sales[sales.length - 1].id : ''}|${items.reduce((a, i) => a + Number(i.qty || 0), 0)}`;
    if (memo.key === key && memo.val) return memo.val;
    const saleById = new Map(sales.map(x => [x.id, x]));
    const byProd = new Map();
    for (const it of items) {
      const sale = saleById.get(it.sale_id); if (!sale || !it.product_id) continue;
      if (!byProd.has(it.product_id)) byProd.set(it.product_id, []);
      byProd.get(it.product_id).push({ it, sale, ts: saleTs(sale), left: Number(it.qty || 0) });
    }
    byProd.forEach(arr => arr.sort((a, b) => a.ts - b.ts));
    const bySwap = new Map(), byItem = new Map();
    for (const w of active.slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
      const t0 = Date.parse(w.created_at) || 0;
      const events = [];
      const slots = plan(w);
      for (const slot of slots) {
        const rows = byProd.get(slot.back.product_id) || [];
        const row = rows.find(r => r.ts > t0 && r.left >= slot.back.uq - 1e-9);
        if (!row) continue;
        row.left = r3(row.left - slot.back.uq);
        const actual = r2(Number(row.it.unit_price || 0) * slot.back.uq);
        const outVal = slot.outs.reduce((a, o) => a + o.price * o.uq, 0);
        const share = outVal - slot.back.price * slot.back.uq;       // ส่วนต่างของชิ้นนี้
        const target = actual + share;                               // มูลค่าที่ลงรายงาน
        const f = outVal > 0 ? target / outVal : 0;
        const reported = slot.outs.map(o => ({ product_id: o.product_id, name: o.name, unit: o.unit, qty: o.uq, price: r2(o.price * f) }));
        const repVal = r2(reported.reduce((a, o) => a + o.price * o.qty, 0));
        const ev = { swap: w, sale: row.sale, item: row.it, qty: slot.back.uq, date: row.sale.sale_date, reported, delta: r2(repVal - actual) };
        events.push(ev);
        const k = row.it.id || row.it;
        if (!byItem.has(k)) byItem.set(k, []);
        byItem.get(k).push(ev);
      }
      bySwap.set(w.id, { events, done: events.length, total: slots.length, settled: slots.length > 0 && events.length >= slots.length });
    }
    memo = { key, val: { bySwap, byItem } };
    return memo.val;
  }

  // รายการขายของวัน → แทนของคืนด้วยของที่ลูกค้าเอาไป (รายงานส่งฝ่ายขาย)
  function transformItems(date, items) {
    if (!list.length || !Array.isArray(items) || !items.length) return items;
    const { byItem } = matches();
    if (!byItem.size) return items;
    const products = st()?.products || [];
    const out = [];
    for (const it of items) {
      const evs = (byItem.get(it.id || it) || []).filter(e => !date || e.date === date);
      if (!evs.length) { out.push(it); continue; }
      const rest = r3(Number(it.qty || 0) - evs.reduce((a, e) => a + e.qty, 0));
      if (rest > 0) out.push({ ...it, qty: rest, line_total: r2(rest * Number(it.unit_price || 0)) });
      evs.forEach((e, n) => e.reported.forEach((o, j) => {
        const op = products.find(x => x.id === o.product_id);
        out.push({ ...it, id: `${it.id || ''}~sw${n}.${j}`, product_id: o.product_id, product_name: op?.product_name || o.name,
          unit: op?.unit || o.unit || it.unit, qty: o.qty, unit_price: o.price, original_price: o.price, line_total: r2(o.qty * o.price),
          price_note: '', _swap: e.swap.swap_no });
      }));
    }
    return out;
  }

  // ส่วนต่างที่ "เข้ารายงาน" ในวันนั้น (จากการขายของคืนได้)
  function settledOn(date, devOk, onlyBefore) {
    const { bySwap } = matches();
    let total = 0, cash = 0, qr = 0, n = 0;
    bySwap.forEach(m => m.events.forEach(e => {
      if (e.date !== date) return;
      if (devOk && !devOk(e.sale.terminal_code || e.swap.terminal)) return;
      if (onlyBefore && !(String(e.swap.swap_date || '') < date)) return;
      total += e.delta; n++;
      if (isQr(e.swap.pay_method)) qr += e.delta; else cash += e.delta;
    }));
    return { total: r2(total), cash: r2(cash), qr: r2(qr), n };
  }
  // เงินส่วนต่างที่รับ/ทอนจริง ในวันนั้น (ใบที่ยังใช้งาน)
  function createdOn(date, devOk) {
    let cash = 0, qr = 0, n = 0;
    for (const w of list) {
      if (w.status === 'cancelled' || String(w.swap_date || '') !== date) continue;
      if (devOk && !devOk(w.terminal)) continue;
      n++;
      if (isQr(w.pay_method)) qr += Number(w.diff || 0); else cash += Number(w.diff || 0);
    }
    return { cash: r2(cash), qr: r2(qr), n };
  }
  // ซองค้างสลับ: ส่วนต่างที่ยังไม่เข้ารายงาน
  function held() {
    const { bySwap } = matches();
    let cash = 0, qr = 0, n = 0;
    for (const w of list) {
      if (w.status === 'cancelled') continue;
      const m = bySwap.get(w.id);
      const left = r2(Number(w.diff || 0) - (m?.events || []).reduce((a, e) => a + e.delta, 0));
      if (!m?.settled) n++;
      if (isQr(w.pay_method)) qr += left; else cash += left;
    }
    return { cash: r2(cash), qr: r2(qr), n };
  }
  // ตัวเลขสำหรับกล่องเงินของวัน
  function cashbox(date, devOk) {
    const c = createdOn(date, devOk);
    const sOld = settledOn(date, devOk, true);
    const sAll = settledOn(date, devOk);
    const h = held();
    return { created: c, settledOld: sOld, settledAll: sAll, held: h,
      boxAdd: r2(c.cash + sOld.cash),                     // เงินสดที่เข้า/ออกกล่องวันนี้จริง
      toEnvelope: r2(c.cash + sOld.cash - sAll.cash) };   // ตอนปิดวัน ย้ายจากกล่องเข้าซอง (− = เอาจากซองเข้ากล่อง)
  }

  // ---------- หน้าเปลี่ยนสินค้า (เต็มจอ) ----------
  let form = null, saving = false;
  const products = () => (st()?.products || []).filter(p => p.is_active !== false);
  const pById = id => (st()?.products || []).find(p => p.id === id);
  function freshForm() { return { back: [], out: [], pay: 'cash', note: '', tab: 'new', replaceId: null, prevDiff: 0, prevNo: '' }; }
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
    focusNext();
  }
  function close() { const d = $('swapDialog'); if (d?.open) d.close(); }
  function focusNext() { setTimeout(() => { if (form?.tab !== 'new') return; const t = !form.back.length ? 'swpInback' : 'swpInout'; $(t)?.focus({ preventScroll: true }); }, 40); }
  const sum = arr => r2(arr.reduce((a, l) => a + Number(l.qty || 0) * Number(l.price || 0), 0));

  function sideHtml(side) {
    const arr = form[side];
    const isBack = side === 'back';
    return `
      <div class="swp-pick ${side}">
        <div class="swp-pick-h"><b>${isBack ? '① ของที่ลูกค้าเอามาคืน' : '② ของที่ลูกค้าเอาไป'}</b><small>${isBack ? 'ร้านได้คืน (สต็อก +)' : 'ลูกค้าเอาไป (สต็อก −)'} • สแกนเพิ่มได้เรื่อยๆ</small></div>
        <input id="swpIn${side}" class="swp-search" type="search" list="swpProducts" placeholder="＋ สแกนบาร์โค้ด หรือพิมพ์ชื่อสินค้า แล้วกด Enter" autocomplete="off"
          onkeydown="if(event.key==='Enter'){event.preventDefault();const v=this.value;this.value='';eaSwapFind('${side}', v)}" onchange="const v=this.value;if(v){this.value='';eaSwapFind('${side}', v, true)}">
        <div class="swp-lines">
          ${arr.length ? arr.map((l, i) => {
            const p = pById(l.product_id);
            return `
            <div class="swp-line">
              <div class="swp-line-name">${esc(p?.product_name || l.name || '')}<small>${esc(p?.product_code || '')}${p ? ` • คงเหลือ ${fmtQty(p.stock_qty)} ${esc(p.unit || '')}` : ''}</small></div>
              <span class="swp-step sm"><button type="button" onclick="eaSwapQty('${side}', ${i}, -1)">−</button><input type="text" inputmode="decimal" value="${fmtQty(l.qty)}" onfocus="this.select()" onchange="eaSwapQty('${side}', ${i}, this.value, true)"><button type="button" onclick="eaSwapQty('${side}', ${i}, 1)">+</button></span>
              <label class="swp-lprice">฿<input type="text" inputmode="decimal" value="${l.price}" onfocus="this.select()" oninput="eaSwapPrice('${side}', ${i}, this.value)"></label>
              <button type="button" class="swp-x" onclick="eaSwapRemove('${side}', ${i})" title="เอาออก">✕</button>
            </div>`;
          }).join('') : `<div class="swp-lines-empty">ยังไม่มีรายการ</div>`}
        </div>
        <div class="swp-subtotal">รวม${isBack ? 'ของคืน' : 'ของที่เอาไป'} <b>฿${money(sum(arr))}</b></div>
      </div>`;
  }
  function moneyBox() {
    const diff = r2(sum(form.out) - sum(form.back));
    const delta = r2(diff - (form.replaceId ? form.prevDiff : 0));
    const main = diff > 0 ? `ลูกค้าจ่ายเพิ่ม <b>฿${money(diff)}</b>` : diff < 0 ? `ทอนเงินคืนลูกค้า <b>฿${money(-diff)}</b>` : 'ราคาเท่ากัน • ไม่ต้องรับ/ทอนเงิน';
    const extra = form.replaceId ? `<div class="swp-diff-sub">ใบเดิม ${esc(form.prevNo)}: ${form.prevDiff >= 0 ? 'ลูกค้าจ่ายเพิ่ม' : 'ทอน'} ฿${money(Math.abs(form.prevDiff))} • ถ้ารับ/ทอนเงินใบเดิมไปแล้ว → ${delta > 0 ? `<b>เก็บเพิ่มอีก ฿${money(delta)}</b>` : delta < 0 ? `<b>ทอนเพิ่มอีก ฿${money(-delta)}</b>` : 'ไม่ต้องรับ/ทอนเพิ่ม'}</div>` : '';
    return `<div id="swpDiff" class="swp-diff ${diff > 0 ? 'plus' : diff < 0 ? 'minus' : 'zero'}">${main}${extra}</div>`;
  }
  function renderDialog() {
    const dlg = $('swapDialog'); if (!dlg || !form) return;
    const { bySwap } = matches();
    const h = held();
    const rows = list.slice().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).filter(w => !(w.status === 'cancelled' && w.replaced_by));
    const pend = rows.filter(w => w.status !== 'cancelled' && !bySwap.get(w.id)?.settled);
    const canSave = form.back.length && form.out.length;
    dlg.innerHTML = `
      <div class="swp-head">
        <strong>🔄 เปลี่ยนสินค้า</strong>
        <div class="swp-tabs">
          <button type="button" class="${form.tab === 'new' ? 'on' : ''}" onclick="eaSwapTab('new')">${form.replaceId ? `✏️ แก้ไข ${esc(form.prevNo)}` : 'ใบเปลี่ยนสินค้า'}</button>
          <button type="button" class="${form.tab === 'list' ? 'on' : ''}" onclick="eaSwapTab('list')">ค้างสลับ <span class="swp-badge">${pend.length}</span></button>
        </div>
        <button type="button" class="swp-close" onclick="eaSwapClose()" aria-label="ปิด">✕</button>
      </div>
      ${cloud === 'off' ? '<div class="swp-warn">ยังไม่ได้รัน SQL V19 + V20 ใน Supabase • รันไฟล์ migration_v19_swaps.sql และ migration_v20_swap_tickets.sql ก่อนใช้งาน</div>' : ''}
      <datalist id="swpProducts">${products().map(p => `<option value="${esc(p.product_name)}">`).join('')}</datalist>
      <div class="swp-body">
      ${form.tab === 'new' ? `
        <div class="swp-grid">
          ${sideHtml('back')}
          <div class="swp-arrow">→</div>
          ${sideHtml('out')}
        </div>
        ${moneyBox()}
        <div class="swp-row">
          <div class="swp-pay">
            <span>รับ/ทอนส่วนต่างด้วย (ไม่เกี่ยวกับบิลเดิมจ่ายแบบไหน)</span>
            <div class="swp-seg">
              <button type="button" class="${form.pay === 'cash' ? 'on' : ''}" onclick="eaSwapSet('pay', 'cash')">💵 เงินสด</button>
              <button type="button" class="${form.pay === 'promptpay' ? 'on' : ''}" onclick="eaSwapSet('pay', 'promptpay')">📱 โอน/QR</button>
            </div>
          </div>
          <input class="swp-note" type="text" maxlength="200" placeholder="หมายเหตุ (ถ้ามี) เช่น ชื่อลูกค้า / เปลี่ยนสี" value="${esc(form.note)}" oninput="eaSwapSet('note', this.value, true)">
        </div>
        <div class="swp-explain">
          ✓ สต็อกในแอปสลับทันที • ✓ เงินส่วนต่างลงกล่องเงินทันที แต่<b>ยังไม่เข้ารายงาน</b> (ตอนปิดวันแยกใส่ซองค้างสลับ)<br>
          ✓ ของคืนขายได้เมื่อไหร่ → รายงานส่งฝ่ายขายจะลงเป็น<b>ของที่ลูกค้าเอาไป</b>แทน และดึงเงินจากซองเข้ายอดวันนั้นเอง
        </div>
      ` : `
        <div class="swp-held">ซองเงินค้างสลับควรมี: <b>฿${money(h.cash)}</b> เงินสด${h.qr ? ` • ฿${money(h.qr)} โอน (อยู่ในบัญชี)` : ''} • รอขายของคืน ${h.n} ใบ</div>
        ${rows.length ? `<div class="swp-list">${rows.map(w => {
          const m = bySwap.get(w.id);
          const s8 = w.status === 'cancelled' ? 'cancel' : m?.settled ? 'done' : 'wait';
          const B = lines(w, 'back'), O = lines(w, 'out');
          const last = m?.events?.[m.events.length - 1];
          return `
            <div class="swp-item ${s8}">
              <div class="swp-item-main">
                <div><span class="swp-k">คืน</span> ${B.map(l => `${esc(l.name)} ×${fmtQty(l.qty)}`).join(', ')}</div>
                <div><span class="swp-k out">เอาไป</span> ${O.map(l => `${esc(l.name)} ×${fmtQty(l.qty)}`).join(', ')}</div>
                <small>${esc(w.swap_no)} • ${new Date(w.created_at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น. • ${isQr(w.pay_method) ? 'โอน' : 'เงินสด'} ${Number(w.diff) > 0 ? 'รับเพิ่ม' : Number(w.diff) < 0 ? 'ทอน' : ''} ฿${money(Math.abs(w.diff))}${w.replaces ? ' • แก้ไขแล้ว' : ''}${w.note ? ` • ${esc(w.note)}` : ''}</small>
              </div>
              <div class="swp-item-st">
                ${s8 === 'cancel' ? '<span class="tag cancel">ยกเลิกแล้ว</span>'
                  : s8 === 'done' ? `<span class="tag done">✓ สลับครบแล้ว</span><small>บิล ${esc(last?.sale?.sale_no || '')} • ${esc(last?.date || '')}</small>`
                  : `<span class="tag wait">⏳ รอขายของคืน ${m?.done || 0}/${m?.total || 0}</span>
                     ${m?.done ? '' : `<span class="swp-acts"><button type="button" class="swp-edit" onclick="eaSwapEdit('${w.id}')">✏️ แก้ไข / เพิ่มรายการ</button><button type="button" class="swp-cancel" onclick="eaSwapCancel('${w.id}')">ยกเลิก</button></span>`}`}
              </div>
            </div>`;
        }).join('')}</div>` : '<div class="swp-empty">ยังไม่มีรายการเปลี่ยนสินค้า</div>'}
      `}
      </div>
      ${form.tab === 'new' ? `
      <div class="swp-foot">
        ${form.replaceId ? '<button type="button" class="swp-btn" onclick="eaSwapNew()">ยกเลิกการแก้ไข</button>' : '<button type="button" class="swp-btn" onclick="eaSwapClose()">ปิด</button>'}
        <button type="button" id="swpGo" class="swp-btn primary" ${canSave ? '' : 'disabled'} onclick="eaSwapSave()">${form.replaceId ? '✓ บันทึกการแก้ไข' : '✓ บันทึกเปลี่ยนสินค้า'}</button>
      </div>` : ''}`;
  }
  function find(side, v, silent) {
    const q = String(v || '').trim(); if (!q || !form) return;
    let p = window.productByBarcode ? window.productByBarcode(q) : null;
    if (!p) p = products().find(x => x.product_name === q || String(x.product_code || '').toLowerCase() === q.toLowerCase());
    if (!p) { const hits = products().filter(x => x.product_name.toLowerCase().includes(q.toLowerCase())); if (hits.length === 1) p = hits[0]; }
    if (!p) { if (!silent) toast('ไม่พบสินค้า • ลองพิมพ์ชื่อให้ชัดขึ้น'); return; }
    const arr = form[side];
    const ex = arr.find(l => l.product_id === p.id);
    if (ex) ex.qty = r3(ex.qty + 1);
    else arr.push({ product_id: p.id, name: p.product_name, qty: 1, price: Number(p.sale_price || 0) });
    try { window.beepSuccess?.(); } catch (_) {}
    renderDialog();
    setTimeout(() => $(`swpIn${side}`)?.focus({ preventScroll: true }), 30);
  }
  function qty(side, i, v, absolute) {
    const l = form?.[side]?.[i]; if (!l) return;
    const n = absolute ? Number(String(v).replace(/[^\d.]/g, '')) : r3(l.qty + Number(v));
    if (!(n > 0)) form[side].splice(i, 1); else l.qty = r3(n);
    renderDialog();
  }
  function price(side, i, v) {
    const l = form?.[side]?.[i]; if (!l) return;
    const n = Number(String(v).replace(/[^\d.]/g, '')); l.price = isNaN(n) ? 0 : n;
    const d = $('swpDiff'); if (d) d.outerHTML = moneyBox();
    document.querySelectorAll(`.swp-pick.${side} .swp-subtotal b`).forEach(b => { b.textContent = `฿${money(sum(form[side]))}`; });
  }
  function remove(side, i) { form?.[side]?.splice(i, 1); renderDialog(); }
  function set(k, v, quiet) { if (!form) return; form[k] = v; if (!quiet) renderDialog(); }
  function tab(t) { if (form) { form.tab = t; renderDialog(); focusNext(); } }
  function startNew() { form = freshForm(); renderDialog(); focusNext(); }
  function edit(id) {
    const w = list.find(x => x.id === id); if (!w) return;
    if (matches().bySwap.get(id)?.done) { toast('ใบนี้ขายของคืนไปแล้วบางส่วน แก้ไขไม่ได้'); return; }
    form = { ...freshForm(), back: lines(w, 'back').map(l => ({ product_id: l.product_id, name: l.name, qty: l.qty, price: l.price })),
      out: lines(w, 'out').map(l => ({ product_id: l.product_id, name: l.name, qty: l.qty, price: l.price })),
      pay: isQr(w.pay_method) ? 'promptpay' : 'cash', note: w.note || '', replaceId: w.id, prevDiff: Number(w.diff || 0), prevNo: w.swap_no };
    renderDialog(); focusNext();
  }

  async function save() {
    if (!form || saving) return;
    if (!form.back.length || !form.out.length) { toast('ใส่ของคืนและของที่เอาไปอย่างน้อยฝั่งละ 1 รายการ'); return; }
    const c = sb(); if (!c || !navigator.onLine) { toast('ต้องออนไลน์ถึงจะบันทึกได้', 3000); return; }
    saving = true;
    const btn = $('swpGo'); if (btn) { btn.disabled = true; btn.textContent = 'กำลังบันทึก…'; }
    const s = st();
    const payload = { action: 'create', client_id: 'sw-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      back_items: form.back.map(l => ({ product_id: l.product_id, qty: l.qty, price: Number(l.price || 0) })),
      out_items: form.out.map(l => ({ product_id: l.product_id, qty: l.qty, price: Number(l.price || 0) })),
      pay_method: form.pay, terminal: s?.terminal || '', note: form.note || '', ...(form.replaceId ? { replace_id: form.replaceId } : {}) };
    const { data, error } = await c.rpc('ea_swap', { p: payload });
    saving = false;
    if (error) {
      if (btn) { btn.disabled = false; btn.textContent = form.replaceId ? '✓ บันทึกการแก้ไข' : '✓ บันทึกเปลี่ยนสินค้า'; }
      toast(missing(error) ? 'ยังไม่ได้รัน SQL V19/V20 ใน Supabase' : /Invalid|Need items/i.test(error.message || '') ? 'ข้อมูลไม่ครบ หรือยังไม่ได้รัน SQL V20 (เปลี่ยนหลายรายการ)' : `บันทึกไม่สำเร็จ: ${error.message || error}`, 4500);
      return;
    }
    // สต็อกในเครื่อง: ย้อนใบเดิม (ถ้าแก้ไข) แล้วใส่ใบใหม่
    const adj = (ls, sign) => ls.forEach(l => { const p = pById(l.product_id); if (p) p.stock_qty = r3(Number(p.stock_qty || 0) + sign * Number(l.qty || 0)); });
    if (form.replaceId) {
      const old = list.find(x => x.id === form.replaceId);
      if (old && old.status !== 'cancelled') { adj(lines(old, 'back'), -1); adj(lines(old, 'out'), 1); old.status = 'cancelled'; old.replaced_by = data?.id; }
    }
    adj(form.back, 1); adj(form.out, -1);
    if (data && !list.some(w => w.id === data.id)) list.push(data);
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
    window.saveLocalState?.();
    const diff = Number(data?.diff ?? 0), delta = r2(diff - (form.replaceId ? form.prevDiff : 0));
    toast(form.replaceId
      ? `✏️ แก้ไขเป็น ${data?.swap_no || ''} แล้ว • ${delta > 0 ? `เก็บเพิ่ม ฿${money(delta)}` : delta < 0 ? `ทอนเพิ่ม ฿${money(-delta)}` : 'ไม่ต้องรับ/ทอนเพิ่ม'}`
      : `🔄 บันทึก ${data?.swap_no || ''} แล้ว • ${diff > 0 ? `รับเพิ่ม ฿${money(diff)}` : diff < 0 ? `ทอนลูกค้า ฿${money(-diff)}` : 'ไม่มีส่วนต่าง'}`, 4000);
    form = freshForm(); form.tab = 'list';
    changed();
    load();
  }
  async function cancel(id) {
    const w = list.find(x => x.id === id); if (!w) return;
    if (matches().bySwap.get(id)?.done) { toast('ใบนี้ขายของคืนไปแล้วบางส่วน ยกเลิกไม่ได้'); return; }
    const d = Number(w.diff || 0);
    if (!window.confirm(`ยกเลิก ${w.swap_no}?\n\n• สต็อกกลับเหมือนก่อนเปลี่ยน\n• ${d ? `ถือว่า${d > 0 ? 'คืนเงิน' : 'รับเงินคืน'}ส่วนต่าง ฿${money(Math.abs(d))} กับลูกค้าแล้ว (กล่องเงินจะไม่นับเงินก้อนนี้)` : 'ไม่มีเงินส่วนต่าง'}\n\nถ้าลูกค้าแค่อยากเพิ่ม/เปลี่ยนรายการ ให้กด "แก้ไข / เพิ่มรายการ" แทน`)) return;
    const c = sb(); if (!c) { toast('ต้องออนไลน์ก่อน'); return; }
    const { data, error } = await c.rpc('ea_swap', { p: { action: 'cancel', id } });
    if (error) { toast(`ยกเลิกไม่สำเร็จ: ${error.message || error}`, 4000); return; }
    if (w.status !== 'cancelled') {
      lines(w, 'back').forEach(l => { const p = pById(l.product_id); if (p) p.stock_qty = r3(Number(p.stock_qty || 0) - l.qty); });
      lines(w, 'out').forEach(l => { const p = pById(l.product_id); if (p) p.stock_qty = r3(Number(p.stock_qty || 0) + l.qty); });
    }
    Object.assign(w, data || { status: 'cancelled' });
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (_) {}
    window.saveLocalState?.();
    toast(`ยกเลิก ${w.swap_no} แล้ว`);
    changed();
  }

  // ---------- เริ่มทำงาน ----------
  window.addEventListener('ea:data-refreshed', () => { memo.key = ''; load(); });
  window.addEventListener('online', () => load());
  setTimeout(() => load(), 2500);

  Object.assign(window, {
    eaSwapOpen: open, eaSwapClose: close, eaSwapFind: find, eaSwapQty: qty, eaSwapPrice: price, eaSwapRemove: remove,
    eaSwapSet: set, eaSwapTab: tab, eaSwapNew: startNew, eaSwapEdit: edit, eaSwapSave: save, eaSwapCancel: cancel,
    eaSwapTransformItems: transformItems, eaSwapSettledOn: settledOn, eaSwapHeld: held, eaSwapCashbox: cashbox,
    eaSwapList: () => list, eaSwapLoad: load
  });
})();
