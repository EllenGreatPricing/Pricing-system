import { Navigate, Outlet, useMatch, useNavigate } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Building2, History, Users } from 'lucide-react';
import { useUnreadCount } from './Notifications';
import { api, endSession, useSessionKind } from '../../lib/api';
import { humanize } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { ErrorBanner, Loading } from '../../components/ui';
import { AppShell, type NavSection } from '../../components/AppShell';

export type BusinessRow = {
  id: string;
  client_name: string;
  business_name: string;
  engagement_status: string;
  workspace_status: string;
  licence_status: string;
  assigned_consultant_id: string | null;
  consultant_name: string | null;
  consultant_active: boolean | null;
  currency: string;
  updated_at: string;
};

export const businessesKey = ['businesses'];
export const useBusinesses = (search = '', enabled = true) =>
  useQuery({
    queryKey: [...businessesKey, search],
    enabled,
    // Keep the current rows on screen while a new search loads.
    placeholderData: keepPreviousData,
    queryFn: () => api<{ items: BusinessRow[]; total: number }>(`/v1/businesses?limit=200${search ? `&search=${encodeURIComponent(search)}` : ''}`),
  });

export function StaffLayout() {
  const kind = useSessionKind();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe<StaffMe>();
  // Only a staff session asks for the staff list; anyone else is redirected below.
  const list = useBusinesses('', kind === 'staff');
  const unread = useUnreadCount(kind === 'staff');
  const businessId = useMatch('/staff/businesses/:businessId/*')?.params.businessId;

  if (kind !== 'staff') return <Navigate to="/staff/login" replace />;
  if (me.error) return <div className="main"><ErrorBanner error={me.error} /></div>;
  if (!me.data) return <div className="main"><Loading /></div>;

  const signOut = async () => {
    await endSession();
    qc.clear();
    navigate('/staff/login', { replace: true });
  };

  const sections: NavSection[] = [
    {
      items: [
        { to: '/staff', label: 'Businesses', icon: Building2, end: true },
        ...(can.superAdmin(me.data) ? [{ to: '/staff/team', label: 'Team', icon: Users }] : []),
        { to: '/staff/notifications', label: unread.data ? `Notifications (${unread.data})` : 'Notifications', short: 'Alerts', icon: Bell },
        { to: '/staff/audit', label: 'Activity log', short: 'Activity', icon: History },
      ],
    },
  ];
  if (list.data && list.data.items.length > 0) {
    sections.push({
      heading: me.data.role === 'consultant' ? 'Assigned to you' : 'Recent businesses',
      items: list.data.items.slice(0, 10).map((b) => ({ to: `/staff/businesses/${b.id}`, label: b.business_name })),
    });
  }
  const current = businessId ? list.data?.items.find((b) => b.id === businessId)?.business_name : undefined;

  return (
    <AppShell
      home="/staff"
      product="Costing console"
      context={current}
      account={{ name: me.data.full_name, detail: humanize(me.data.role) }}
      sections={sections}
      onSignOut={signOut}
    >
      <Outlet />
    </AppShell>
  );
}
