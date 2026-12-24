import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { dateTime } from '../../lib/format';
import { Button, Empty, ErrorBanner, Loading, PageBand, Panel } from '../../components/ui';

/** Mirrors STAFF_EVENTS in apps/api/src/lib/notify.ts. */
const EVENTS: Record<string, string> = {
  client_registered: 'New client registered',
  information_submitted: 'Onboarding section submitted',
  correction_submitted: 'Corrected onboarding section submitted',
  document_uploaded: 'Document uploaded',
  client_assigned: 'Client assigned to you',
  report_submitted: 'Report submitted for review',
  report_approved: 'Report approved',
  workspace_ready: 'Workspace ready for activation',
  workspace_activated: 'Client workspace activated',
  licence_expiring: 'Client access expiring',
  licence_expired: 'Client access expired',
  account_locked: 'Account locked after failed sign-ins',
  staff_account_created: 'New team member added',
  staff_role_changed: 'Role changed',
  staff_permissions_changed: 'Permissions changed',
  role_rights_changed: 'User permissions changed',
  staff_deactivated: 'Account deactivated',
  staff_reactivated: 'Account reactivated',
  request_received: 'New food costing request',
  request_paid: 'Payment confirmed for a request',
  request_attention: 'A request needs attention',
  payment_unmatched: 'A payment could not be matched to a request',
  business_pending_review: 'New business created: review it',
};

/** Where each event is dealt with. */
const WHERE: Record<string, string> = {
  information_submitted: 'onboarding', correction_submitted: 'onboarding', document_uploaded: 'onboarding', workspace_ready: 'onboarding',
  report_submitted: 'reports', report_approved: 'reports',
};

type Note = { id: string; event: string; payload: Record<string, any> | null; business_id: string | null; business_name: string | null; created_at: string; read_at: string | null };
export const notificationsKey = ['notifications'];

/** The unread count for the navigation; checked once a minute. */
export const useUnreadCount = (enabled: boolean) =>
  useQuery({
    queryKey: [...notificationsKey, 'unread'],
    enabled,
    refetchInterval: 60_000,
    queryFn: () => api<{ unread: number }>('/v1/notifications?unread=true&limit=1').then((r) => r.unread),
  });

function detail(n: Note): string | null {
  const p = n.payload ?? {};
  if (n.event === 'document_uploaded' && p.filename) return p.filename;
  if ((n.event === 'information_submitted' || n.event === 'correction_submitted') && p.section) return String(p.sectionTitle ?? p.section).replace(/_/g, ' ');
  if ((n.event === 'licence_expiring' || n.event === 'licence_expired') && p.expiresOn) return `Licence ends ${p.expiresOn}`;
  if (n.event === 'account_locked' && p.email) return p.email;
  if ((n.event.startsWith('staff_') || n.event === 'role_rights_changed' || n.event.startsWith('request_') || n.event === 'payment_unmatched' || n.event === 'business_pending_review') && p.summary) return p.summary;
  if (p.title) return p.title;
  return null;
}

/** Fix list M9: what has happened that needs this staff member's attention. */
export function Notifications() {
  const qc = useQueryClient();
  const me = useMe<StaffMe>();
  // Account changes open the Team page for those who manage it; for the person concerned they are information only.
  const teamLink = me.data && can.manageTeam(me.data) ? '/staff/team' : null;
  const list = useQuery({ queryKey: [...notificationsKey, 'list'], queryFn: () => api<{ items: Note[]; unread: number }>('/v1/notifications?limit=100') });
  const refresh = () => qc.invalidateQueries({ queryKey: notificationsKey });
  const read = useMutation({ mutationFn: (id: string) => api(`/v1/notifications/${id}/read`, { method: 'POST' }), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: () => api('/v1/notifications/read-all', { method: 'POST' }), onSuccess: refresh });

  return (
    <div className="stack">
      <PageBand
        title="Notifications"
        sub="Submissions, uploads, reports waiting for review and licences about to end, for the businesses you work on, and changes to team accounts that concern you."
        actions={!!list.data?.unread && <Button variant="secondary" busy={readAll.isPending} onClick={() => readAll.mutate()}>Mark all as read</Button>}
      />
      <Panel flush>
        {list.error ? <div className="panel-body"><ErrorBanner error={list.error} /></div> : !list.data ? <div className="panel-body"><Loading /></div> : list.data.items.length === 0 ? (
          <Empty title="Nothing new">You are told here when a client submits onboarding, uploads a document, a report needs review or a licence is about to end.</Empty>
        ) : (
          <div className="list-rows">
            {list.data.items.map((n) => {
              const requests = me.data && can.has(me.data, 'requests.view');
              const to = n.event.startsWith('request_') ? (requests && n.payload?.requestId ? `/staff/requests/${n.payload.requestId}` : null)
                : n.event === 'payment_unmatched' ? (requests ? '/staff/requests' : null)
                : n.business_id ?`/staff/businesses/${n.business_id}${WHERE[n.event] ? `/${WHERE[n.event]}` : ''}` : n.event === 'role_rights_changed' ? '/staff/roles' : n.event === 'account_locked' || n.event.startsWith('staff_') ? teamLink : null;
              const d = detail(n);
              return (
                <div key={n.id} className="list-row" style={{ background: n.read_at ? undefined : 'var(--ok-wash)' }}>
                  <span className="list-main">
                    <strong>{EVENTS[n.event] ?? n.event.replace(/_/g, ' ')}{n.business_name ? `: ${n.business_name}` : ''}</strong>
                    <span className="small muted">{dateTime(n.created_at)}{d ? ` · ${d}` : ''}</span>
                  </span>
                  <span className="row">
                    {to && <Link to={to} onClick={() => !n.read_at && read.mutate(n.id)}>Open</Link>}
                    {!n.read_at && <Button variant="ghost" size="small" onClick={() => read.mutate(n.id)}>Mark read</Button>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
