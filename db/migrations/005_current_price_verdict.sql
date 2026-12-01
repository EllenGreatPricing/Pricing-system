-- 005 Verdict at the price the business charges today, alongside the assessed price.
-- Owners must see what is happening now (current price), not only the price being proposed.
ALTER TABLE pricing
  ADD COLUMN current_overhead_amount numeric(18,4),
  ADD COLUMN current_total_cost      numeric(18,4),
  ADD COLUMN current_profit          numeric(18,4),
  ADD COLUMN current_margin_pct      numeric(9,4),
  ADD COLUMN current_status          text;
