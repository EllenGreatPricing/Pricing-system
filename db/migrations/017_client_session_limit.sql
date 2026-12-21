-- 017 Spec 1.4 (8): restrictions against sharing a client account. A client account may be
-- signed in on a limited number of devices at once (CLIENT_MAX_SESSIONS); a new sign-in past
-- the limit ends the oldest session. Its token is marked 'evicted' so that, when that device
-- next tries to refresh, it is simply signed out, not treated as a stolen token (which would
-- sign out every session of the account, the new one included).
ALTER TABLE refresh_tokens ADD COLUMN revoke_reason text;
CREATE INDEX refresh_tokens_live ON refresh_tokens (account_type, account_id) WHERE revoked_at IS NULL;
