/**
 * EA Fair Sale - ยกเลิกบิล (V18)
 *
 *  - บิลที่ยกเลิก (is_cancelled) ถูกแยกออกจาก state.sales → ไม่นับในยอดขาย / กล่องเงิน / รายงาน / รูปส่งไลน์
 *    แต่ยังเก็บไว้ใน state.cancelledSales ให้ประวัติบิลแสดง "ยกเลิกแล้ว"
 *  - หน้ารายละเอียดบิล: ปุ่ม "ยกเลิกบิล" และ "ยกเลิกแล้วเปิดบิลใหม่" (ดึงรายการเดิมเข้าตะกร้าให้แก้จำนวน)
 *  - ยกเลิกผ่าน RPC ea_void_sale → คืนสต็อกทุกรายการ + บันทึกการเคลื่อนไหว
 */
(function () {
  const st = () => window.getEaAppState?.() || null;
  const sb = () => window.getEaSupabaseClient?.() || null;
  const esc = s => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? ''));
  const toast = (m, ms) => (typeof window.toast === 'function' ? window.toast(m, ms) : console.log(m));
  const money = n => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const $ = id => document.getElementById(id);
  const isCancelled = s => !!(s && (s.is_cancelled === true || s.is_cancelled === 'true' || s.status === 'cancelled'));

  // ---------- แยกบิลที่ยกเลิกออกจากยอดขาย ----------
  function splitCancelled(s) {
    s = s || st(); if (!s || !Array.isArray(s.sales)) return;
    const off = s.sales.filter(isCancelled);
    if (!Array.isArray(s.cancelledSales)) s.cancelledSales = [];
    if (!Array.isArray(s.cancelledSaleItems)) s.cancelledSaleItems = [];
    if (!off.length) return;
    const ids = new Set(off.map(x => x.id));
    s.sales = s.sales.filter(x => !ids.has(x.id));
    const byId = new Map(s.cancelledSales.map(x => [x.id, x]));
    off.forEach(x => byId.set(x.id, x));
    s.cancelledSales = [...byId.values()];
    const moved = (s.saleItems || []).filter(i => ids.has(i.sale_id));
    if (moved.length) {
      const have = new Set(s.cancelledSaleItems.map(i => i.id));
      s.cancelledSaleItems = [...s.cancelledSaleItems, ...moved.filter(i => !have.has(i.id))];
      s.saleItems = s.saleItems.filter(i => !ids.has(i.sale_id));
    }
  }

  const findSale = id => {
    const s = st(); if (!s) return null;
    return [...(s.sales || []), ...(s.cancelledSales || [])].find(x => x.id === id || x.sale_no === id) || null;
  };
  const itemsOf = sale => {
    const s = st(); if (!s || !sale) return [];
    return [...(s.saleItems || []), ...(s.cancelledSaleItems || [])].filter(i => i.sale_id === sale.id || i.sale_id === sale.sale_no);
  };
  const notSynced = sale => !!(sale?.is_pending_sync || String(sale?.id || '').startsWith('off-sale-'));

  // ---------- แถบปุ่มในหน้ารายละเอียดบิล ----------
  function decorate(sale) {
    const foot = document.querySelector('#receiptDialog .receipt-foot');
    $('saleVoidBar')?.remove();
    if (!foot || !sale) return;
    const bar = document.createElement('div');
    bar.id = 'saleVoidBar';
    bar.className = 'svd-bar';
    if (isCancelled(sale)) {
      const when = sale.cancelled_at ? new Date(sale.cancelled_at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      bar.innerHTML = `<div class="svd-cancelled">🚫 บิลนี้ยกเลิกแล้ว${when ? ` • ${esc(when)} น.` : ''}${sale.cancel_reason ? ` • ${esc(sale.cancel_reason)}` : ''}<br><small>ไม่นับในยอดขาย • คืนสต็อกแล้ว</small></div>`;
      const t = $('receiptTitle'); if (t) t.textContent = 'บิลที่ยกเลิกแล้ว';
    } else {
      bar.innerHTML = `
        <button type="button" class="svd-btn svd-reopen" onclick="eaVoidSaleOpen('${esc(sale.id)}', true)">✏️ แก้จำนวน (ยกเลิกแล้วเปิดบิลใหม่)</button>
        <button type="button" class="svd-btn svd-void" onclick="eaVoidSaleOpen('${esc(sale.id)}', false)">🚫 ยกเลิกบิล</button>`;
      const t = $('receiptTitle'); if (t) t.textContent = 'รายละเอียดบิล';
    }
    foot.prepend(bar);
    // หน้าดูบิลย้อนหลัง ไม่ใช่ "ขายสำเร็จ" → ซ่อนเครื่องหมายถูกสีเขียว
    const badge = document.querySelector('#receiptDialog .receipt-success-badge'); if (badge) badge.style.display = 'none';
  }

  // ใบเสร็จหลังขายเสร็จใหม่ ไม่ต้องมีแถบนี้
  const origShow = window.showReceiptModal;
  if (typeof origShow === 'function') {
    window.showReceiptModal = function (bill) {
      $('saleVoidBar')?.remove();
      const badge = document.querySelector('#receiptDialog .receipt-success-badge'); if (badge) badge.style.display = '';
      return origShow.apply(this, arguments);
    };
  }
  const origDetail = window.openSaleDetailModal;
  window.openSaleDetailModal = function (id) {
    const sale = findSale(id);
    if (!sale) { toast('ไม่พบข้อมูลบิลดังกล่าว'); return; }
    if (isCancelled(sale)) {
      // ให้ฟังก์ชันเดิมหาเจอ: ยืมใส่ชั่วคราว
      const s = st();
      const items = itemsOf(sale);
      s.sales = [sale, ...s.sales]; s.saleItems = [...items, ...s.saleItems];
      try { origDetail(id); } finally {
        s.sales = s.sales.filter(x => x !== sale);
        const set = new Set(items); s.saleItems = s.saleItems.filter(i => !set.has(i));
      }
    } else origDetail(id);
    decorate(sale);
  };

  // ---------- หน้ายืนยันยกเลิก ----------
  const REASONS = ['สแกน/ลงจำนวนผิด', 'เลือกสินค้าผิด', 'ราคาผิด', 'ลูกค้าเปลี่ยนใจ', 'ชำระเงินผิดช่องทาง'];
  let cur = null;
  function open(id, reopen) {
    const sale = findSale(id);
    if (!sale) { toast('ไม่พบบิล'); return; }
    if (isCancelled(sale)) { toast('บิลนี้ยกเลิกไปแล้ว'); return; }
    if (notSynced(sale)) { toast('บิลนี้ยังไม่ได้ส่งขึ้นระบบ (ออฟไลน์) • รอออนไลน์แล้วค่อยยกเลิก', 3500); return; }
    if (!sb() || st()?.isOffline || !navigator.onLine) { toast('ต้องออนไลน์ถึงจะยกเลิกบิลได้', 3000); return; }
    cur = { sale, reopen: !!reopen, reason: reopen ? REASONS[0] : '' };
    const items = itemsOf(sale);
    let dlg = $('saleVoidDialog');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'saleVoidDialog'; dlg.className = 'svd-dialog'; document.body.appendChild(dlg); }
    const td = window.todayISO ? window.todayISO() : (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date());
    const isToday = String(sale.sale_date || '').slice(0, 10) === td;
    dlg.innerHTML = `
      <div class="svd-head">
        <strong>${reopen ? '✏️ แก้จำนวน: ยกเลิกบิลเดิม แล้วเปิดบิลใหม่' : '🚫 ยกเลิกบิล'}</strong>
        <button type="button" class="svd-x" onclick="eaVoidSaleClose()" aria-label="ปิด">✕</button>
      </div>
      <div class="svd-body">
        <div class="svd-sale">
          <div><b>${esc(sale.sale_no || sale.id)}</b> • ${esc(sale.terminal_code || '')} • ${sale.payment_method === 'promptpay' ? '📱 โอน/QR' : '💵 เงินสด'}</div>
          <div class="svd-total">฿${money(sale.total_amount)}</div>
        </div>
        <table class="svd-items"><tbody>
          ${items.map(i => `<tr><td>${esc(i.product_name || 'สินค้า')}</td><td class="r">${Number(i.qty || 0).toLocaleString('th-TH')} × ${money(i.unit_price)}</td></tr>`).join('') || '<tr><td>ไม่มีรายการสินค้า</td></tr>'}
        </tbody></table>
        ${!isToday ? '<div class="svd-warn">⚠️ บิลนี้ไม่ใช่ของวันนี้ • ยอดของวันนั้นจะลดลง (ถ้าส่งรายงานไปแล้ว ต้องแจ้งฝ่ายขาย)</div>' : ''}
        ${sale.payment_method === 'promptpay' ? '<div class="svd-warn">📱 บิลนี้ลูกค้าโอนมา • ถ้ายกเลิกเพื่อคืนเงิน ต้องโอนคืนลูกค้าเอง</div>' : '<div class="svd-note">💵 ยอดเงินสดในกล่องเงินจะลดลงตามบิลนี้</div>'}
        <label class="svd-label">เหตุผล</label>
        <div class="svd-reasons">${REASONS.map(r => `<button type="button" class="${cur.reason === r ? 'on' : ''}" onclick="eaVoidSaleReason(this, '${esc(r)}')">${esc(r)}</button>`).join('')}</div>
        <input id="svdReason" class="svd-input" type="text" maxlength="200" placeholder="หรือพิมพ์เหตุผลเอง" value="${esc(cur.reason)}" oninput="eaVoidSaleReason(null, this.value)">
        <div class="svd-after">${reopen
          ? '✓ คืนสต็อกทุกรายการ • ✓ ดึงรายการเดิมเข้าตะกร้า → แก้จำนวนแล้วกดชำระเงินใหม่'
          : '✓ คืนสต็อกทุกรายการ • ✓ ไม่นับในยอดขาย • บิลยังอยู่ในประวัติ (ป้าย "ยกเลิกแล้ว")'}</div>
      </div>
      <div class="svd-foot">
        <button type="button" class="svd-btn" onclick="eaVoidSaleClose()">ไม่ยกเลิก</button>
        <button type="button" id="svdGo" class="svd-btn ${reopen ? 'svd-reopen' : 'svd-void'}" onclick="eaVoidSaleConfirm()">${reopen ? 'ยกเลิกบิล + เปิดบิลใหม่' : 'ยืนยันยกเลิกบิล'}</button>
      </div>`;
    if (!dlg.open) dlg.showModal();
  }
  function setReason(btn, v) {
    if (!cur) return;
    cur.reason = String(v || '').trim();
    if (btn) {
      document.querySelectorAll('#saleVoidDialog .svd-reasons button').forEach(b => b.classList.toggle('on', b === btn));
      const inp = $('svdReason'); if (inp) inp.value = cur.reason;
    } else document.querySelectorAll('#saleVoidDialog .svd-reasons button').forEach(b => b.classList.toggle('on', b.textContent === cur.reason));
  }
  function close() { const d = $('saleVoidDialog'); if (d?.open) d.close(); }

  async function confirm() {
    if (!cur) return;
    const { sale, reopen } = cur;
    const reason = (cur.reason || $('svdReason')?.value || '').trim();
    if (!reason) { toast('ใส่เหตุผลก่อนนะคะ'); $('svdReason')?.focus(); return; }
    const c = sb(); if (!c) { toast('ต้องออนไลน์ถึงจะยกเลิกบิลได้'); return; }
    const btn = $('svdGo'); if (btn) { btn.disabled = true; btn.textContent = 'กำลังยกเลิก…'; }
    const s = st();
    const { data, error } = await c.rpc('ea_void_sale', { p_sale_id: sale.id, p_reason: reason, p_terminal: s?.terminal || '' });
    if (error) {
      if (btn) { btn.disabled = false; btn.textContent = reopen ? 'ยกเลิกบิล + เปิดบิลใหม่' : 'ยืนยันยกเลิกบิล'; }
      const missing = /ea_void_sale|PGRST202|42883|does not exist|schema cache/i.test(`${error.code || ''} ${error.message || ''}`);
      toast(missing ? 'ยังไม่ได้รัน SQL V18 ใน Supabase' : `ยกเลิกไม่สำเร็จ: ${error.message || error}`, 4000);
      return;
    }
    // อัปเดตในเครื่องทันที
    const items = itemsOf(sale);
    if (!data?.already_cancelled) {
      const byPid = {};
      items.forEach(i => { if (i.product_id) byPid[i.product_id] = (byPid[i.product_id] || 0) + Number(i.qty || 0); });
      (s.products || []).forEach(p => { if (byPid[p.id]) p.stock_qty = Number(p.stock_qty || 0) + byPid[p.id]; });
    }
    Object.assign(sale, { is_cancelled: true, cancelled_at: new Date().toISOString(), cancel_reason: reason, cancelled_by: s?.terminal || '' });
    splitCancelled(s);
    window.saveLocalState?.();
    close();
    const rd = $('receiptDialog'); if (rd?.open) rd.close();
    cur = null;

    if (reopen) {
      if ((s.cart || []).length && !window.confirm('ในตะกร้ามีสินค้าค้างอยู่ • ล้างตะกร้าแล้วใส่รายการจากบิลเดิมแทน?')) {
        toast('🚫 ยกเลิกบิลแล้ว • ตะกร้าเดิมยังอยู่ (ยังไม่ได้ดึงรายการบิลเดิม)', 3500);
      } else {
        s.cart = items.map(i => {
          const p = (s.products || []).find(x => x.id === i.product_id) || {};
          const price = Number(i.unit_price || 0), orig = Number(p.sale_price ?? price);
          return {
            product_id: i.product_id, name: p.product_name || i.product_name, barcode: p.barcode || '', unit: p.unit || i.unit || 'ชิ้น',
            qty: Number(i.qty || 1), unit_price: price, original_price: Math.max(orig, price), stock: Number(p.stock_qty || 0),
            discount_note: '', is_discounted: price < orig, ...(i.price_note ? { price_note: i.price_note } : {}),
            ...(Array.isArray(i.weights) && i.weights.length ? { weights: i.weights } : {})
          };
        });
        if (Number(sale.discount_amount || 0) > 0) {
          s.billDiscount = { type: 'baht', value: Number(sale.discount_amount), note: 'ส่วนลดจากบิลเดิม' };
          window.saveBillDiscountLocal?.();
        }
        window.saveCartLocal?.();
        window.go?.('sale');
        toast('✏️ ยกเลิกบิลเดิมแล้ว • แก้จำนวนในตะกร้า แล้วกดชำระเงินใหม่', 4000);
        return;
      }
    } else {
      toast(`🚫 ยกเลิกบิล ${sale.sale_no || ''} แล้ว • คืนสต็อกเรียบร้อย`, 3500);
    }
    try { window.render?.(); } catch (_) {}
    window.dispatchEvent(new Event('ea:data-refreshed'));
  }

  window.eaSplitCancelled = splitCancelled;
  window.eaFindSaleAny = findSale;
  window.eaSaleItemsAny = itemsOf;
  Object.assign(window, { eaVoidSaleOpen: open, eaVoidSaleReason: setReason, eaVoidSaleClose: close, eaVoidSaleConfirm: confirm });
  splitCancelled();
})();
