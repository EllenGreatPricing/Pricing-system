import { useState } from 'react';
import { Outlet, useOutletContext, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { can, useMe, type Scope, type StaffMe } from '../../lib/scope';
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
  /** The business profile, from the client's onboarding. `country` is a two-letter code. */
  business_type: string | null;
  operating_models: string[];
  country: string | null;
  region: string | null;
  city: string | null;
  address: string | null;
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
  /** The Business ID. Null for a business created before the Super Admin set the format. */
  business_code: string | null;
  review_status: 'pending_review' | 'reviewed';
  reviewed_at: string | null;
  reviewedByName: string | null;
  /** The website request and the payment this business was created from, when it was not added by hand. */
  sourceRequest: {
    id: string; reference: string; source: string; received_at: string;
    payment_reference: string | null; paid_amount: number | null; paid_currency: string | null; paid_at: string | null;
  } | null;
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
    canEdit: can.has(me.data, 'costing.edit'),
  };
  const base = `/staff/businesses/${b.id}`;

  return (
    <div className="stack">
      <PageBand
        title={b.business_name}
        sub={b.business_code ? `${b.business_code} · ${b.client_name}` : b.client_name}
        badges={
          <>
            {b.review_status === 'pending_review' && <Status value="pending_review" label="Pending review" />}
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
