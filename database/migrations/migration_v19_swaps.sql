-- EA Fair Sale V19: เปลี่ยนสินค้า (ค้างสลับ) • รันซ้ำได้
--
-- ลูกค้าเอาสินค้ามาเปลี่ยน (เช่น 50% ดำ → 50% เขียว จ่ายเพิ่ม 10 บาท)
-- - สต็อกในระบบสลับทันที: ของคืน +qty • ของที่เอาไป −qty (บันทึกการเคลื่อนไหว)
-- - เงินส่วนต่างแยกเป็น "เงินค้างสลับ" ยังไม่เข้ายอดขาย
-- - วันที่ขายของคืนชิ้นนั้นได้ แอปจะลงรายงานเป็นของที่ลูกค้าเอาไป + ดึงเงินค้างสลับเข้ายอดวันนั้นเอง
--   (ฝ่ายขายเห็นรายงานปกติ ไม่มีรายการติดลบ)
-- - แอปอ่านได้ทุกเครื่อง • เขียนผ่านฟังก์ชัน ea_swap เท่านั้น
--
-- สำรองฐานข้อมูลก่อนรัน • รันหลัง V18

BEGIN;

CREATE TABLE IF NOT EXISTS public.ea_swaps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  swap_no text NOT NULL DEFAULT '',
  client_id text UNIQUE,
  swap_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Bangkok')::date,
  back_product_id uuid NOT NULL,            -- ของที่ลูกค้าเอามาคืน (ร้านได้คืน)
  back_name text NOT NULL DEFAULT '',
  back_price numeric(12,2) NOT NULL DEFAULT 0,
  out_product_id uuid NOT NULL,             -- ของที่ลูกค้าเอาไปแทน
  out_name text NOT NULL DEFAULT '',
  out_price numeric(12,2) NOT NULL DEFAULT 0,
  qty numeric(12,3) NOT NULL DEFAULT 1,
  diff numeric(12,2) NOT NULL DEFAULT 0,    -- + ลูกค้าจ่ายเพิ่ม • − ร้านทอนคืน
  pay_method text NOT NULL DEFAULT 'cash',  -- cash | promptpay
  terminal text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',    -- active | cancelled
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ea_swaps_status ON public.ea_swaps (status, created_at);

ALTER TABLE public.ea_swaps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ea_swaps FROM anon, authenticated;
GRANT SELECT ON public.ea_swaps TO anon, authenticated;
DROP POLICY IF EXISTS ea_swaps_read ON public.ea_swaps;
CREATE POLICY ea_swaps_read ON public.ea_swaps FOR SELECT TO anon, authenticated USING (true);

