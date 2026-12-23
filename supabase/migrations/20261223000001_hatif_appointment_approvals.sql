-- Dual-Approval Appointment & Site-Visit Scheduling for Hatif AI Reply
CREATE SEQUENCE IF NOT EXISTS public.crm_appointment_code_seq START 1;

CREATE TABLE IF NOT EXISTS public.crm_appointment_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_code TEXT NOT NULL UNIQUE DEFAULT ('M' || nextval('public.crm_appointment_code_seq')::text),
  lead_id TEXT NOT NULL,
  customer_name TEXT,
  canonical_phone TEXT NOT NULL,
  client_tier TEXT NOT NULL DEFAULT 'A' CHECK (client_tier IN ('A', 'B', 'C')),
  appointment_type TEXT NOT NULL CHECK (appointment_type IN ('VIRTUAL', 'OFFICE', 'SITE_VISIT')),
  status TEXT NOT NULL DEFAULT 'AWAITING_OWNER_INIT' CHECK (status IN (
    'AWAITING_CLIENT_TYPE',
    'AWAITING_OWNER_INIT',
    'AWAITING_OWNER_SLOT',
    'AWAITING_CLIENT_CONFIRM',
    'CONFIRMED',
    'REJECTED_BY_OWNER',
    'CANCELLED_BY_OWNER',
    'CLIENT_DECLINED',
    'EXPIRED'
  )),
  request_summary_ar TEXT,
  property_hint TEXT,
  scheduled_date DATE,
  start_time TIME,
  end_time TIME,
  owner_phone TEXT NOT NULL DEFAULT '966530656998',
  owner_init_approved_at TIMESTAMPTZ,
  owner_slot_approved_at TIMESTAMPTZ,
  sent_to_client_at TIMESTAMPTZ,
  client_confirmed_at TIMESTAMPTZ,
  hold_expires_at TIMESTAMPTZ,
  last_owner_prompt_at TIMESTAMPTZ,
  rejection_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce max 1 confirmed evening slot (virtual, office, or site visit) per Riyadh day
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_appointments_confirmed_day
  ON public.crm_appointment_requests (scheduled_date)
  WHERE status = 'CONFIRMED' AND scheduled_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_crm_appointments_owner_status
  ON public.crm_appointment_requests (owner_phone, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_crm_appointments_phone_status
  ON public.crm_appointment_requests (canonical_phone, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_crm_appointments_date_status
  ON public.crm_appointment_requests (scheduled_date, status);

CREATE OR REPLACE FUNCTION public.set_crm_appointment_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_crm_appointments_updated_at ON public.crm_appointment_requests;
CREATE TRIGGER trg_crm_appointments_updated_at
  BEFORE UPDATE ON public.crm_appointment_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_crm_appointment_updated_at();

ALTER TABLE public.crm_appointment_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_appointments_service_all ON public.crm_appointment_requests;
CREATE POLICY crm_appointments_service_all
  ON public.crm_appointment_requests
  FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS crm_appointments_auth_read ON public.crm_appointment_requests;
CREATE POLICY crm_appointments_auth_read
  ON public.crm_appointment_requests
  FOR SELECT TO authenticated
  USING (true);

GRANT SELECT ON public.crm_appointment_requests TO authenticated;
GRANT ALL ON public.crm_appointment_requests TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.crm_appointment_code_seq TO service_role;

NOTIFY pgrst, 'reload schema';
