/**
 * EA Fair Sale - รายงานสรุปผู้บริหาร (Executive Report)
 *
 * ใช้ช่วงวันที่เดียวกับหน้า Dashboard สรุปภาพรวม
 *   - PDF : เปิดหน้ารายงาน A4 พร้อมกราฟ (SVG) → พิมพ์ / บันทึกเป็น PDF
 *   - Excel (.xlsx) : 5 ชีต พร้อมกราฟ Excel จริง (แก้/ขยายกราฟใน Excel ได้)
 * Uses globals (app.js): state, getDashboardAllDateRange, getDashboardAllFilteredSales, initDashboardAllFilter,
 *   salePay, productById, money, escapeHtml, todayISO, toast
 */
(function () {
  const esc = s => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const money = n => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const int = n => Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
  const r2 = n => Math.round(Number(n || 0) * 100) / 100;
  const TH_M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const thDate = iso => { const p = String(iso || '').split('-'); return p.length === 3 ? `${Number(p[2])} ${TH_M[Number(p[1]) - 1]} ${Number(p[0]) + 543}` : String(iso || '-'); };
  const thShort = iso => { const p = String(iso || '').split('-'); return p.length === 3 ? `${Number(p[2])} ${TH_M[Number(p[1]) - 1]}` : String(iso || '-'); };
  const today = () => (typeof todayISO === 'function' ? todayISO() : new Date().toISOString().slice(0, 10));
  const pay = s => (typeof salePay === 'function' ? salePay(s) : (s.payment_method === 'cash' || !s.payment_method ? { cash: Number(s.total_amount || 0), qr: 0 } : { cash: 0, qr: Number(s.total_amount || 0) }));

  // หมวดสินค้าสำหรับตารางรายสินค้า: ใช้หมวดที่ตั้งไว้ ถ้าไม่ได้ตั้ง (ทั่วไป) แยกจากชื่อสินค้า
  const GROUPS = [
    ['อุปกรณ์การเกษตร', /ตาข่ายแข็ง|หมุด|ถาดเพาะ|บัวรดน้ำ|แกลลอน|กระถาง|ถุงเพาะ|กรรไกร|จอบ|เสียม/],
    ['ตาข่ายกรองแสง', /ตาข่ายกรองแสง|^\s*\d+\s*%/],
    ['ผ้าปูกันหญ้า', /ผ้าปูกันหญ้า|กันหญ้า/],
    ['พลาสติกปูบ่อ', /ปูบ่อ/],
    ['กรีนเฮ้าส์', /กรีนเฮ้าส์|กรีนเฮาส์|พลาสติก/],
    ['ถุงขยะ', /ถุงขยะ/],
    ['สายยาง', /สายยาง/],
    ['เทปน้ำหยด / น้ำพุ่ง', /เทป/],
    ['ท่อ LDPE', /ท่อ|สปริงเกอร์|ข้อต่อ|วาล์ว|น้ำหยด|น้ำพุ่ง/]
  ];
  function groupOf(p, name) {
    if (typeof window.eaProductGroup === 'function') return window.eaProductGroup(p, name);
    const c = String(p?.category || '').trim();
    if (c && !/^(สินค้า)?ทั่วไป$/.test(c)) return c;
    const n = String(name || p?.product_name || '');
    const g = GROUPS.find(([, re]) => re.test(n));
    return g ? g[0] : 'อื่นๆ';
  }

  // =========================================================
  // ข้อมูล (ตรงกับหน้า Dashboard)
  // =========================================================
  function buildData() {
    try { if (typeof initDashboardAllFilter === 'function') initDashboardAllFilter(); } catch (_) {}
    const range = getDashboardAllDateRange();
    // ยอดขายรายวัน = ยอด "รวมทั้งหมด" ในรายงานสรุปยอดขายรายวัน (A4) ของวันนั้น
    //   (รายการสินค้าในบิล + ใบจองที่ลูกค้ามารับ + เปลี่ยนสินค้า • ไม่รวมตารางคืนสินค้า)
    const salesAll = getDashboardAllFilteredSales();
    const dates = new Set(salesAll.map(s => s.sale_date).filter(Boolean));
    if (typeof window.eaReservationSaleRows === 'function' && range.start && range.end) {
      const d0 = new Date(range.start + 'T00:00:00'), d1 = new Date(range.end + 'T00:00:00');
      for (let d = new Date(d0), n = 0; d <= d1 && n < 400; d.setDate(d.getDate() + 1), n++) {
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        try { if ((window.eaReservationSaleRows(iso) || []).length) dates.add(iso); } catch (_) {}
      }
    }
    const isDamaged = i => /ชำรุด/.test(String(i.price_note || '')) && !Number(i.line_total);
    const prod = {}, cat = {};
    let total = 0, units = 0, bills = 0, cash = 0, qr = 0, cashBills = 0, qrBills = 0, splitBills = 0, billDisc = 0, itemDisc = 0;
    const days = [...dates].sort().map(iso => {
      const x = window.eaDayReportData(iso);
      const lines = x.items.filter(i => !i._refund);
      const dayTotal = lines.reduce((a, i) => a + (Number(i.line_total ?? (Number(i.unit_price || 0) * Number(i.qty || 0))) || 0), 0);
      total += dayTotal; bills += x.bills; billDisc += x.billDisc;
      x.sales.forEach(s0 => { const p = pay(s0); cash += p.cash; qr += p.qr; if (p.cash > 0 && p.qr > 0) splitBills++; else if (p.qr > 0) qrBills++; else cashBills++; });
      lines.forEach(i => {
        if (isDamaged(i)) return;
        const o = Number(i.original_price) || Number(i.unit_price) || 0, u = Number(i.unit_price) || 0;
        if (o > u) itemDisc += (o - u) * Number(i.qty || 0);
        const p = (i.product_id && typeof productById === 'function' ? productById(i.product_id) : null) || (state.products || []).find(z => z.product_name === i.product_name);
        const line = Number(i.line_total ?? (Number(i.unit_price || 0) * Number(i.qty || 0))) || 0;
        units += Number(i.qty || 0);
        const key = p?.product_name || i.product_name || 'ไม่ระบุ';
        const pr = prod[key] || (prod[key] = { name: key, code: p?.product_code || '', unit: p?.unit || i.unit || 'ชิ้น', group: groupOf(p, key), qty: 0, total: 0 });
        pr.qty += Number(i.qty || 0); pr.total += line;
        const c = p?.category || 'สินค้าทั่วไป';
        const cc = cat[c] || (cat[c] = { name: c, qty: 0, total: 0 });
        cc.qty += Number(i.qty || 0); cc.total += line;
      });
      return { date: iso, total: dayTotal, bills: x.bills };
    }).filter(d => d.total || d.bills);
    const disc = billDisc + itemDisc;
    const products = Object.values(prod).filter(p => p.qty || p.total).sort((a, b) => b.total - a.total);
    const categories = Object.values(cat).filter(c => c.qty || c.total).sort((a, b) => b.total - a.total);
    const gmap = {};
    products.forEach(p => { const g = gmap[p.group] || (gmap[p.group] = { name: p.group, qty: 0, total: 0, items: [] }); g.items.push(p); g.qty += p.qty; g.total += p.total; });
    const groups = Object.values(gmap).sort((a, b) => (a.name === 'อื่นๆ') - (b.name === 'อื่นๆ') || b.total - a.total);
    const peak = days.reduce((m, d) => (!m || d.total > m.total ? d : m), null);
    const low = days.reduce((m, d) => (!m || d.total < m.total ? d : m), null);
    const label = range.start === range.end ? `วันที่ ${thDate(range.start)}` : `${thDate(range.start)} ถึง ${thDate(range.end)}`;
    return {
      range, label, total, gross: total + disc, disc, bills, avg: bills ? total / bills : 0, units,
      refundTotal: 0, refundN: 0, other: 0, swap: 0,
      activeDays: days.length, dailyAvg: days.length ? total / days.length : 0,
      cash, qr, cashBills, qrBills, splitBills, days, products, groups, categories, terminals: [], peak, low,
      shop: (state.settings && (state.settings.shopName || state.settings.storeName)) || 'EA Fair Sale'
    };
  }

  // =========================================================
  // กราฟ SVG (สำหรับ PDF)
  // =========================================================
  const C = { blue: '#0ea5e9', orange: '#f59e0b', green: '#10b981', purple: '#8b5cf6', red: '#ef4444', gray: '#94a3b8', ink: '#0f172a', grid: '#e2e8f0' };
  const PAL = ['#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#14b8a6', '#ec4899', '#64748b', '#84cc16', '#f97316'];
  const kfmt = v => (Math.abs(v) >= 1000 ? `${r2(v / 1000).toLocaleString('th-TH', { maximumFractionDigits: 1 })}k` : int(Math.round(v)));
  function niceMax(v) { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); const f = v / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e; }

  function colChart({ labels, series, stacked = false, avg = null, highlightMax = false, w = 760, h = 260 }) {
    const L = 54, R = 12, T = 22, B = 38, pw = w - L - R, ph = h - T - B, n = labels.length || 1;
    const tops = labels.map((_, i) => stacked ? series.reduce((a, s) => a + Math.max(0, s.values[i] || 0), 0) : Math.max(...series.map(s => s.values[i] || 0)));
    const max = niceMax(Math.max(...tops, avg || 0) * 1.12);
    const y = v => T + ph - (v / max) * ph;
    const slot = pw / n, groupW = Math.min(slot * 0.72, 70), barW = stacked ? groupW : groupW / series.length;
    let g = '';
    for (let k = 0; k <= 4; k++) { const v = max * k / 4, yy = y(v); g += `<line x1="${L}" y1="${yy}" x2="${w - R}" y2="${yy}" stroke="${C.grid}"/><text x="${L - 6}" y="${yy + 4}" font-size="10" text-anchor="end" fill="#64748b">${kfmt(v)}</text>`; }
    const peakI = highlightMax ? tops.indexOf(Math.max(...tops)) : -1;
    labels.forEach((lb, i) => {
      const x0 = L + slot * i + (slot - groupW) / 2;
      let acc = 0;
      series.forEach((s, si) => {
        const v = Math.max(0, s.values[i] || 0);
        const bx = stacked ? x0 : x0 + si * barW, by = stacked ? y(acc + v) : y(v), bh = stacked ? y(acc) - y(acc + v) : (T + ph - y(v));
        const col = (i === peakI && series.length === 1) ? C.orange : s.color;
        if (bh > 0) g += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1, barW - (stacked ? 0 : 2)).toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}"/>`;
        acc += v;
      });
      const top = tops[i];
      if (top > 0) g += `<text x="${(x0 + groupW / 2).toFixed(1)}" y="${(y(top) - 4).toFixed(1)}" font-size="9.5" text-anchor="middle" font-weight="700" fill="${i === peakI ? '#b45309' : '#334155'}">${kfmt(top)}</text>`;
      g += `<text x="${(L + slot * i + slot / 2).toFixed(1)}" y="${h - B + 15}" font-size="10" text-anchor="middle" fill="#334155">${esc(lb)}</text>`;
    });
    if (avg) g += `<line x1="${L}" y1="${y(avg)}" x2="${w - R}" y2="${y(avg)}" stroke="${C.orange}" stroke-dasharray="5 4" stroke-width="1.5"/><text x="${w - R}" y="${y(avg) - 4}" font-size="10" text-anchor="end" fill="#b45309" font-weight="700">เฉลี่ย ${kfmt(avg)}/วัน</text>`;
    const leg = series.length > 1 ? series.map((s, i) => `<rect x="${L + i * 110}" y="${h - 14}" width="10" height="10" fill="${s.color}"/><text x="${L + i * 110 + 14}" y="${h - 5}" font-size="10.5" fill="#334155">${esc(s.name)}</text>`).join('') : '';
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Sarabun, Prompt, Tahoma, sans-serif"><line x1="${L}" y1="${T + ph}" x2="${w - R}" y2="${T + ph}" stroke="#94a3b8"/>${g}${leg}</svg>`;
  }
  function barList(items, { w = 760, color = C.blue, valueFmt = v => '฿' + money(v), sub = null, rowH = 24 } = {}) {
    const L = 250, R = 200, h = items.length * rowH + 6, max = Math.max(...items.map(x => x.v), 1);
    const g = items.map((x, i) => {
      const yy = 3 + i * rowH, bw = Math.max(2, (w - L - R) * x.v / max);
      return `<text x="${L - 8}" y="${yy + 16}" font-size="11" text-anchor="end" fill="#0f172a">${esc(String(x.label).length > 38 ? String(x.label).slice(0, 37) + '…' : x.label)}</text>
        <rect x="${L}" y="${yy + 4}" width="${bw.toFixed(1)}" height="${rowH - 8}" fill="${x.color || color}"/>
        <text x="${(L + bw + 6).toFixed(1)}" y="${yy + 16}" font-size="10.5" font-weight="700" fill="#334155">${esc(valueFmt(x.v))}${sub ? ` <tspan fill="#64748b" font-weight="400">${esc(sub(x))}</tspan>` : ''}</text>`;
    }).join('');
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Sarabun, Prompt, Tahoma, sans-serif">${g}</svg>`;
  }
  function donut(parts, { size = 200, center = '' } = {}) {
    const tot = parts.reduce((a, p) => a + p.v, 0) || 1, cx = size / 2, cy = size / 2, r = size / 2 - 6, ri = r * 0.6;
    let a0 = -Math.PI / 2, g = '';
    parts.forEach(p => {
      if (p.v <= 0) return;
      const a1 = a0 + (p.v / tot) * Math.PI * 2 - (p.v >= tot ? 0.0001 : 0), big = a1 - a0 > Math.PI ? 1 : 0;
      const P = (rr, a) => `${(cx + rr * Math.cos(a)).toFixed(2)} ${(cy + rr * Math.sin(a)).toFixed(2)}`;
      g += `<path d="M ${P(r, a0)} A ${r} ${r} 0 ${big} 1 ${P(r, a1)} L ${P(ri, a1)} A ${ri} ${ri} 0 ${big} 0 ${P(ri, a0)} Z" fill="${p.color}"/>`;
      a0 = a1;
    });
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg" font-family="Sarabun, Prompt, Tahoma, sans-serif">${g}<text x="${cx}" y="${cy + 5}" font-size="13" font-weight="800" text-anchor="middle" fill="#0f172a">${esc(center)}</text></svg>`;
  }

  // =========================================================
  // PDF (หน้าพิมพ์ A4)
  // =========================================================
  function openPdf() {
    const win = window.open('', '_blank');
    if (!win) { window.toast?.('⚠️ เบราว์เซอร์บล็อก Pop-up กรุณาอนุญาตให้เปิดหน้าต่างใหม่'); return; }
    const D = buildData();
    const now = new Date();
    const printed = `${thDate(today())} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')} น.`;
    const pct = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : '0%');
    const top10 = D.products.slice(0, 10);
    const dayLabels = D.days.map(d => thShort(d.date));
    const html = `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>รายงานสรุปผู้บริหาร ${esc(D.label)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; background: #e2e8f0; color: #0f172a; font-family: 'Sarabun', 'Prompt', Tahoma, sans-serif; font-size: 11px; }
  .bar { max-width: 900px; margin: 0 auto 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; background: #0f172a; color: #fff; padding: 10px 14px; }
  .bar button { border: 0; padding: 8px 16px; font: inherit; font-weight: 800; cursor: pointer; background: #0284c7; color: #fff; }
  .bar button.g { background: #16a34a; }
  .sheet { max-width: 900px; margin: 0 auto; background: #fff; padding: 24px 28px; }
  .head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 4px solid #0f172a; padding-bottom: 10px; }
  h1 { margin: 0; font-size: 18px; } .head small { color: #475569; font-size: 11.5px; } .head .r { text-align: right; font-size: 10.5px; color: #334155; }
  h2 { font-size: 13px; margin: 16px 0 6px; padding-left: 8px; border-left: 4px solid #0ea5e9; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 14px; }
  .kpi { border: 1px solid #cbd5e1; border-top: 4px solid #0ea5e9; padding: 8px 10px; }
  .kpi span { display: block; font-size: 10px; font-weight: 800; color: #475569; } .kpi b { display: block; font-size: 15.5px; margin: 2px 0; } .kpi em { font-style: normal; font-size: 10px; color: #475569; }
  .kpi.o { border-top-color: #f59e0b; } .kpi.g { border-top-color: #10b981; } .kpi.p { border-top-color: #8b5cf6; } .kpi.c { border-top-color: #06b6d4; }
  .hl { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }
  .hl div { background: #f8fafc; border: 1px solid #e2e8f0; padding: 6px 9px; font-size: 10.5px; } .hl b { font-size: 11.5px; }
  .row2 { display: grid; grid-template-columns: 160px 1fr; gap: 16px; align-items: center; }
  .legend div { display: flex; align-items: center; gap: 8px; margin: 5px 0; font-size: 11.5px; } .legend i { width: 12px; height: 12px; display: inline-block; }
  table { width: 100%; border-collapse: collapse; margin-top: 4px; } th, td { border: 1px solid #cbd5e1; padding: 3px 6px; }
  th { background: #0f172a; color: #fff; font-size: 10.5px; text-align: left; } .r { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  tbody tr:nth-child(even) td { background: #f8fafc; } tfoot td { font-weight: 800; background: #f1f5f9; } tr.pk td { background: #fef3c7 !important; }
  .chart { border: 1px solid #e2e8f0; padding: 8px; }
  table.daytbl { width: 60%; margin: 4px auto 0; } table.daytbl th, table.daytbl td { text-align: center; padding: 3px 10px; font-variant-numeric: tabular-nums; } table.daytbl td:first-child, table.daytbl th:first-child { width: 50%; }
  table.grptbl tr.gh td { background: #e0f2fe !important; font-weight: 800; color: #0c4a6e; padding-top: 5px; } table.grptbl tr.gh small { font-weight: 400; color: #475569; }
  table.grptbl tr.gs td { background: #f1f5f9 !important; font-weight: 800; border-bottom: 2px solid #94a3b8; } table.grptbl tbody { page-break-inside: auto; } table.grptbl tr.gh { page-break-after: avoid; }
  .note { margin-top: 12px; font-size: 9.5px; color: #64748b; }
  .pb { page-break-before: always; }
  .blk { page-break-inside: avoid; break-inside: avoid; }
  h2 { page-break-after: avoid; break-after: avoid; }
  @media print { body { background: #fff; padding: 0; } .bar { display: none; } .sheet { max-width: none; padding: 0; } tr, .chart, .kpis, .row2 { page-break-inside: avoid; } thead { display: table-header-group; } tfoot { display: table-row-group; } }
</style></head><body>
<div class="bar"><span>รายงานสรุปผู้บริหาร • ${esc(D.label)}</span><span><button class="g" onclick="window.opener && window.opener.eaExecReportExcel && window.opener.eaExecReportExcel()">⬇️ Excel พร้อมกราฟ</button> <button onclick="window.print()">🖨️ พิมพ์ / บันทึก PDF</button></span></div>
<div class="sheet">
  <div class="head"><div><h1>รายงานสรุปผลการขาย</h1><small>${esc(D.shop)} • ${esc(D.label)}</small></div><div class="r">พิมพ์เมื่อ ${printed}</div></div>

  <div class="kpis">
    <div class="kpi"><span>ยอดขายสุทธิ</span><b>฿${money(D.total)}</b><em>${int(D.bills)} บิล • เฉลี่ย ฿${money(D.avg)}/บิล</em></div>
    <div class="kpi o"><span>ยอดก่อนลด / ส่วนลด</span><b>฿${money(D.gross)}</b><em>ส่วนลดรวม ฿${money(D.disc)}</em></div>
    <div class="kpi g"><span>สินค้าที่ขายได้</span><b>${int(D.units)} หน่วย</b><em>${D.products.length} รายการสินค้า</em></div>
    <div class="kpi p"><span>วันขาย / เฉลี่ยต่อวัน</span><b>${D.activeDays} วัน</b><em>เฉลี่ย ฿${money(D.dailyAvg)}/วัน</em></div>
  </div>
  <div class="hl">
    <div>🏆 วันขายดีสุด<br><b>${D.peak ? `${thDate(D.peak.date)} • ฿${money(D.peak.total)}` : '-'}</b></div>
    <div>📉 วันขายน้อยสุด<br><b>${D.low ? `${thDate(D.low.date)} • ฿${money(D.low.total)}` : '-'}</b></div>
    <div>⭐ สินค้าขายดีอันดับ 1<br><b>${D.products[0] ? `${esc(D.products[0].name)} • ฿${money(D.products[0].total)}` : '-'}</b></div>
  </div>

  <div class="blk"><h2>1) ยอดขายรายวัน</h2>
  <div class="chart">${D.days.length ? colChart({ labels: dayLabels, series: [{ name: 'ยอดขาย', color: C.blue, values: D.days.map(d => d.total) }], avg: D.dailyAvg, highlightMax: true, h: 215 }) : '<p>ไม่มีข้อมูล</p>'}</div></div>

  <div class="blk"><h2>2) ช่องทางชำระเงิน (ตามบิลขาย)</h2>
  <div class="row2">
    <div>${donut([{ v: D.cash, color: C.green }, { v: D.qr, color: C.purple }], { center: `฿${kfmt(D.total)}`, size: 140 })}</div>
    <div>
      <div class="legend">
        <div><i style="background:${C.green}"></i> เงินสด <b>฿${money(D.cash)}</b> (${pct(D.cash, D.cash + D.qr)}) • ${D.cashBills} บิล</div>
        <div><i style="background:${C.purple}"></i> โอน / QR PromptPay <b>฿${money(D.qr)}</b> (${pct(D.qr, D.cash + D.qr)}) • ${D.qrBills} บิล</div>
        ${D.splitBills ? `<div><i style="background:#cbd5e1"></i> แบ่งจ่าย (สด + โอน) ${D.splitBills} บิล (รวมอยู่ในยอดด้านบนแล้ว)</div>` : ''}
      </div>
    </div>
  </div></div>

  <div class="blk"><h2>3) สินค้าขายดี 10 อันดับ (ตามยอดเงิน)</h2>
  <div class="chart">${top10.length ? barList(top10.map((p, i) => ({ label: `${i + 1}. ${p.name}`, v: p.total, qty: p.qty, unit: p.unit, color: i === 0 ? C.orange : C.blue })), { sub: x => `(${int(x.qty)} ${x.unit})`, rowH: 21 }) : '<p>ไม่มีข้อมูล</p>'}</div></div>

  ${D.categories.length > 1 ? `<div class="blk pb"><h2>4) ยอดขายตามหมวดหมู่</h2><div class="chart">${barList(D.categories.map((c, i) => ({ label: c.name, v: c.total, qty: c.qty, color: PAL[i % PAL.length] })), { sub: x => `(${int(x.qty)} หน่วย • ${pct(x.v, D.total)})` })}</div></div>` : ''}

  <div class="blk ${D.categories.length > 1 ? '' : 'pb'}"><h2>${D.categories.length > 1 ? '5' : '4'}) ตารางสรุปรายวัน</h2>
  <table class="daytbl"><thead><tr><th>วันที่</th><th>ยอดขาย (บาท)</th></tr></thead>
  <tbody>${D.days.map(d => `<tr class="${D.peak && d.date === D.peak.date ? 'pk' : ''}"><td>${thDate(d.date)}</td><td><b>${money(d.total)}</b></td></tr>`).join('')}</tbody>
  <tfoot><tr><td>รวม ${D.activeDays} วัน</td><td>${money(D.total)}</td></tr></tfoot></table></div>

  <h2>${D.categories.length > 1 ? '6' : '5'}) ยอดขายรายสินค้า แยกตามหมวด (${D.groups.length} หมวด • ${D.products.length} รายการ)</h2>
  <div class="chart blk" style="margin-bottom:8px">${barList(D.groups.map((g, i) => ({ label: g.name, v: g.total, n: g.items.length, color: PAL[i % PAL.length] })), { sub: x => `(${pct(x.v, D.total)} • ${x.n} รายการ)` })}</div>
  <table class="grptbl"><thead><tr><th class="r">#</th><th>สินค้า</th><th class="r">จำนวน</th><th>หน่วย</th><th class="r">ยอดขาย</th><th class="r">สัดส่วน</th></tr></thead>
  ${D.groups.map(g => `<tbody>
    <tr class="gh"><td colspan="6">${esc(g.name)} <small>(${g.items.length} รายการ)</small></td></tr>
    ${g.items.map((p, i) => `<tr><td class="r">${i + 1}</td><td>${esc(p.name)}</td><td class="r">${int(p.qty)}</td><td>${esc(p.unit)}</td><td class="r">${money(p.total)}</td><td class="r">${pct(p.total, D.total)}</td></tr>`).join('')}
    <tr class="gs"><td></td><td>รวม ${esc(g.name)}</td><td class="r"></td><td></td><td class="r">${money(g.total)}</td><td class="r">${pct(g.total, D.total)}</td></tr>
  </tbody>`).join('')}
  <tfoot><tr><td></td><td>รวมทั้งหมด</td><td class="r"></td><td></td><td class="r">${money(D.products.reduce((a, p) => a + p.total, 0))}</td><td class="r">100%</td></tr></tfoot></table>

  <div class="note">ยอดขายรายวันตรงกับยอด "รวมทั้งหมด" ในรายงานสรุปยอดขายรายวันของแต่ละวัน • ข้อมูลตามช่วงวันที่ที่เลือกในหน้า Dashboard • ไม่รวมบิลที่ยกเลิก • ยอดเงินสด/โอนแยกตามการชำระจริง (บิลแบ่งจ่ายแยกให้ทั้ง 2 ช่อง)</div>
</div></body></html>`;
    win.document.open(); win.document.write(html); win.document.close();
  }

  // =========================================================
  // Excel (.xlsx) พร้อมกราฟ — เขียนไฟล์เอง (ไม่ต้องใช้ไลบรารี)
  // =========================================================
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(files) {
    const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
    const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    files.forEach(f => {
      const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
      const lh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)]);
      parts.push(lh, name, data);
      cen.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), name);
      off += lh.length + name.length + data.length;
    });
    const cenSize = cen.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cenSize), ...u32(off), ...u16(0)]);
    return new Blob([...parts, ...cen, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  const X = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colL = n => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  // style ids: 0 ปกติ • 1 หัวตาราง • 2 เงิน • 3 จำนวน • 4 หัวเรื่อง • 5 รวม(เงิน) • 6 รวม(ข้อความ) • 7 % • 8 รวม(จำนวน) • 9 หัวเรื่องรอง
  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0.##"/><numFmt numFmtId="166" formatCode="0.0%"/></numFmts>
<fonts count="5"><font><sz val="11"/><name val="Tahoma"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Tahoma"/></font><font><b/><sz val="15"/><name val="Tahoma"/></font><font><b/><sz val="11"/><name val="Tahoma"/></font><font><sz val="10"/><color rgb="FF64748B"/><name val="Tahoma"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1"/>
<xf numFmtId="164" fontId="3" fillId="3" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="3" fillId="3" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  // rows: array ของแถว • แต่ละช่อง: {v, s} หรือ null
  function sheetXml(rows, widths, hasDrawing) {
    const sd = rows.map((r, ri) => {
      if (!r) return `<row r="${ri + 1}"/>`;
      const cells = r.map((c, ci) => {
        if (c === null || c === undefined) return '';
        const ref = `${colL(ci)}${ri + 1}`, s = c.s || 0;
        if (typeof c.v === 'number' && isFinite(c.v)) return `<c r="${ref}" s="${s}"><v>${r2(c.v)}</v></c>`;
        if (c.f) return `<c r="${ref}" s="${s}"><f>${X(c.f)}</f></c>`;
        return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${X(c.v)}</t></is></c>`;
      }).join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${sd}</sheetData>
<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
${hasDrawing ? '<drawing r:id="rId1"/>' : ''}
</worksheet>`;
  }
  const NS_C = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const title = t => `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="th-TH" sz="1200" b="1"/><a:t>${X(t)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const strRef = (f, vals) => `<c:strRef><c:f>${X(f)}</c:f><c:strCache><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${X(v)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
  const numRef = (f, vals) => `<c:numRef><c:f>${X(f)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${r2(v)}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`;
  const fill = hex => `<c:spPr><a:solidFill><a:srgbClr val="${hex.replace('#', '')}"/></a:solidFill></c:spPr>`;
  // series: [{ name, nameRef, color, catRef, cats, valRef, vals }]
  function barChartXml({ t, series, dir = 'col', stacked = false, labels = true, reverse = false }) {
    const ser = series.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${strRef(s.nameRef, [s.name])}</c:tx>${fill(s.color)}<c:invertIfNegative val="0"/>
      ${labels ? `<c:dLbls><c:numFmt formatCode="#,##0" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="800"/></a:pPr><a:endParaRPr lang="th-TH"/></a:p></c:txPr><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>` : ''}
      <c:cat>${strRef(s.catRef, s.cats)}</c:cat><c:val>${numRef(s.valRef, s.vals)}</c:val></c:ser>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace ${NS_C}><c:roundedCorners val="0"/><c:chart>${title(t)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>
<c:barChart><c:barDir val="${dir}"/><c:grouping val="${stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${ser}<c:gapWidth val="60"/>${stacked ? '<c:overlap val="100"/>' : ''}<c:axId val="500001"/><c:axId val="500002"/></c:barChart>
<c:catAx><c:axId val="500001"/><c:scaling><c:orientation val="${reverse ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${dir === 'col' ? 'b' : 'l'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="500002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>
<c:valAx><c:axId val="500002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${dir === 'col' ? 'l' : 'b'}"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="500001"/><c:crosses val="${reverse ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>
</c:plotArea>${series.length > 1 ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
  }
  function pieChartXml({ t, nameRef, name, catRef, cats, valRef, vals, colors }) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace ${NS_C}><c:roundedCorners val="0"/><c:chart>${title(t)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>
<c:doughnutChart><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx>${strRef(nameRef, [name])}</c:tx>
${cats.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/>${fill(colors[i % colors.length])}</c:dPt>`).join('')}
<c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000" b="1"/></a:pPr><a:endParaRPr lang="th-TH"/></a:p></c:txPr><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/><c:showLeaderLines val="0"/></c:dLbls>
<c:cat>${strRef(catRef, cats)}</c:cat><c:val>${numRef(valRef, vals)}</c:val></c:ser><c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>
</c:plotArea><c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
  }
  // anchors: [{ col, row, cols, rows }] (0-based)
  function drawingXml(anchors) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
${anchors.map((a, i) => `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${a.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${a.col + a.cols}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.row + a.rows}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`).join('')}
</xdr:wsDr>`;
  }
  const rels = list => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((r, i) => `<Relationship Id="rId${i + 1}" Type="${r.type}" Target="${r.target}"/>`).join('')}</Relationships>`;
  const REL = { sheet: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet', styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', drawing: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing', chart: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart' };

  // sheets: [{ name, rows, widths, charts: [{ xml, anchor }] }]
  function buildXlsx(sheets) {
    const files = [];
    let chartN = 0, drawN = 0;
    const ct = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>', '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
    sheets.forEach((sh, si) => {
      const n = si + 1;
      ct.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
      const has = sh.charts && sh.charts.length;
      files.push({ name: `xl/worksheets/sheet${n}.xml`, data: sheetXml(sh.rows, sh.widths, has) });
      if (has) {
        drawN++;
        files.push({ name: `xl/worksheets/_rels/sheet${n}.xml.rels`, data: rels([{ type: REL.drawing, target: `../drawings/drawing${drawN}.xml` }]) });
        ct.push(`<Override PartName="/xl/drawings/drawing${drawN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
        const crel = [];
        sh.charts.forEach(ch => {
          chartN++;
          files.push({ name: `xl/charts/chart${chartN}.xml`, data: ch.xml });
          ct.push(`<Override PartName="/xl/charts/chart${chartN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
          crel.push({ type: REL.chart, target: `../charts/chart${chartN}.xml` });
        });
        files.push({ name: `xl/drawings/drawing${drawN}.xml`, data: drawingXml(sh.charts.map(c => c.anchor)) });
        files.push({ name: `xl/drawings/_rels/drawing${drawN}.xml.rels`, data: rels(crel) });
      }
    });
    files.unshift(
      { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${ct.join('')}</Types>` },
      { name: '_rels/.rels', data: rels([{ type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument', target: 'xl/workbook.xml' }]) },
      { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${X(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: rels([...sheets.map((_, i) => ({ type: REL.sheet, target: `worksheets/sheet${i + 1}.xml` })), { type: REL.styles, target: 'styles.xml' }]) },
      { name: 'xl/styles.xml', data: STYLES }
    );
    return zip(files);
  }

  function buildWorkbook(D) {
    const T = (v, s = 0) => ({ v, s }), N = (v, s = 2) => ({ v: Number(v || 0), s }), Q = v => ({ v: Number(v || 0), s: 3 });
    const pc = (a, b) => ({ v: b ? a / b : 0, s: 7 });
    // ---- ชีต 1: สรุปภาพรวม
    const s1 = [
      [T('รายงานสรุปผลการขาย', 4)],
      [T(`${D.shop} • ${D.label} • พิมพ์ ${thDate(today())}`, 9)],
      null,
      [T('ตัวชี้วัด', 1), T('ค่า', 1), T('หมายเหตุ', 1)],
      [T('ยอดขายสุทธิ (บาท)'), N(D.total), T(`${D.bills} บิล`)],
      [T('ยอดก่อนส่วนลด (บาท)'), N(D.gross), T('')],
      [T('ส่วนลดรวม (บาท)'), N(D.disc), T('')],
      [T('คืนสินค้า (ยังไม่หักจากยอด)'), N(D.refundTotal || 0), T(D.refundN ? `${D.refundN} รายการ` : '')],
      [T('จำนวนบิล'), Q(D.bills), T('')],
      [T('เฉลี่ยต่อบิล (บาท)'), N(D.avg), T('')],
      [T('สินค้าที่ขายได้ (หน่วย)'), Q(D.units), T(`${D.products.length} รายการสินค้า`)],
      [T('จำนวนวันขาย'), Q(D.activeDays), T('')],
      [T('เฉลี่ยต่อวัน (บาท)'), N(D.dailyAvg), T('')],
      [T('วันขายดีสุด'), N(D.peak ? D.peak.total : 0), T(D.peak ? thDate(D.peak.date) : '-')],
      [T('วันขายน้อยสุด'), N(D.low ? D.low.total : 0), T(D.low ? thDate(D.low.date) : '-')],
      [T('สินค้าขายดีอันดับ 1'), N(D.products[0] ? D.products[0].total : 0), T(D.products[0] ? D.products[0].name : '-')],
      null,
      [T('ช่องทางชำระเงิน', 1), T('ยอดเงิน (บาท)', 1), T('สัดส่วน', 1), T('จำนวนบิล', 1)],
      [T('เงินสด'), N(D.cash), pc(D.cash, D.cash + D.qr), Q(D.cashBills)],
      [T('โอน / QR PromptPay'), N(D.qr), pc(D.qr, D.cash + D.qr), Q(D.qrBills)],
      [T('รวม', 6), N(D.cash + D.qr, 5), { v: 1, s: 7 }, Q(D.cashBills + D.qrBills + D.splitBills)]
    ];
    if (D.splitBills) s1.push([T(`* แบ่งจ่าย (สด + โอน) ${D.splitBills} บิล แยกยอดเข้า 2 ช่องแล้ว`, 9)]);
    const SN1 = 'สรุปภาพรวม', SN2 = 'รายวัน', SN3 = 'รายสินค้า', SN4 = 'หมวดหมู่', SN5 = 'จุดขาย';
    const q = n => `'${n}'`;
    const charts1 = [{ anchor: { col: 4, row: 3, cols: 6, rows: 17 }, xml: pieChartXml({ t: 'สัดส่วนช่องทางชำระเงิน', nameRef: `${q(SN1)}!$B$18`, name: 'ยอดเงิน (บาท)', catRef: `${q(SN1)}!$A$19:$A$20`, cats: ['เงินสด', 'โอน / QR PromptPay'], valRef: `${q(SN1)}!$B$19:$B$20`, vals: [D.cash, D.qr], colors: ['#10B981', '#8B5CF6'] }) }];

    // ---- ชีต 2: รายวัน
    const dn = D.days.length, dEnd = dn + 1;
    const s2 = [[T('วันที่', 1), T('ยอดขาย (บาท)', 1)],
      ...D.days.map(d => [T(thDate(d.date)), N(d.total)]),
      [T('รวม', 6), N(D.total, 5)]];
    const TC = 'B';
    const cats2 = D.days.map(d => thDate(d.date));
    const charts2 = dn ? [
      { anchor: { col: 3, row: 0, cols: 10, rows: 20 }, xml: barChartXml({ t: 'ยอดขายรายวัน (บาท)', series: [{ name: 'ยอดขาย', nameRef: `${q(SN2)}!$${TC}$1`, color: '#0EA5E9', catRef: `${q(SN2)}!$A$2:$A$${dEnd}`, cats: cats2, valRef: `${q(SN2)}!$${TC}$2:$${TC}$${dEnd}`, vals: D.days.map(d => d.total) }] }) },
    ] : [];

    // ---- ชีต 3: รายสินค้า
    const pn = D.products.length, top = Math.min(10, pn);
    const s3 = [[T('อันดับ', 1), T('สินค้า', 1), T('รหัส', 1), T('จำนวน', 1), T('หน่วย', 1), T('ยอดขาย', 1), T('สัดส่วน', 1), T('หมวด', 1)],
      ...D.products.map((p, i) => [Q(i + 1), T(p.name), T(p.code), Q(p.qty), T(p.unit), N(p.total), pc(p.total, D.total), T(p.group)]),
      [T(''), T('รวม', 6), T('', 6), { v: D.units, s: 8 }, T('', 6), N(D.products.reduce((a, p) => a + p.total, 0), 5), { v: 1, s: 7 }]];
    const charts3 = top ? [{ anchor: { col: 9, row: 0, cols: 10, rows: 22 }, xml: barChartXml({ t: `สินค้าขายดี ${top} อันดับ (บาท)`, dir: 'bar', reverse: true, series: [{ name: 'ยอดขาย', nameRef: `${q(SN3)}!$F$1`, color: '#0EA5E9', catRef: `${q(SN3)}!$B$2:$B$${top + 1}`, cats: D.products.slice(0, top).map(p => p.name), valRef: `${q(SN3)}!$F$2:$F$${top + 1}`, vals: D.products.slice(0, top).map(p => p.total) }] }) }] : [];

    // ---- ชีต: แยกหมวด (ยอดขายรายสินค้า แยกตามหมวด)
    const SNG = 'แยกหมวด', gn = D.groups.length;
    const sG = [[T('หมวด', 1), T('จำนวนรายการ', 1), T('ยอดขาย (บาท)', 1), T('สัดส่วน', 1)],
      ...D.groups.map(g => [T(g.name), Q(g.items.length), N(g.total), pc(g.total, D.total)]),
      [T('รวม', 6), { v: D.products.length, s: 8 }, N(D.groups.reduce((a, g) => a + g.total, 0), 5), { v: 1, s: 7 }]];
    const chartsG = gn ? [
      { anchor: { col: 5, row: 0, cols: 10, rows: 18 }, xml: barChartXml({ t: 'ยอดขายแยกตามหมวด (บาท)', dir: 'bar', reverse: true, series: [{ name: 'ยอดขาย', nameRef: `${q(SNG)}!$C$1`, color: '#0EA5E9', catRef: `${q(SNG)}!$A$2:$A$${gn + 1}`, cats: D.groups.map(g => g.name), valRef: `${q(SNG)}!$C$2:$C$${gn + 1}`, vals: D.groups.map(g => g.total) }] }) },
      { anchor: { col: 5, row: 19, cols: 8, rows: 18 }, xml: pieChartXml({ t: 'สัดส่วนยอดขายตามหมวด', nameRef: `${q(SNG)}!$C$1`, name: 'ยอดขาย', catRef: `${q(SNG)}!$A$2:$A$${gn + 1}`, cats: D.groups.map(g => g.name), valRef: `${q(SNG)}!$C$2:$C$${gn + 1}`, vals: D.groups.map(g => g.total), colors: PAL.map(c => c.toUpperCase()) }) }
    ] : [];

    // ---- ชีต 4: หมวดหมู่
    const cn = D.categories.length;
    const s4 = [[T('หมวดหมู่', 1), T('จำนวน (หน่วย)', 1), T('ยอดขาย', 1), T('สัดส่วน', 1)],
      ...D.categories.map(c => [T(c.name), Q(c.qty), N(c.total), pc(c.total, D.total)]),
      [T('รวม', 6), { v: D.categories.reduce((a, c) => a + c.qty, 0), s: 8 }, N(D.categories.reduce((a, c) => a + c.total, 0), 5), { v: 1, s: 7 }]];
    const charts4 = cn ? [{ anchor: { col: 5, row: 0, cols: 8, rows: 18 }, xml: pieChartXml({ t: 'สัดส่วนยอดขายตามหมวดหมู่', nameRef: `${q(SN4)}!$C$1`, name: 'ยอดขาย', catRef: `${q(SN4)}!$A$2:$A$${cn + 1}`, cats: D.categories.map(c => c.name), valRef: `${q(SN4)}!$C$2:$C$${cn + 1}`, vals: D.categories.map(c => c.total), colors: PAL.map(c => c.toUpperCase()) }) }] : [];

    // ---- ชีต 5: จุดขาย
    const tn = D.terminals.length;
    const s5 = [[T('จุดขาย', 1), T('บิล', 1), T('เงินสด', 1), T('โอน/QR', 1), T('ยอดขาย', 1), T('สัดส่วน', 1)],
      ...D.terminals.map(t => [T(t.code), Q(t.bills), N(t.cash), N(t.qr), N(t.total), pc(t.total, D.total)]),
      [T('รวม', 6), { v: D.bills, s: 8 }, N(D.cash, 5), N(D.qr, 5), N(D.total, 5), { v: 1, s: 7 }]];
    const charts5 = tn ? [{ anchor: { col: 7, row: 0, cols: 8, rows: 16 }, xml: barChartXml({ t: 'ยอดขายแยกจุดขาย (บาท)', stacked: true, labels: false, series: [
      { name: 'เงินสด', nameRef: `${q(SN5)}!$C$1`, color: '#10B981', catRef: `${q(SN5)}!$A$2:$A$${tn + 1}`, cats: D.terminals.map(t => t.code), valRef: `${q(SN5)}!$C$2:$C$${tn + 1}`, vals: D.terminals.map(t => t.cash) },
      { name: 'โอน/QR', nameRef: `${q(SN5)}!$D$1`, color: '#8B5CF6', catRef: `${q(SN5)}!$A$2:$A$${tn + 1}`, cats: D.terminals.map(t => t.code), valRef: `${q(SN5)}!$D$2:$D$${tn + 1}`, vals: D.terminals.map(t => t.qr) }] }) }] : [];

    return [
      { name: SN1, rows: s1, widths: [30, 18, 34, 12], charts: charts1 },
      { name: SN2, rows: s2, widths: [20, 20], charts: charts2 },
      { name: SNG, rows: sG, widths: [28, 14, 18, 10], charts: chartsG },
      { name: SN3, rows: s3, widths: [8, 46, 13, 10, 8, 15, 10, 24], charts: charts3 },
    ];
  }

  function downloadExcel() {
    const D = buildData();
    if (!D.bills) { window.toast?.('ไม่มีบิลในช่วงวันที่ที่เลือก • เลือกช่วงวันที่ในหน้า Dashboard ก่อน', 5000); return; }
    const blob = buildXlsx(buildWorkbook(D));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `executive-report_${D.range.start}_to_${D.range.end}.xlsx`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(a.href); } catch (_) {} }, 1000);
    window.toast?.('ดาวน์โหลดรายงานผู้บริหาร (Excel พร้อมกราฟ) แล้ว 📊');
  }

  Object.assign(window, { eaExecReportPdf: openPdf, eaExecReportExcel: downloadExcel, eaExecReportData: buildData, __eaExecBuildXlsx: (D) => buildXlsx(buildWorkbook(D)) });
})();
