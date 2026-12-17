import { useState } from 'react';
import { Outlet, useOutletContext, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useMe, type Scope, type StaffMe } from '../../lib/scope';
import { setCurrency } from '../../lib/format';
import { useDocumentTitle } from '../../lib/title';
import { BandSlotProvider, ErrorBanner, Loading, PageBand, Status } from '../../components/ui';

export type Business = {
  id: string;
  client_name: string;
  business_name: string;
  reg_number: string | null;
  contact_email: string;
  contact_phone: string | null;
  currency: string;
  consultant_name?: string | null;
  consultant_active?: boolean | null;
  engagement_status: string;
  workspace_status: string;
  licence_status: string;
  assigned_consultant_id: string | null;
  internal_notes: string | null;
  row_version: number;
  licence: { starts_on: string; expires_on: string; status: string; history: any[] } | null;
  clientAccount: { id: string; email: string; status: string; last_login_at: string | null } | null;
  adminIds: string[];
};

type Ctx = { scope: Extract<Scope, { kind: 'staff' }>; business: Business; me: StaffMe };

export const useWorkspace = () => useOutletContext<Ctx>();
export const businessKey = (id: string) => ['business', id];

export function BusinessWorkspace() {
  const { businessId } = useParams();
  const me = useMe<StaffMe>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const biz = useQuery({ queryKey: businessKey(businessId!), queryFn: () => api<Business>(`/v1/businesses/${businessId}`) });
  useDocumentTitle(biz.data?.business_name);

  if (biz.error) return <ErrorBanner error={biz.error} />;
  if (!biz.data || !me.data) return <Loading />;
  const b = biz.data;
  // L10: every amount below is in this business's currency. Set before the children render.
  setCurrency(b.currency);
  const scope: Ctx['scope'] = {
    kind: 'staff',
    businessId: b.id,
    role: me.data.role,
    canApproveReports: me.data.role === 'super_admin' || me.data.can_approve_reports,
  };
  const base = `/staff/businesses/${b.id}`;

  return (
    <div className="stack">
      <PageBand
        title={b.business_name}
        sub={b.client_name}
        badges={
          <>
            <Status value={b.engagement_status} />
            <Status value={b.workspace_status} label={`Workspace ${b.workspace_status}`} />
            <Status value={b.licence_status} label={b.licence_status === 'none' ? 'No licence' : `Licence ${b.licence_status}`} />
          </>
        }
        slotRef={setSlot}
        tabs={[
          { to: base, label: 'Overview', end: true },
          { to: `${base}/onboarding`, label: 'Onboarding' },
          { to: `${base}/ingredients`, label: 'Ingredients' },
          { to: `${base}/recipes`, label: 'Recipes & pricing' },
          { to: `${base}/overhead`, label: 'Overhead' },
          { to: `${base}/sales`, label: 'Sales' },
          { to: `${base}/analysis`, label: 'Analysis' },
          { to: `${base}/reports`, label: 'Reports' },
        ]}
      />
      <BandSlotProvider value={slot}>
        <Outlet context={{ scope, business: b, me: me.data } satisfies Ctx} />
      </BandSlotProvider>
    </div>
  );
}
