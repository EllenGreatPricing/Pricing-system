import bcrypt from 'bcryptjs';
import { z } from 'zod';

const ROUNDS = 12;

export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(200)
  .refine((p) => /[a-zA-Z]/.test(p) && /\d/.test(p), 'Use letters and at least one number');

export const hashPassword = (plain: string) => bcrypt.hash(plain, ROUNDS);

// Constant-ish work even for unknown accounts, so timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing-0', ROUNDS);
export const verifyPassword = (plain: string, hash: string | null | undefined) =>
  bcrypt.compare(plain, hash ?? DUMMY_HASH).then((ok) => ok && !!hash);

/** Wrong attempts from one address against one account before that pair is locked. */
export const MAX_FAILED_LOGINS = 5;
/**
 * Wrong attempts against one account from all addresses together before the account itself
 * is locked. High enough that knowing an email address is not enough to lock its owner out
 * from one place, low enough to stop guessing spread across many addresses.
 */
export const ACCOUNT_MAX_FAILED_LOGINS = 25;
export const LOCK_MINUTES = 15;
