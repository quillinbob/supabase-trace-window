CREATE TABLE public.traces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  name text,
  source text CHECK (source IN ('auto','manual')),
  service text DEFAULT 'rest',
  method text,
  path text,
  status int,
  duration_ms numeric,
  trace_id text
);
GRANT SELECT, INSERT ON public.traces TO anon, authenticated;
ALTER TABLE public.traces ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can read traces" ON public.traces FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Anyone can add traces" ON public.traces FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE INDEX traces_created_at_idx ON public.traces (created_at DESC);
ALTER PUBLICATION supabase_realtime ADD TABLE public.traces;