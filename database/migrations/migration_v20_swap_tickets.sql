-- EA Fair Sale V20: ใบเปลี่ยนสินค้าหลายรายการ (ข้ามประเภทได้) + แก้ไขใบได้ • รันซ้ำได้ • รันหลัง V19
--
-- - ใบเดียว: รับคืนได้หลายรายการ / เอาไปได้หลายรายการ (back_items / out_items)
-- - แก้ไขใบ (ลูกค้าสแกนเพิ่ม): ส่ง replace_id → ยกเลิกใบเดิม (คืนสต็อก) + สร้างใบใหม่ ในคำสั่งเดียว
-- - ใบเก่าแบบ 1 ต่อ 1 (V19) ใช้ต่อได้ตามเดิม

BEGIN;

ALTER TABLE public.ea_swaps ADD COLUMN IF NOT EXISTS back_items jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.ea_swaps ADD COLUMN IF NOT EXISTS out_items jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.ea_swaps ADD COLUMN IF NOT EXISTS replaced_by uuid;
ALTER TABLE public.ea_swaps ADD COLUMN IF NOT EXISTS replaces uuid;

-- ปรับสต็อก 1 รายการ + บันทึกการเคลื่อนไหว
CREATE OR REPLACE FUNCTION public.ea_swap_move(p_product uuid, p_qty numeric, p_ref uuid, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v public.ea_products%rowtype;
BEGIN
  SELECT * INTO v FROM public.ea_products WHERE id = p_product FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
  UPDATE public.ea_products SET stock_qty = coalesce(stock_qty, 0) + p_qty WHERE id = v.id;
  INSERT INTO public.ea_stock_movements(movement_type, product_id, product_code, product_name, qty_change, stock_before, stock_after, reference_id, note)
  VALUES (CASE WHEN p_qty >= 0 THEN 'IN' ELSE 'ADJUST' END, v.id, v.product_code, v.product_name, p_qty, v.stock_qty, coalesce(v.stock_qty, 0) + p_qty, p_ref, left(p_note, 300));
  RETURN jsonb_build_object('id', v.id, 'name', v.product_name);
END;
$$;
REVOKE ALL ON FUNCTION public.ea_swap_move(uuid, numeric, uuid, text) FROM PUBLIC, anon, authenticated;

-- ยกเลิกใบ (คืนสต็อกทุกรายการ)
CREATE OR REPLACE FUNCTION public.ea_swap_undo(p_id uuid, p_note text)
RETURNS public.ea_swaps
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sw public.ea_swaps%rowtype;
  r jsonb;
  v_back jsonb;
  v_out jsonb;
BEGIN
  SELECT * INTO v_sw FROM public.ea_swaps WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Swap not found'; END IF;
  IF v_sw.status = 'cancelled' THEN RETURN v_sw; END IF;
  v_back := CASE WHEN jsonb_array_length(v_sw.back_items) > 0 THEN v_sw.back_items
                 ELSE jsonb_build_array(jsonb_build_object('product_id', v_sw.back_product_id, 'qty', v_sw.qty)) END;
  v_out := CASE WHEN jsonb_array_length(v_sw.out_items) > 0 THEN v_sw.out_items
                ELSE jsonb_build_array(jsonb_build_object('product_id', v_sw.out_product_id, 'qty', v_sw.qty)) END;
  FOR r IN SELECT * FROM jsonb_array_elements(v_back) ORDER BY value->>'product_id' LOOP
    PERFORM public.ea_swap_move((r->>'product_id')::uuid, -((r->>'qty')::numeric), v_sw.id, p_note || ' ' || v_sw.swap_no);
  END LOOP;
  FOR r IN SELECT * FROM jsonb_array_elements(v_out) ORDER BY value->>'product_id' LOOP
    PERFORM public.ea_swap_move((r->>'product_id')::uuid, (r->>'qty')::numeric, v_sw.id, p_note || ' ' || v_sw.swap_no);
  END LOOP;
  UPDATE public.ea_swaps SET status = 'cancelled', cancelled_at = now() WHERE id = v_sw.id RETURNING * INTO v_sw;
  RETURN v_sw;
END;
$$;
REVOKE ALL ON FUNCTION public.ea_swap_undo(uuid, text) FROM PUBLIC, anon, authenticated;

-- p: { action:'create', client_id, back_items:[{product_id,qty,price}], out_items:[...], pay_method, terminal, note, replace_id? }
--    { action:'create', client_id, back_id, out_id, qty, back_price, out_price, ... }   (แบบเดิม V19)
--    { action:'cancel', id }
CREATE OR REPLACE FUNCTION public.ea_swap(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_act text := coalesce(p->>'action', '');
  v_sw public.ea_swaps%rowtype;
  v_old public.ea_swaps%rowtype;
  v_back jsonb := '[]'::jsonb;
  v_out jsonb := '[]'::jsonb;
  r jsonb;
  v_p public.ea_products%rowtype;
  v_qty numeric;
  v_price numeric;
  v_bsum numeric := 0;
  v_osum numeric := 0;
  v_bq numeric := 0;
  v_no text;
  v_day date := (now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_src_b jsonb;
  v_src_o jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Invalid request'; END IF;

  IF v_act = 'cancel' THEN
    v_sw := public.ea_swap_undo((p->>'id')::uuid, 'ยกเลิกเปลี่ยนสินค้า');
    RETURN to_jsonb(v_sw);
  END IF;
  IF v_act <> 'create' THEN RAISE EXCEPTION 'Unknown action'; END IF;

  IF coalesce(p->>'client_id', '') <> '' THEN
    SELECT * INTO v_sw FROM public.ea_swaps WHERE client_id = p->>'client_id';
    IF FOUND THEN RETURN to_jsonb(v_sw); END IF;   -- ส่งซ้ำ ไม่ตัดสต็อกซ้ำ
  END IF;

  -- รายการ: แบบใหม่ (หลายรายการ) หรือแบบเดิม (1 ต่อ 1)
  IF jsonb_typeof(p->'back_items') = 'array' AND jsonb_typeof(p->'out_items') = 'array' THEN
    v_src_b := p->'back_items'; v_src_o := p->'out_items';
  ELSE
    v_src_b := jsonb_build_array(jsonb_build_object('product_id', p->>'back_id', 'qty', coalesce(p->>'qty', '1'), 'price', coalesce(p->>'back_price', '0')));
    v_src_o := jsonb_build_array(jsonb_build_object('product_id', p->>'out_id', 'qty', coalesce(p->>'qty', '1'), 'price', coalesce(p->>'out_price', '0')));
  END IF;
  IF jsonb_array_length(v_src_b) < 1 OR jsonb_array_length(v_src_o) < 1 THEN RAISE EXCEPTION 'Need items on both sides'; END IF;
  IF jsonb_array_length(v_src_b) > 50 OR jsonb_array_length(v_src_o) > 50 THEN RAISE EXCEPTION 'Too many items'; END IF;

  -- แก้ไขใบ: ยกเลิกใบเดิมก่อน (คืนสต็อก)
  IF coalesce(p->>'replace_id', '') <> '' THEN
    SELECT * INTO v_old FROM public.ea_swaps WHERE id = (p->>'replace_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Swap not found'; END IF;
    IF v_old.status = 'cancelled' THEN RAISE EXCEPTION 'Swap already cancelled'; END IF;
    PERFORM public.ea_swap_undo(v_old.id, 'แก้ไขใบเปลี่ยนสินค้า (ยกเลิกใบเดิม)');
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(v_src_b) LOOP
    v_qty := coalesce(nullif(r->>'qty', '')::numeric, 0); v_price := coalesce(nullif(r->>'price', '')::numeric, 0);
    IF v_qty <= 0 OR v_qty > 1000 OR v_price < 0 THEN RAISE EXCEPTION 'Invalid item'; END IF;
    SELECT * INTO v_p FROM public.ea_products WHERE id = (r->>'product_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
    v_back := v_back || jsonb_build_object('product_id', v_p.id, 'name', v_p.product_name, 'unit', coalesce(v_p.unit, ''), 'qty', v_qty, 'price', round(v_price, 2));
    v_bsum := v_bsum + v_qty * v_price; v_bq := v_bq + v_qty;
  END LOOP;
  FOR r IN SELECT * FROM jsonb_array_elements(v_src_o) LOOP
    v_qty := coalesce(nullif(r->>'qty', '')::numeric, 0); v_price := coalesce(nullif(r->>'price', '')::numeric, 0);
    IF v_qty <= 0 OR v_qty > 1000 OR v_price < 0 THEN RAISE EXCEPTION 'Invalid item'; END IF;
    SELECT * INTO v_p FROM public.ea_products WHERE id = (r->>'product_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
    v_out := v_out || jsonb_build_object('product_id', v_p.id, 'name', v_p.product_name, 'unit', coalesce(v_p.unit, ''), 'qty', v_qty, 'price', round(v_price, 2));
    v_osum := v_osum + v_qty * v_price;
  END LOOP;

  SELECT 'SW' || to_char(v_day, 'YYMMDD') || '-' || lpad((count(*) + 1)::text, 3, '0') INTO v_no FROM public.ea_swaps WHERE swap_date = v_day;

  INSERT INTO public.ea_swaps (swap_no, client_id, swap_date, back_product_id, back_name, back_price, out_product_id, out_name, out_price,
                               qty, diff, pay_method, terminal, note, back_items, out_items, replaces)
  VALUES (v_no, nullif(p->>'client_id', ''), v_day,
          (v_back->0->>'product_id')::uuid, (SELECT string_agg(e->>'name', ', ') FROM jsonb_array_elements(v_back) e), round(v_bsum, 2),
          (v_out->0->>'product_id')::uuid, (SELECT string_agg(e->>'name', ', ') FROM jsonb_array_elements(v_out) e), round(v_osum, 2),
          v_bq, round(v_osum - v_bsum, 2), CASE WHEN p->>'pay_method' = 'promptpay' THEN 'promptpay' ELSE 'cash' END,
          left(upper(coalesce(p->>'terminal', '')), 40), left(coalesce(p->>'note', ''), 200), v_back, v_out, v_old.id)
  RETURNING * INTO v_sw;
  IF v_old.id IS NOT NULL THEN UPDATE public.ea_swaps SET replaced_by = v_sw.id WHERE id = v_old.id; END IF;

  -- สต็อก: ของคืน + / ของที่เอาไป − (ล็อกเรียงตาม id)
  FOR r IN SELECT * FROM jsonb_array_elements(v_back) ORDER BY value->>'product_id' LOOP
    PERFORM public.ea_swap_move((r->>'product_id')::uuid, (r->>'qty')::numeric, v_sw.id, 'เปลี่ยนสินค้า ' || v_no || ' • ลูกค้าคืน');
  END LOOP;
  FOR r IN SELECT * FROM jsonb_array_elements(v_out) ORDER BY value->>'product_id' LOOP
    PERFORM public.ea_swap_move((r->>'product_id')::uuid, -((r->>'qty')::numeric), v_sw.id, 'เปลี่ยนสินค้า ' || v_no || ' • ลูกค้าเอาไปแทน');
  END LOOP;

  RETURN to_jsonb(v_sw);
END;
$$;

REVOKE ALL ON FUNCTION public.ea_swap(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_swap(jsonb) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 2 แถว (back_items, out_items)
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'ea_swaps' AND column_name IN ('back_items', 'out_items');
