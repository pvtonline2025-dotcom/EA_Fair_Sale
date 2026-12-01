-- EA Fair Sale V17: เงินสำรองจ่าย เก็บในฐานข้อมูล (ทุกเครื่องเห็นตรงกัน • ล้างเครื่องข้อมูลไม่หาย) • รันซ้ำได้
--
-- - ตาราง ea_petty_cash: รายการรับเงินสำรอง / จ่ายค่าใช้จ่าย / คืนเงิน
-- - id มาจากแอป (ptc-xxxx) เพื่อบันทึกตอนออฟไลน์แล้วส่งขึ้นทีหลังได้ ไม่ซ้ำ
-- - ลบ = ทำเครื่องหมาย deleted (ไม่ลบจริง ตรวจย้อนหลังได้)
-- - แอปอ่านได้ทุกเครื่อง • เขียนผ่านฟังก์ชัน ea_petty_cash เท่านั้น
-- - เปิด Realtime ให้ทุกเครื่องเห็นทันที
--
-- สำรองฐานข้อมูลก่อนรัน • รันหลัง V16

BEGIN;

CREATE TABLE IF NOT EXISTS public.ea_petty_cash (
  id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'out',              -- in | out | return
  category text NOT NULL DEFAULT 'other',
  title text NOT NULL DEFAULT '',
  amount numeric(12,2) NOT NULL DEFAULT 0,
  expense_date date NOT NULL DEFAULT current_date,
  expense_time text NOT NULL DEFAULT '',
  has_receipt boolean NOT NULL DEFAULT true,
  people integer NOT NULL DEFAULT 0,
  rate numeric(12,2) NOT NULL DEFAULT 0,
  recorder text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  payment_method text NOT NULL DEFAULT 'cash',
  device text NOT NULL DEFAULT '',
  deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ea_petty_cash_date ON public.ea_petty_cash (expense_date, deleted);

ALTER TABLE public.ea_petty_cash ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ea_petty_cash FROM anon, authenticated;
GRANT SELECT ON public.ea_petty_cash TO anon, authenticated;

DROP POLICY IF EXISTS ea_petty_cash_read ON public.ea_petty_cash;
CREATE POLICY ea_petty_cash_read ON public.ea_petty_cash
  FOR SELECT TO anon, authenticated
  USING (true);

-- p: { action: 'save',   row: {...} }          บันทึก/แก้ไข 1 รายการ
--    { action: 'import', rows: [{...}, ...] }  ส่งรายการที่บันทึกไว้ในเครื่องขึ้นทีเดียว
--    { action: 'delete', id }                  ลบ (ทำเครื่องหมาย)
CREATE OR REPLACE FUNCTION public.ea_petty_cash(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_act text := coalesce(p->>'action', '');
  v_rows jsonb;
  r jsonb;
  v_n int := 0;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Invalid request'; END IF;

  IF v_act = 'delete' THEN
    UPDATE public.ea_petty_cash SET deleted = true, updated_at = now() WHERE id = p->>'id';
    RETURN jsonb_build_object('deleted', p->>'id');
  END IF;

  IF v_act = 'save' THEN v_rows := jsonb_build_array(p->'row');
  ELSIF v_act = 'import' THEN v_rows := p->'rows';
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;
  IF v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' THEN RAISE EXCEPTION 'Invalid rows'; END IF;
  IF jsonb_array_length(v_rows) > 500 THEN RAISE EXCEPTION 'Too many rows'; END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(v_rows) LOOP
    IF coalesce(r->>'id', '') = '' OR length(r->>'id') > 60 THEN RAISE EXCEPTION 'Invalid id'; END IF;
    IF coalesce(r->>'kind', 'out') NOT IN ('in', 'out', 'return') THEN RAISE EXCEPTION 'Invalid kind'; END IF;
    IF coalesce((r->>'amount')::numeric, -1) < 0 THEN RAISE EXCEPTION 'Invalid amount'; END IF;
    INSERT INTO public.ea_petty_cash AS t (id, kind, category, title, amount, expense_date, expense_time, has_receipt,
                                         people, rate, recorder, note, payment_method, device, created_at, updated_at)
    VALUES (
      r->>'id', coalesce(r->>'kind', 'out'), left(coalesce(r->>'category', 'other'), 40), left(coalesce(r->>'title', ''), 200),
      round((r->>'amount')::numeric, 2), coalesce(nullif(r->>'expense_date', '')::date, current_date),
      left(coalesce(r->>'expense_time', ''), 10), coalesce((r->>'has_receipt')::boolean, true),
      coalesce(nullif(r->>'people', '')::int, 0), coalesce(nullif(r->>'rate', '')::numeric, 0),
      left(coalesce(r->>'recorder', ''), 60), left(coalesce(r->>'note', ''), 300), left(coalesce(r->>'payment_method', 'cash'), 20),
      left(coalesce(r->>'device', ''), 40), coalesce(nullif(r->>'created_at', '')::timestamptz, now()), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      kind = EXCLUDED.kind, category = EXCLUDED.category, title = EXCLUDED.title, amount = EXCLUDED.amount,
      expense_date = EXCLUDED.expense_date, expense_time = EXCLUDED.expense_time, has_receipt = EXCLUDED.has_receipt,
      people = EXCLUDED.people, rate = EXCLUDED.rate, recorder = EXCLUDED.recorder, note = EXCLUDED.note,
      payment_method = EXCLUDED.payment_method, updated_at = now()
    WHERE t.deleted = false;
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('saved', v_n);
END;
$$;

REVOKE ALL ON FUNCTION public.ea_petty_cash(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_petty_cash(jsonb) TO anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'ea_petty_cash') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ea_petty_cash;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 1 แถว
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ea_petty_cash';
