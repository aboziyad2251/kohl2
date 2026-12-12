# Kohl Real Estate ERP (`kohl2`) — Engineering Guardrails
- **Stack:** Next.js 14 App Router, TypeScript, Tailwind CSS, self-hosted Supabase (`supabase-db`), Docker (`kohl_crm_app`).
- **Database Safety:** All SQL migrations in `supabase/migrations/` must be strictly additive and idempotent (`IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`). Never drop/alter `public.v_unified_lead_intelligence` (used by `match.kohlestate-ksa.online`) or break `portal_private` foreign keys on `public.customer_orders`.
- **REGA/FAL Supply Rule:** Never auto-insert unverified owner units into `public.properties`. Owner supply enters via `public.lessors` + draft `public.brokerage_agreements` (`property_id = NULL`, `ejar_status = 'بانتظار الاعتماد'`, `ejar_sync_status = 'UNLINKED'`).
- **Hatif & WhatsApp Safety:** Zero automatic outbound WhatsApp sending from new modules. Always preserve `HATIF_AUTO_REPLY_ENABLED`, `lib/integrations/hatifAiResponder.ts`, and the 4-hour post-employee silence guard.
- **AI Failover:** Use `GEMINI_API_KEY` with failover order: `gemini-flash-lite-latest` -> `gemini-3.1-flash-lite` -> `gemini-3-flash-preview` -> `gemini-flash-latest`.
- **Code Rules:** `json()` in `lib/portal/server.ts` accepts 1 argument only. Always run `npm run build` before finishing any task.
- **Workflow:** Always create a new feature branch (never edit directly on `main`) and present an implementation plan for review before writing code.
