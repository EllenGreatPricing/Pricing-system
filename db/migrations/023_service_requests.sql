-- 023 Development task B: food costing requests from the website, their payments, and the
-- business account created once a payment is verified.

-- ── 1. Requests ──────────────────────────────────────────────────────────────
-- One row per request sent by the website. `external_id` is the website's own id for the
-- submission: sending the same request twice finds the row that is already here.
CREATE SEQUENCE service_request_ref_seq;
CREATE TABLE service_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- What staff and the client quote: FCR-00001. Also the first part of every payment reference.
  reference             text NOT NULL UNIQUE DEFAULT ('FCR-' || lpad(nextval('service_request_ref_seq')::text, 5, '0')),
  external_id           text NOT NULL UNIQUE CHECK (length(external_id) BETWEEN 8 AND 100),
  source                text NOT NULL,
  status                text NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'under_review', 'awaiting_client_response', 'approved', 'awaiting_payment',
    'payment_confirmed', 'declined', 'withdrawn')),
  contact_name          text NOT NULL,
  contact_email         text NOT NULL,
  contact_phone         text,
  business_name         text NOT NULL,
  business_type         text,
  product_count         text,
  additional_info       text,
  -- The 15-Minute Audit result, when the client completed it before asking.
  audit                 jsonb,
  -- The request exactly as the website sent it. Never edited.
  payload               jsonb NOT NULL,
  -- What the client is asked to pay, in the smallest unit of the currency (kobo for NGN).
  -- This is the price of the service; it has nothing to do with the business's costing currency.
  fee_amount            bigint CHECK (fee_amount > 0),
  fee_currency          text CHECK (fee_currency ~ '^[A-Z]{3}$'),
  -- The client's private payment link is <address>/pay/<token>; only its hash is kept.
  pay_token_hash        text UNIQUE,
  status_note           text,
  internal_notes        text,
  -- Every status the request has had: [{ at, by, from, to, note }].
  history               jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The business created from this request once its payment was verified.
  business_id           uuid UNIQUE REFERENCES businesses(id) ON DELETE SET NULL,
  -- Why the business could not be created yet, and how many times it has been tried.
  provisioning_error    text,
  provisioning_attempts int NOT NULL DEFAULT 0,
  provisioning_tried_at timestamptz,
  -- Something a person has to look at: a payment that did not match, an account that could not be created.
  attention             text,
  received_at           timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  row_version           int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('service_requests');
CREATE INDEX service_requests_status ON service_requests (status, received_at DESC);

-- ── 2. Payments ──────────────────────────────────────────────────────────────
-- One row per attempt to pay. `reference` is what is sent to Paystack and what comes back.
-- A row is never removed: a payment that failed, was abandoned or did not match is kept.
CREATE TABLE request_payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id        uuid NOT NULL REFERENCES service_requests(id),
  reference         text NOT NULL UNIQUE,
  -- What was asked for.
  amount            bigint NOT NULL CHECK (amount > 0),
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status            text NOT NULL DEFAULT 'initialised' CHECK (status IN ('initialised', 'success', 'failed', 'abandoned', 'flagged')),
  -- What Paystack says was paid.
  paid_amount       bigint,
  paid_currency     text,
  channel           text,
  paid_at           timestamptz,
  provider_status   text,
  flag_reason       text,
  verification      jsonb,
  authorization_url text,
  last_checked_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  row_version       int NOT NULL DEFAULT 1
);
SELECT app.add_touch_trigger('request_payments');
CREATE INDEX request_payments_request ON request_payments (request_id, created_at DESC);
CREATE INDEX request_payments_open ON request_payments (created_at) WHERE status = 'initialised';

-- ── 3. Notifications from Paystack ───────────────────────────────────────────
-- Every notification that arrived with a valid signature, once each (`body_hash`). One that
-- names a payment this system does not know stays here as 'unmatched' until someone resolves it.
CREATE TABLE paystack_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body_hash   text NOT NULL UNIQUE,
  event       text NOT NULL,
  reference   text,
  outcome     text NOT NULL DEFAULT 'received' CHECK (outcome IN ('received', 'processed', 'ignored', 'unmatched', 'failed')),
  detail      text,
  deliveries  int NOT NULL DEFAULT 1,
  payload     jsonb NOT NULL,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES staff_accounts(id),
  resolution  text,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX paystack_events_open ON paystack_events (received_at DESC) WHERE outcome IN ('unmatched', 'failed') AND resolved_at IS NULL;

