import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { setTimeZone } from './format';

/** What the API says about this installation. Public and cached for the session. */
/** area: 'staff' or 'client' when this address serves one side only; 'both' when staff and clients share it. */
export type AppConfig = { area: 'staff' | 'client' | 'both'; emailEnabled: boolean; timezone: string; supportContact: string | null };

/** Where each side signs in. They are separate links, never one page with a switch. */
export const loginPath = (kind: 'staff' | 'client') => (kind === 'staff' ? '/staff/login' : '/login');

export function useAppConfig() {
  return useQuery({
    queryKey: ['app-config'],
    queryFn: async () => {
      const c = await api<AppConfig>('/v1/config', { auth: false });
      setTimeZone(c.timezone);
      return c;
    },
    staleTime: Infinity,
  });
}

/** Who to contact for help, in a sentence: "Ellen Great Consulting (help@…)" or a neutral fallback. */
export const supportText = (c: AppConfig | undefined) => c?.supportContact || 'your Ellen Great Consulting contact';
