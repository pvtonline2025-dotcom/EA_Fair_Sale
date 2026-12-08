-- EA Fair Sale V23: ผลตรวจนับตรงกันทุกเครื่อง • รันซ้ำได้ • รันหลัง V22
--
-- - ea_audit_reviews : รายการ "รอตรวจสอบ" (ขาด/เกิน) + ที่ตรวจสอบแล้ว  (1 แถว = 1 รายการ)
-- - ea_audit_last    : ผลนับล่าสุดของแต่ละสินค้า (ช่อง "ตรวจนับ" ในหน้าสต็อก)
-- - ea_audit_batches : ประวัติการตรวจนับ (AUD-…)
-- แอปอ่านได้ทุกเครื่อง • เขียนผ่าน ea_audit_sync เท่านั้น • ข้อมูลที่แก้ล่าสุดชนะ (ดูจาก updatedAt / at)
-- เปิด Realtime ให้เครื่องอื่นเห็นทันที

BEGIN;

CREATE TABLE IF NOT EXISTS public.ea_audit_reviews (
  id text PRIMARY KEY,
  product_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'review',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ea_audit_reviews_upd ON public.ea_audit_reviews (updated_at DESC);

CREATE TABLE IF NOT EXISTS public.ea_audit_last (
  product_id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  result text NOT NULL DEFAULT 'ok',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ea_audit_batches (
  id text PRIMARY KEY,
  batch_no text NOT NULL DEFAULT '',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ea_audit_batches_created ON public.ea_audit_batches (created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ea_audit_reviews', 'ea_audit_last', 'ea_audit_batches'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)', t || '_read', t);
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

-- p: { reviews: [ {id, pid, status, updatedAt, ...} ], last: { <pid>: {at, result} }, batches: [ {id, batchNo, ...} ] }
CREATE OR REPLACE FUNCTION public.ea_audit_sync(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r jsonb;
  k text;
  v jsonb;
  n_rev int := 0;
  n_last int := 0;
  n_bat int := 0;
  v_id text;
  v_old public.ea_audit_reviews%rowtype;
  v_at timestamptz;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
  IF length(p::text) > 2000000 THEN RAISE EXCEPTION 'Payload too large'; END IF;

  -- รายการรอตรวจสอบ: ใหม่กว่าเท่านั้นที่ทับได้
  IF jsonb_typeof(p->'reviews') = 'array' THEN
    FOR r IN SELECT * FROM jsonb_array_elements(p->'reviews') LOOP
      v_id := left(coalesce(r->>'id', ''), 60);
      CONTINUE WHEN v_id = '' OR jsonb_typeof(r) <> 'object';
      SELECT * INTO v_old FROM public.ea_audit_reviews WHERE id = v_id FOR UPDATE;
      IF FOUND AND coalesce(v_old.data->>'updatedAt', '') > coalesce(r->>'updatedAt', '') THEN CONTINUE; END IF;
      INSERT INTO public.ea_audit_reviews (id, product_id, status, data, created_at, updated_at)
      VALUES (v_id, left(coalesce(r->>'pid', ''), 60), left(coalesce(r->>'status', 'review'), 20), r,
              coalesce(nullif(r->>'countedAt', '')::timestamptz, now()), now())
      ON CONFLICT (id) DO UPDATE SET product_id = EXCLUDED.product_id, status = EXCLUDED.status, data = EXCLUDED.data, updated_at = now();
      n_rev := n_rev + 1;
    END LOOP;
  END IF;

  -- ผลนับล่าสุดต่อสินค้า: เวลานับใหม่กว่าชนะ
  IF jsonb_typeof(p->'last') = 'object' THEN
    FOR k, v IN SELECT * FROM jsonb_each(p->'last') LOOP
      CONTINUE WHEN k = '' OR jsonb_typeof(v) <> 'object';
      v_at := coalesce(nullif(v->>'at', '')::timestamptz, now());
      INSERT INTO public.ea_audit_last (product_id, at, result, updated_at)
      VALUES (left(k, 60), v_at, left(coalesce(v->>'result', 'ok'), 20), now())
      ON CONFLICT (product_id) DO UPDATE SET at = EXCLUDED.at, result = EXCLUDED.result, updated_at = now()
      WHERE public.ea_audit_last.at <= EXCLUDED.at;
      n_last := n_last + 1;
    END LOOP;
  END IF;

  -- ประวัติการตรวจนับ: เพิ่มอย่างเดียว (มีแล้วไม่ทับ)
  IF jsonb_typeof(p->'batches') = 'array' THEN
    FOR r IN SELECT * FROM jsonb_array_elements(p->'batches') LOOP
      v_id := left(coalesce(r->>'id', ''), 60);
      CONTINUE WHEN v_id = '' OR jsonb_typeof(r) <> 'object';
      INSERT INTO public.ea_audit_batches (id, batch_no, data, created_at)
      VALUES (v_id, left(coalesce(r->>'batchNo', ''), 40), r, now())
      ON CONFLICT (id) DO NOTHING;
      n_bat := n_bat + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('reviews', n_rev, 'last', n_last, 'batches', n_bat);
END;
$$;

REVOKE ALL ON FUNCTION public.ea_audit_sync(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ea_audit_sync(jsonb) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ตรวจผล: ควรได้ 3 แถว
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN ('ea_audit_reviews', 'ea_audit_last', 'ea_audit_batches');
