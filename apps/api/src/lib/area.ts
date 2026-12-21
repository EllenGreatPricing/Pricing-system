import type { Config } from '../config';

/**
 * Which side of the system an address serves. Staff and clients sign in at different links
 * (/staff/login and /login). When STAFF_BASE_URL names a different host from APP_BASE_URL,
 * they are also on different addresses: the staff host answers staff only, and every other
 * host answers clients only, so the staff console is never reachable from the client address.
 * With one host for both ('both'), only the links differ.
 */
export type Area = 'staff' | 'client' | 'both';

export const staffBaseUrl = (config: Pick<Config, 'APP_BASE_URL' | 'STAFF_BASE_URL'>) => config.STAFF_BASE_URL ?? config.APP_BASE_URL;

export function areaResolver(config: Pick<Config, 'APP_BASE_URL' | 'STAFF_BASE_URL'>) {
  const host = (u: string) => new URL(u).host.toLowerCase();
  const staff = host(staffBaseUrl(config));
  const split = staff !== host(config.APP_BASE_URL);
  return (requestHost: string | undefined): Area => {
    if (!split) return 'both';
    return (requestHost ?? '').toLowerCase().replace(/:(80|443)$/, '') === staff ? 'staff' : 'client';
  };
}
