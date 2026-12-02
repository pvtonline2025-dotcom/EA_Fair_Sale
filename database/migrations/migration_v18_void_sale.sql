-- EA Fair Sale V18: ยกเลิกบิล (สแกนจำนวนผิด / ลูกค้าเปลี่ยนใจ) • รันซ้ำได้
--
-- - ea_sales: is_cancelled, cancelled_at, cancel_reason, cancelled_by
-- - ea_void_sale(): ยกเลิกบิลทั้งใบ → คืนสต็อกทุกรายการ + บันทึกการเคลื่อนไหว (IN) อ้างอิงบิลเดิม
--   บิลไม่ถูกลบ (ยังอยู่ในประวัติ มีป้าย "ยกเลิกแล้ว") • ยกเลิกซ้ำไม่คืนสต็อกซ้ำ
-- - แอปไม่นับบิลที่ยกเลิกในยอดขาย / กล่องเงิน / รายงานรายวัน / รูปส่งไลน์
--
-- สำรองฐานข้อมูลก่อนรัน • รันหลัง V17

BEGIN;

ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false;
ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS cancel_reason text NOT NULL DEFAULT '';
ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS cancelled_by text NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION public.ea_void_sale(p_sale_id uuid, p_reason text, p_terminal text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.ea_sales%rowtype;
  v_item record;
  v_product public.ea_products%rowtype;
  v_after numeric;
  v_n int := 0;
  v_reason text := left(trim(coalesce(p_reason, '')), 200);
  v_term text := left(upper(trim(coalesce(p_terminal, ''))), 40);
BEGIN
  IF p_sale_id IS NULL THEN RAISE EXCEPTION 'Sale is required'; END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'Reason is required'; END IF;

  SELECT * INTO v_sale FROM public.ea_sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found'; END IF;
  IF v_sale.is_cancelled THEN
    RETURN jsonb_build_object('sale_id', v_sale.id, 'sale_no', v_sale.sale_no, 'already_cancelled', true, 'returned', 0);
  END IF;

  -- คืนสต็อก (ล็อกสินค้าเรียงตาม id เหมือนตอนขาย กัน deadlock)
  FOR v_item IN
    SELECT product_id, SUM(qty) AS qty FROM public.ea_sale_items
    WHERE sale_id = v_sale.id AND product_id IS NOT NULL
    GROUP BY product_id ORDER BY product_id::text
  LOOP
    SELECT * INTO v_product FROM public.ea_products WHERE id = v_item.product_id FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_after := coalesce(v_product.stock_qty, 0) + v_item.qty;
    UPDATE public.ea_products SET stock_qty = v_after WHERE id = v_product.id;
    INSERT INTO public.ea_stock_movements(
      movement_type, product_id, product_code, product_name,
      qty_change, stock_before, stock_after, reference_id, note
    ) VALUES (
      'IN', v_product.id, v_product.product_code, v_product.product_name,
      v_item.qty, v_product.stock_qty, v_after, v_sale.id,
      'คืนสต็อก ยกเลิกบิล ' || coalesce(v_sale.sale_no, '') || ' • ' || v_reason
    );
    v_n := v_n + 1;
  END LOOP;

  UPDATE public.ea_sales
  SET is_cancelled = true, cancelled_at = now(), cancel_reason = v_reason, cancelled_by = v_term
  WHERE id = v_sale.id;

  RETURN jsonb_build_object('sale_id', v_sale.id, 'sale_no', v_sale.sale_no, 'already_cancelled', false, 'returned', v_n);
END;
$$;

REVOKE ALL ON FUNCTION public.ea_void_sale(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_void_sale(uuid, text, text) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 4 แถว
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'ea_sales'
  AND column_name IN ('is_cancelled', 'cancelled_at', 'cancel_reason', 'cancelled_by');
