-- 029 Engagement timeframe. Onboarding is part of the food costing engagement, not a period of
-- its own, so the business carries the two dates the client is told: when their information is
-- due, and when their results are scheduled. The delivery date is the one given to the client
-- and already allows for internal planning time; no internal buffer is stored or shown.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS info_due_on date;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS delivery_due_on date;
