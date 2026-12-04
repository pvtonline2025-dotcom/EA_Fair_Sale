-- EA Fair Sale V22: ใบเบิกสินค้าเก็บในฐานข้อมูล (ทุกเครื่องเห็นตรงกัน / ล้างเครื่องไม่หาย) • รันซ้ำได้ • รันหลัง V21
--
-- - ea_requisitions: 1 แถว = ใบเบิก 1 ใบ (เก็บทั้งใบเป็น JSON: รายการ / จำนวนที่รับแล้ว / สถานะ)
-- - แอปอ่านได้ทุกเครื่อง • เขียนผ่าน ea_requisition_save เท่านั้น
-- - เปิด Realtime ให้เครื่องอื่นเห็นทันที

BEGIN;

CREATE TABLE IF NOT EXISTS public.ea_requisitions (
  id text PRIMARY KEY,
  req_no text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'sent',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ea_requisitions_created ON public.ea_requisitions (created_at DESC);

ALTER TABLE public.ea_requisitions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ea_requisitions FROM anon, authenticated;
GRANT SELECT ON public.ea_requisitions TO anon, authenticated;
DROP POLICY IF EXISTS ea_requisitions_read ON public.ea_requisitions;
CREATE POLICY ea_requisitions_read ON public.ea_requisitions FOR SELECT TO anon, authenticated USING (true);

-- p: { id, no, status, data }  บันทึก/อัปเดตใบเบิก (ใหม่กว่าเท่านั้นที่ทับได้ ดูจาก data.updatedAt)
CREATE OR REPLACE FUNCTION public.ea_requisition_save(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id text := left(coalesce(p->>'id', ''), 60);
  v_old public.ea_requisitions%rowtype;
BEGIN
  IF v_id = '' OR jsonb_typeof(p->'data') <> 'object' THEN RAISE EXCEPTION 'Invalid requisition'; END IF;
  IF length((p->'data')::text) > 200000 THEN RAISE EXCEPTION 'Requisition too large'; END IF;
  SELECT * INTO v_old FROM public.ea_requisitions WHERE id = v_id FOR UPDATE;
  IF FOUND AND coalesce(v_old.data->>'updatedAt', '') > coalesce(p->'data'->>'updatedAt', '') THEN
    RETURN jsonb_build_object('id', v_id, 'kept', 'server');   -- ฝั่งฐานข้อมูลใหม่กว่า ไม่ทับ
  END IF;
  INSERT INTO public.ea_requisitions (id, req_no, status, data, created_at, updated_at)
  VALUES (v_id, left(coalesce(p->>'no', ''), 40), left(coalesce(p->>'status', 'sent'), 20), p->'data',
          coalesce(nullif(p->'data'->>'createdAt', '')::timestamptz, now()), now())
  ON CONFLICT (id) DO UPDATE SET req_no = EXCLUDED.req_no, status = EXCLUDED.status, data = EXCLUDED.data, updated_at = now();
  RETURN jsonb_build_object('id', v_id, 'kept', 'client');
END;
$$;

REVOKE ALL ON FUNCTION public.ea_requisition_save(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_requisition_save(jsonb) TO anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'ea_requisitions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ea_requisitions;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 1 แถว
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ea_requisitions';
