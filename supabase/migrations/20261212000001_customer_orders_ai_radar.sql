ALTER TABLE public.customer_orders
  ADD COLUMN IF NOT EXISTS canonical_phone TEXT,
  ADD COLUMN IF NOT EXISTS crm_lead_id UUID,
  ADD COLUMN IF NOT EXISTS sensing_status TEXT NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN IF NOT EXISTS source_channel TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS desired_districts TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS rooms_min INT,
  ADD COLUMN IF NOT EXISTS payment_preference TEXT,
  ADD COLUMN IF NOT EXISTS policy_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS urgency_tier TEXT NOT NULL DEFAULT 'WARM',
  ADD COLUMN IF NOT EXISTS intent_confidence INT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS completeness_score INT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS missing_fields TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS ai_summary_ar TEXT,
  ADD COLUMN IF NOT EXISTS evidence_quotes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS recommended_next_action_ar TEXT,
  ADD COLUMN IF NOT EXISTS draft_whatsapp_reply_ar TEXT,
  ADD COLUMN IF NOT EXISTS assigned_agent_id UUID,
  ADD COLUMN IF NOT EXISTS assigned_agent_name TEXT,
  ADD COLUMN IF NOT EXISTS human_locked_fields TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS last_sensed_activity_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_action_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS changelog JSONB NOT NULL DEFAULT '[]'::jsonb;
UPDATE public.customer_orders SET canonical_phone = public.normalize_saudi_phone(customer_phone) WHERE canonical_phone IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_co_active_phone_type ON public.customer_orders (canonical_phone, order_type)
  WHERE canonical_phone IS NOT NULL AND status NOT IN ('completed','cancelled','منجز','ملغي');
CREATE TABLE IF NOT EXISTS public.customer_order_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), canonical_phone TEXT UNIQUE NOT NULL,
  primary_lead_id UUID, customer_name TEXT, contact_role TEXT NOT NULL, sensing_status TEXT NOT NULL,
  source_channel TEXT NOT NULL DEFAULT 'WHATSAPP', intent_confidence INT NOT NULL DEFAULT 0,
  completeness_score INT NOT NULL DEFAULT 0, ambiguity_flag BOOLEAN NOT NULL DEFAULT FALSE,
  ai_payload JSONB NOT NULL DEFAULT '{}'::jsonb, evidence_quotes JSONB NOT NULL DEFAULT '[]'::jsonb,
  draft_whatsapp_reply_ar TEXT, linked_order_id UUID REFERENCES public.customer_orders(id) ON DELETE SET NULL,
  routed_lessor_id UUID REFERENCES public.lessors(id) ON DELETE SET NULL,
  routed_brokerage_agreement_id UUID REFERENCES public.brokerage_agreements(id) ON DELETE SET NULL,
  last_processed_activity_at TIMESTAMPTZ, human_override_role TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.customer_order_signals ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='customer_order_signals' AND policyname='employee_operations') THEN
    CREATE POLICY employee_operations ON public.customer_order_signals FOR ALL TO authenticated USING (portal_private.has_role('EMPLOYEE')) WITH CHECK (portal_private.has_role('EMPLOYEE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='customer_order_signals' AND policyname='executive_all') THEN
    CREATE POLICY executive_all ON public.customer_order_signals FOR ALL TO authenticated USING (portal_private.is_executive()) WITH CHECK (portal_private.is_executive());
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_lessors_phone_norm ON public.lessors (public.normalize_saudi_phone(phone));
ALTER TABLE public.brokerage_agreements ADD COLUMN IF NOT EXISTS supply_intake_stage TEXT;
NOTIFY pgrst, 'reload schema';