-- p: { action:'create', client_id, back_id, out_id, qty, back_price, out_price, pay_method, terminal, note }
--    { action:'cancel', id }   ยกเลิก (คืนสต็อกกลับเหมือนก่อนเปลี่ยน)
CREATE OR REPLACE FUNCTION public.ea_swap(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_act text := coalesce(p->>'action', '');
  v_sw public.ea_swaps%rowtype;
  v_back public.ea_products%rowtype;
  v_out public.ea_products%rowtype;
  v_qty numeric;
  v_bp numeric;
  v_op numeric;
  v_no text;
  v_day date := (now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_first uuid;
  v_second uuid;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Invalid request'; END IF;

  IF v_act = 'create' THEN
    IF coalesce(p->>'client_id', '') <> '' THEN
      SELECT * INTO v_sw FROM public.ea_swaps WHERE client_id = p->>'client_id';
      IF FOUND THEN RETURN to_jsonb(v_sw); END IF;   -- กดซ้ำ/ส่งซ้ำ ไม่ตัดสต็อกซ้ำ
    END IF;
    v_qty := coalesce(nullif(p->>'qty', '')::numeric, 1);
    v_bp := coalesce(nullif(p->>'back_price', '')::numeric, 0);
    v_op := coalesce(nullif(p->>'out_price', '')::numeric, 0);
    IF v_qty <= 0 OR v_qty > 1000 THEN RAISE EXCEPTION 'Invalid qty'; END IF;
    IF v_bp < 0 OR v_op < 0 THEN RAISE EXCEPTION 'Invalid price'; END IF;
    IF (p->>'back_id') IS NULL OR (p->>'out_id') IS NULL OR p->>'back_id' = p->>'out_id' THEN RAISE EXCEPTION 'Invalid products'; END IF;

    -- ล็อกสินค้าเรียงตาม id กัน deadlock
    v_first := least((p->>'back_id')::uuid, (p->>'out_id')::uuid);
    v_second := greatest((p->>'back_id')::uuid, (p->>'out_id')::uuid);
    PERFORM 1 FROM public.ea_products WHERE id = v_first FOR UPDATE;
    PERFORM 1 FROM public.ea_products WHERE id = v_second FOR UPDATE;
    SELECT * INTO v_back FROM public.ea_products WHERE id = (p->>'back_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
    SELECT * INTO v_out FROM public.ea_products WHERE id = (p->>'out_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;

    SELECT 'SW' || to_char(v_day, 'YYMMDD') || '-' || lpad((count(*) + 1)::text, 3, '0') INTO v_no
    FROM public.ea_swaps WHERE swap_date = v_day;

    INSERT INTO public.ea_swaps (swap_no, client_id, swap_date, back_product_id, back_name, back_price, out_product_id, out_name, out_price,
                                 qty, diff, pay_method, terminal, note)
    VALUES (v_no, nullif(p->>'client_id', ''), v_day, v_back.id, v_back.product_name, round(v_bp, 2), v_out.id, v_out.product_name, round(v_op, 2),
            v_qty, round((v_op - v_bp) * v_qty, 2), CASE WHEN p->>'pay_method' = 'promptpay' THEN 'promptpay' ELSE 'cash' END,
            left(upper(coalesce(p->>'terminal', '')), 40), left(coalesce(p->>'note', ''), 200))
    RETURNING * INTO v_sw;

    UPDATE public.ea_products SET stock_qty = coalesce(stock_qty, 0) + v_qty WHERE id = v_back.id;
    INSERT INTO public.ea_stock_movements(movement_type, product_id, product_code, product_name, qty_change, stock_before, stock_after, reference_id, note)
    VALUES ('IN', v_back.id, v_back.product_code, v_back.product_name, v_qty, v_back.stock_qty, coalesce(v_back.stock_qty, 0) + v_qty, v_sw.id,
            'เปลี่ยนสินค้า ' || v_no || ' • ลูกค้าคืน → เอา ' || v_out.product_name);

    UPDATE public.ea_products SET stock_qty = coalesce(stock_qty, 0) - v_qty WHERE id = v_out.id;
    INSERT INTO public.ea_stock_movements(movement_type, product_id, product_code, product_name, qty_change, stock_before, stock_after, reference_id, note)
    VALUES ('ADJUST', v_out.id, v_out.product_code, v_out.product_name, -v_qty, v_out.stock_qty, coalesce(v_out.stock_qty, 0) - v_qty, v_sw.id,
            'เปลี่ยนสินค้า ' || v_no || ' • ลูกค้าเอาไปแทน ' || v_back.product_name);

    RETURN to_jsonb(v_sw);
  END IF;

  IF v_act = 'cancel' THEN
    SELECT * INTO v_sw FROM public.ea_swaps WHERE id = (p->>'id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Swap not found'; END IF;
    IF v_sw.status = 'cancelled' THEN RETURN to_jsonb(v_sw); END IF;
    v_first := least(v_sw.back_product_id, v_sw.out_product_id);
    v_second := greatest(v_sw.back_product_id, v_sw.out_product_id);
    PERFORM 1 FROM public.ea_products WHERE id = v_first FOR UPDATE;
    PERFORM 1 FROM public.ea_products WHERE id = v_second FOR UPDATE;
    SELECT * INTO v_back FROM public.ea_products WHERE id = v_sw.back_product_id;
    SELECT * INTO v_out FROM public.ea_products WHERE id = v_sw.out_product_id;
    IF v_back.id IS NOT NULL THEN
      UPDATE public.ea_products SET stock_qty = coalesce(stock_qty, 0) - v_sw.qty WHERE id = v_back.id;
      INSERT INTO public.ea_stock_movements(movement_type, product_id, product_code, product_name, qty_change, stock_before, stock_after, reference_id, note)
      VALUES ('ADJUST', v_back.id, v_back.product_code, v_back.product_name, -v_sw.qty, v_back.stock_qty, coalesce(v_back.stock_qty, 0) - v_sw.qty, v_sw.id,
              'ยกเลิกเปลี่ยนสินค้า ' || v_sw.swap_no);
    END IF;
    IF v_out.id IS NOT NULL THEN
      UPDATE public.ea_products SET stock_qty = coalesce(stock_qty, 0) + v_sw.qty WHERE id = v_out.id;
      INSERT INTO public.ea_stock_movements(movement_type, product_id, product_code, product_name, qty_change, stock_before, stock_after, reference_id, note)
      VALUES ('IN', v_out.id, v_out.product_code, v_out.product_name, v_sw.qty, v_out.stock_qty, coalesce(v_out.stock_qty, 0) + v_sw.qty, v_sw.id,
              'ยกเลิกเปลี่ยนสินค้า ' || v_sw.swap_no);
    END IF;
    UPDATE public.ea_swaps SET status = 'cancelled', cancelled_at = now() WHERE id = v_sw.id RETURNING * INTO v_sw;
    RETURN to_jsonb(v_sw);
  END IF;

  RAISE EXCEPTION 'Unknown action';
END;
$$;

REVOKE ALL ON FUNCTION public.ea_swap(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_swap(jsonb) TO anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'ea_swaps') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ea_swaps;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 1 แถว
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ea_swaps';
