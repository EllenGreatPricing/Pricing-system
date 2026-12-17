-- Fix list phase 6: screens.

-- L10: the currency each business trades in; amounts are shown with its symbol.
ALTER TABLE businesses ADD COLUMN currency text NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$');

-- U7: who removed a document, so a restore can name both in the log.
ALTER TABLE documents ADD COLUMN deleted_by uuid;
