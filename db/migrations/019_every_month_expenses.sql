-- 019 Spec 2.4.2 (audit): a cost paid every month, such as rent, is entered once and recurs from
-- its month onwards, like the other recurring frequencies. 'monthly' keeps its meaning: an
-- amount for that one month only, as entered month by month.
ALTER TABLE expenses DROP CONSTRAINT expenses_frequency_check;
ALTER TABLE expenses ADD CONSTRAINT expenses_frequency_check
  CHECK (frequency IN ('daily', 'weekly', 'fortnightly', 'monthly', 'every_month', 'quarterly', 'annual', 'one_off'));
