import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { setTimeZone } from './format';

/** What the API says about this installation. Public and cached for the session. */
export type AppConfig = { emailEnabled: boolean; timezone: string; supportContact: string | null };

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
