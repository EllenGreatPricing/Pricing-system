import { Navigate, Outlet, useMatch, useNavigate } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Building2, History, Inbox, Settings, ShieldCheck, Users } from 'lucide-react';
import { useUnreadCount } from './Notifications';
import { useNewRequests } from './Requests';
import { api, endSession, useSessionKind } from '../../lib/api';
import { roleLabel } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { ErrorBanner, Loading } from '../../components/ui';
import { AppShell, type NavSection, type SearchItem } from '../../components/AppShell';

export type BusinessRow = {
  id: string;
  /** The Business ID. Null for a business created before the Super Admin set the format. */
  business_code: string | null;
  review_status: 'pending_review' | 'reviewed';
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
  const seesRequests = kind === 'staff' && !!me.data && can.has(me.data, 'requests.view');
  const waiting = useNewRequests(seesRequests);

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
        // Food costing requests from the website; the number is what is waiting for someone.
        ...(seesRequests ? [{ to: '/staff/requests', label: waiting.data ? `Requests (${waiting.data})` : 'Requests', short: 'Requests', icon: Inbox }] : []),
        ...(can.manageTeam(me.data) ? [{ to: '/staff/team', label: 'Team', icon: Users }] : []),
        // What each role may do is the Super Admin's to decide.
        ...(can.superAdmin(me.data) ? [{ to: '/staff/roles', label: 'User access and permissions', short: 'Access', icon: ShieldCheck }] : []),
        { to: '/staff/notifications', label: unread.data ? `Notifications (${unread.data})` : 'Notifications', short: 'Alerts', icon: Bell },
        ...(can.has(me.data, 'audit.view') ? [{ to: '/staff/audit', label: 'Activity log', short: 'Activity', icon: History }] : []),
        ...(can.superAdmin(me.data) ? [{ to: '/staff/settings', label: 'Settings', icon: Settings }] : []),
      ],
    },
  ];
  if (list.data && list.data.items.length > 0) {
    sections.push({
      heading: me.data.role === 'consultant' ? 'Assigned to you' : 'Recent businesses',
      items: list.data.items.slice(0, 10).map((b) => ({ to: `/staff/businesses/${b.id}`, label: b.business_name })),
    });
  }
  // The top-bar search looks through the pages this person can open and the businesses they can see.
  const search: SearchItem[] = [
    ...sections[0]!.items.map((i) => ({ to: i.to, label: i.label.replace(/ \(\d+\)$/, ''), hint: 'Page' })),
    ...(list.data?.items ?? []).map((b) => ({ to: `/staff/businesses/${b.id}`, label: b.business_name, hint: [b.business_code, b.client_name].filter(Boolean).join(' · ') })),
  ];
  const current = businessId ? list.data?.items.find((b) => b.id === businessId)?.business_name : undefined;

  return (
    <AppShell
      home="/staff"
      product="Staff"
      context={current}
      account={{ name: me.data.full_name, detail: roleLabel(me.data.role) }}
      sections={sections}
      search={search}
      searchLabel="Search businesses and pages"
      alerts={{ to: '/staff/notifications', unread: unread.data ?? 0 }}
      onSignOut={signOut}
    >
      <Outlet />
    </AppShell>
  );
}
