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

/**
 * Development task 01, sections 8 to 10: people are given the branded address only. A page
 * opened at any other address this service answers on (the hosting platform's own, such as
 * *.onrender.com) is sent to the same page at the branded address. Returns where to send the
 * visitor, or null when the request is already at a branded address or is not for a page.
 * The API (/v1) and /health are never redirected: the platform's health check must keep working.
 */
export function brandedAddressRedirect(config: Pick<Config, 'APP_BASE_URL' | 'STAFF_BASE_URL'>) {
  const app = new URL(config.APP_BASE_URL);
  const staff = new URL(staffBaseUrl(config));
  const known = new Set([app.host.toLowerCase(), staff.host.toLowerCase()]);
  return (requestHost: string | undefined, url: string): string | null => {
    const host = (requestHost ?? '').toLowerCase().replace(/:(80|443)$/, '');
    if (!host || known.has(host)) return null;
    const pathname = url.split('?')[0]!;
    if (pathname === '/health' || pathname === '/v1' || pathname.startsWith('/v1/')) return null;
    // A path that cannot be mistaken for another site (no "//host", no backslashes).
    if (!/^\/(?![\/\\])[^\\]*$/.test(url)) return app.origin + '/';
    const base = pathname === '/staff' || pathname.startsWith('/staff/') ? staff : app;
    return base.origin + url;
  };
}
