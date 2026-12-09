-- =========================================================================
-- 高雄紅線找房 AI Agent (R11-R13) — Supabase 資料表與 RLS 安全策略
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.kh_house_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  community_name TEXT NOT NULL,
  mrt_station TEXT NOT NULL CHECK (mrt_station IN ('R11 高雄車站', 'R12 後驛', 'R13 凹子底')),
  walk_minutes INTEGER NOT NULL CHECK (walk_minutes > 0),
  district TEXT NOT NULL,
  address TEXT NOT NULL,
  builder TEXT,
  total_price_wan INTEGER NOT NULL CHECK (total_price_wan > 0),
  unit_price_wan NUMERIC(5,1),
  building_age_years NUMERIC(4,1) NOT NULL DEFAULT 1.0,
  building_type TEXT NOT NULL DEFAULT '電梯大樓',
  has_flat_parking BOOLEAN NOT NULL DEFAULT true,
  parking_note TEXT,
  layout TEXT NOT NULL,
  total_ping NUMERIC(5,1),
  total_units INTEGER,
  floor_info TEXT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  leju_url TEXT,
  url_591 TEXT,
  highlights TEXT[],
  risks TEXT[],
  status TEXT NOT NULL DEFAULT '待看屋' CHECK (status IN ('待看屋', '已預約', '已看屋', '列為首選', '淘汰')),
  added_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  added_by_name TEXT DEFAULT 'AI Agent 精選',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.kh_house_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES public.kh_house_listings(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  member_name TEXT NOT NULL,
  vote TEXT NOT NULL DEFAULT '值得看屋' CHECK (vote IN ('推薦首選', '值得看屋', '暫不考慮')),
  score_location INTEGER NOT NULL DEFAULT 4 CHECK (score_location BETWEEN 1 AND 5),
  score_price INTEGER NOT NULL DEFAULT 4 CHECK (score_price BETWEEN 1 AND 5),
  score_layout INTEGER NOT NULL DEFAULT 4 CHECK (score_layout BETWEEN 1 AND 5),
  score_parking INTEGER NOT NULL DEFAULT 4 CHECK (score_parking BETWEEN 1 AND 5),
  score_living INTEGER NOT NULL DEFAULT 4 CHECK (score_living BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.kh_house_ai_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  member_name TEXT DEFAULT '家庭成員',
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.kh_house_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kh_house_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kh_house_ai_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "kh_house_listings_select_all" ON public.kh_house_listings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "kh_house_listings_insert_auth" ON public.kh_house_listings FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "kh_house_listings_update_auth" ON public.kh_house_listings FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "kh_house_listings_delete_auth" ON public.kh_house_listings FOR DELETE TO authenticated USING (true);

CREATE POLICY "kh_house_reviews_select_all" ON public.kh_house_reviews FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "kh_house_reviews_insert_auth" ON public.kh_house_reviews FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "kh_house_reviews_delete_own" ON public.kh_house_reviews FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "kh_house_ai_logs_select_all" ON public.kh_house_ai_logs FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "kh_house_ai_logs_insert_auth" ON public.kh_house_ai_logs FOR INSERT TO authenticated WITH CHECK (true);
