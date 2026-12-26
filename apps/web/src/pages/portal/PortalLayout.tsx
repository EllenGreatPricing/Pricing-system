import { Navigate, Outlet, useNavigate } from 'react-router';
import { BookOpenCheck, ChefHat, FileText, FolderOpen, Home, ShoppingBasket } from 'lucide-react';
import { AppShell } from '../../components/AppShell';
import { useQueryClient } from '@tanstack/react-query';
import { endSession, useSessionKind } from '../../lib/api';
import { useMe, type ClientMe } from '../../lib/scope';
import { date, setCurrency } from '../../lib/format';
import { ErrorBanner, Loading } from '../../components/ui';

const NAV = [
  { to: '/portal', label: 'Home', icon: Home, end: true },
  { to: '/portal/recipes', label: 'Dishes & prices', short: 'Dishes', icon: ChefHat },
  { to: '/portal/ingredients', label: 'Ingredients', icon: ShoppingBasket },
  { to: '/portal/sales', label: 'Sales', icon: BookOpenCheck },
  { to: '/portal/reports', label: 'Reports', icon: FileText },
  { to: '/portal/documents', label: 'Documents', icon: FolderOpen },
];

export function PortalLayout() {
  const kind = useSessionKind();
  const me = useMe<ClientMe>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  if (kind !== 'client') return <Navigate to="/login" replace />;

  const signOut = async () => {
    await endSession();
    qc.clear();
    navigate('/login');
  };

  const b = me.data?.business;
  if (b) setCurrency(b.currency);
  const paused = me.data && !me.data.canEdit;

  return (
    <AppShell
      home="/portal"
      product="Food costing"
      context={b?.business_name}
      account={{ name: b?.client_name ?? 'Your account', detail: b?.business_name ?? '' }}
      sections={[{ items: NAV }]}
      search={NAV.map((i) => ({ to: i.to, label: i.label, hint: 'Page' }))}
      notice={paused && b ? <PausedNotice workspace={b.workspace_status} licence={b.licence_status} starts={b.licence_starts_on} expires={b.licence_expires_on} /> : undefined}
      onSignOut={signOut}
    >
      {me.error ? <ErrorBanner error={me.error} /> : !me.data ? <Loading /> : <Outlet />}
    </AppShell>
  );
}

function PausedNotice({ workspace, licence, starts, expires }: { workspace: string; licence: string; starts: string | null; expires: string | null }) {
  let reason: string;
  if (workspace === 'suspended') reason = 'your workspace is reactivated';
  else if (licence === 'expired' || (expires && new Date(expires) < new Date())) reason = `your licence is renewed (it expired ${date(expires)})`;
  else if (licence === 'suspended') reason = 'your licence is reinstated';
  else if (starts && starts > new Date().toISOString().slice(0, 10)) reason = `your licence starts on ${date(starts)}`;
  else reason = 'your licence is active';
  return <>You can view everything, but changes are paused until {reason}. Your consultant can help with this.</>;
}
