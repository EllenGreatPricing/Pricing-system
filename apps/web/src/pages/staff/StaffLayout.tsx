import { Navigate, Outlet, useMatch, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, History, Store, Users } from 'lucide-react';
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
  updated_at: string;
};

export const businessesKey = ['businesses'];
export const useBusinesses = (search = '') =>
  useQuery({
    queryKey: [...businessesKey, search],
    queryFn: () => api<{ items: BusinessRow[]; total: number }>(`/v1/businesses?limit=200${search ? `&search=${encodeURIComponent(search)}` : ''}`),
  });

export function StaffLayout() {
  const kind = useSessionKind();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe<StaffMe>();
  const list = useBusinesses();
  const businessId = useMatch('/staff/businesses/:businessId/*')?.params.businessId;

  if (kind !== 'staff') return <Navigate to="/login" replace />;
  if (me.error) return <div className="main"><ErrorBanner error={me.error} /></div>;
  if (!me.data) return <div className="main"><Loading /></div>;

  const signOut = async () => {
    await endSession();
    qc.clear();
    navigate('/login', { replace: true });
  };

  const sections: NavSection[] = [
    {
      items: [
        { to: '/staff', label: 'Businesses', icon: Building2, end: true },
        ...(can.superAdmin(me.data) ? [{ to: '/staff/team', label: 'Team', icon: Users }] : []),
        { to: '/staff/audit', label: 'Activity log', icon: History },
      ],
    },
  ];
  if (list.data && list.data.items.length > 0) {
    sections.push({
      heading: me.data.role === 'consultant' ? 'Assigned to you' : 'Recent businesses',
      items: list.data.items.slice(0, 10).map((b) => ({ to: `/staff/businesses/${b.id}`, label: b.business_name, icon: Store })),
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
