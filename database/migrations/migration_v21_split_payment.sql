-- EA Fair Sale V21: แบ่งจ่าย (บิลเดียว จ่ายทั้งเงินสด + โอน) • รันซ้ำได้ • รันหลัง V20
--
-- - ea_sales: cash_amount / qr_amount (ว่าง = จ่ายช่องทางเดียวตาม payment_method เหมือนเดิม)
-- - ea_set_sale_payment(): ตั้ง/แก้วิธีจ่ายของบิล (ใช้ตอนขายแบบแบ่งจ่าย และแก้บิลที่บันทึกวิธีจ่ายผิด)
--   ยอดเงินสด + โอน ต้องเท่ากับยอดบิล • บิลที่ยกเลิกแล้วแก้ไม่ได้
--   payment_method ยังเป็น cash / promptpay (ช่องทางที่ยอดมากกว่า) เพื่อให้ระบบเดิมใช้ต่อได้

BEGIN;

ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS cash_amount numeric(12,2);
ALTER TABLE public.ea_sales ADD COLUMN IF NOT EXISTS qr_amount numeric(12,2);

CREATE OR REPLACE FUNCTION public.ea_set_sale_payment(p_sale_id uuid, p_cash numeric, p_qr numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.ea_sales%rowtype;
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_qr numeric := round(coalesce(p_qr, 0), 2);
  v_pm text;
BEGIN
  IF p_sale_id IS NULL THEN RAISE EXCEPTION 'Sale is required'; END IF;
  IF v_cash < 0 OR v_qr < 0 THEN RAISE EXCEPTION 'Invalid amount'; END IF;
  SELECT * INTO v FROM public.ea_sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found'; END IF;
  IF coalesce(v.is_cancelled, false) THEN RAISE EXCEPTION 'Sale is cancelled'; END IF;
  IF abs((v_cash + v_qr) - coalesce(v.total_amount, 0)) > 0.01 THEN
    RAISE EXCEPTION 'Amounts must equal bill total %', v.total_amount;
  END IF;

  v_pm := CASE WHEN v_qr > v_cash THEN 'promptpay' ELSE 'cash' END;
  IF v_cash > 0 AND v_qr > 0 THEN
    UPDATE public.ea_sales SET payment_method = v_pm, cash_amount = v_cash, qr_amount = v_qr WHERE id = v.id;
  ELSE
    UPDATE public.ea_sales SET payment_method = v_pm, cash_amount = NULL, qr_amount = NULL WHERE id = v.id;
  END IF;
  RETURN jsonb_build_object('sale_id', v.id, 'sale_no', v.sale_no, 'payment_method', v_pm,
                            'cash_amount', CASE WHEN v_cash > 0 AND v_qr > 0 THEN v_cash END,
                            'qr_amount', CASE WHEN v_cash > 0 AND v_qr > 0 THEN v_qr END);
END;
$$;

REVOKE ALL ON FUNCTION public.ea_set_sale_payment(uuid, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_set_sale_payment(uuid, numeric, numeric) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 2 แถว
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'ea_sales' AND column_name IN ('cash_amount', 'qr_amount');