-- Staff only. Which staff is decided by the rights `requests.view` and `requests.manage`
-- (apps/api/src/lib/rights.ts). Work with no person behind it (a request arriving, a payment
-- being checked) runs with the super_admin context, like the other background jobs.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_requests', 'request_payments', 'paystack_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY staff_only ON %I
      USING (app.ctx_role() IN ('super_admin', 'admin', 'consultant'))
      WITH CHECK (app.ctx_role() IN ('super_admin', 'admin', 'consultant'))$p$, t);
    EXECUTE format('REVOKE ALL ON %I FROM egf_app', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO egf_app', t);
  END LOOP;
END $$;
GRANT USAGE ON SEQUENCE service_request_ref_seq TO egf_app;

-- ── 4. Businesses: ID, review status, where the business came from ───────────
ALTER TABLE businesses ADD COLUMN business_code text UNIQUE;
-- Existing businesses and those added by hand were entered by staff, so they start as reviewed.
-- A business created from a paid request starts as pending_review.
ALTER TABLE businesses ADD COLUMN review_status text NOT NULL DEFAULT 'reviewed' CHECK (review_status IN ('pending_review', 'reviewed'));
ALTER TABLE businesses ADD COLUMN reviewed_at timestamptz;
ALTER TABLE businesses ADD COLUMN reviewed_by uuid REFERENCES staff_accounts(id);
-- UNIQUE: one request can never produce two businesses, however often a payment is announced.
ALTER TABLE businesses ADD COLUMN source_request_id uuid UNIQUE REFERENCES service_requests(id);

-- ── 5. Settings the Super Admin controls ─────────────────────────────────────
-- One row. Everyone may read it; only a Super Admin can change it, and the database enforces that.
CREATE TABLE system_settings (
  id                       boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Business ID format: prefix, separator, then a number padded to `code_digits`.
  -- Off until the format has been agreed and saved; no ID is issued while it is off.
  code_enabled             boolean NOT NULL DEFAULT false,
  code_prefix              text NOT NULL DEFAULT '' CHECK (code_prefix ~ '^[A-Z0-9]{0,8}$'),
  code_separator           text NOT NULL DEFAULT '' CHECK (code_separator IN ('', '-', '/', '.')),
  code_digits              int NOT NULL DEFAULT 4 CHECK (code_digits BETWEEN 1 AND 8),
  code_next                bigint NOT NULL DEFAULT 1 CHECK (code_next >= 1),
  -- Offered when a request is approved; whoever approves can change the amount.
  default_fee_amount       bigint CHECK (default_fee_amount > 0),
  default_fee_currency     text NOT NULL DEFAULT 'NGN' CHECK (default_fee_currency ~ '^[A-Z]{3}$'),
  -- Given to a business created from a request, until whoever reviews it confirms or changes it.
  default_costing_currency text NOT NULL DEFAULT 'NGN' CHECK (default_costing_currency ~ '^[A-Z]{3}$'),
  updated_by               uuid REFERENCES staff_accounts(id),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
INSERT INTO system_settings DEFAULT VALUES;
-- Not FORCEd: app.next_business_code() below runs as the owner and must be able to move the
-- counter whoever is creating the business. The application role is not the owner, so the
-- policies bind it all the same.
ALTER TABLE system_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY settings_read ON system_settings FOR SELECT USING (true);
CREATE POLICY settings_update ON system_settings FOR UPDATE USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
REVOKE ALL ON system_settings FROM egf_app;
GRANT SELECT, UPDATE ON system_settings TO egf_app;

-- The next Business ID in the current format, or NULL while the format is switched off.
-- The settings row is locked, so two businesses created at once never get the same number, and
-- a number already in use (an ID given under an earlier format) is skipped. IDs already given
-- are never changed by this.
CREATE FUNCTION app.next_business_code() RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE
  s system_settings%ROWTYPE;
  n bigint;
  code text;
BEGIN
  SELECT * INTO s FROM system_settings WHERE id FOR UPDATE;
  IF NOT s.code_enabled THEN RETURN NULL; END IF;
  n := s.code_next;
  LOOP
    code := s.code_prefix || s.code_separator || lpad(n::text, s.code_digits, '0');
    n := n + 1;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM businesses b WHERE b.business_code = code);
  END LOOP;
  UPDATE system_settings SET code_next = n WHERE id;
  RETURN code;
END $$;
REVOKE ALL ON FUNCTION app.next_business_code() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_business_code() TO egf_app;
