-- ============================================================
-- NODAAR TEAM HUB — SCHEMA V8: WHATSAPP GROUPS & MANAGEMENT (FIXED)
-- Safe, idempotent script for Supabase SQL Editor.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.whatsapp_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Company-wide',
  channel_id TEXT, -- Stored as text to allow channel slugs or UUIDs without type conflicts
  url TEXT NOT NULL,
  description TEXT,
  access TEXT NOT NULL DEFAULT 'All Members',
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.whatsapp_groups ENABLE ROW LEVEL SECURITY;

-- Idempotent Policies: drop if existing before creating
DROP POLICY IF EXISTS "Allow authenticated read whatsapp_groups" ON public.whatsapp_groups;
CREATE POLICY "Allow authenticated read whatsapp_groups"
  ON public.whatsapp_groups FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow admin all whatsapp_groups" ON public.whatsapp_groups;
CREATE POLICY "Allow admin all whatsapp_groups"
  ON public.whatsapp_groups FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid() AND profiles.access_level = 'Admin'
    )
  );

-- Note: No demo WhatsApp groups are pre-seeded; admins add real organization links as needed.
