import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { ReportContent } from '../../components/ReportContent';
import { useWorkspace } from './BusinessWorkspace';

type ReportRow = { id: string; type: string; title: string; version_no: number; status: string; approved_at: string | null; released_at: string | null; updated_at: string };
type Report = ReportRow & { content: any; rejection_reason: string | null; snapshot_version_id: string | null };

const TYPES = ['costing', 'pricing', 'profitability', 'menu_engineering', 'summary'];

const NEXT_STEP: Record<string, string> = {
  draft: 'Submit for review to freeze the current figures into this report.',
  review: 'An approver checks the frozen figures, then approves or rejects.',
  approved: 'Approved and saved permanently. Release it to make it visible to the client.',
  released: 'The client can see this report in their portal.',
  rejected: 'Fix the figures, then submit again. The report comes back as a new version.',
};

export function StaffReports() {
  const { business: b, scope } = useWorkspace();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['reports', b.id], queryFn: () => api<{ items: ReportRow[] }>(`/v1/businesses/${b.id}/reports?limit=200`) });

  if (list.error) return <ErrorBanner error={list.error} />;
  if (!list.data) return <Loading />;
  const current = selected ?? list.data.items[0]?.id ?? null;

  return (
    <div className="stack">
      <div className="row-between">
        <p className="muted">Reports move from draft to review, approval and release. The client sees a report only once it is released.</p>
        <Button onClick={() => setCreating(true)}>New report</Button>
      </div>
      {list.data.items.length === 0 ? (
        <Panel><Empty title="No reports yet" action={<Button onClick={() => setCreating(true)}>Start a report</Button>}>A report freezes this business’s costing and pricing at a point in time.</Empty></Panel>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 320px) minmax(0, 1fr)', gap: 16, alignItems: 'start' }} className="reports-grid">
          <Panel flush>
            <table className="table">
              <tbody>
                {list.data.items.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => setSelected(r.id)} aria-selected={r.id === current} style={r.id === current ? { background: 'var(--ok-wash)' } : undefined}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.title}</div>
                      <div className="row small muted" style={{ gap: 8 }}>{humanize(r.type)}, version {r.version_no}</div>
                    </td>
                    <td className="num"><Status value={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          {current && <ReportDetail id={current} businessId={b.id} canApprove={scope.canApproveReports} />}
        </div>
      )}
      <CreateReport open={creating} onClose={() => setCreating(false)} businessId={b.id} onCreated={setSelected} />
    </div>
  );
}

function ReportDetail({ id, businessId, canApprove }: { id: string; businessId: string; canApprove: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const r = useQuery({ queryKey: ['report', id], queryFn: () => api<Report>(`/v1/reports/${id}`) });
  const versions = useQuery({ queryKey: ['report-versions', id], queryFn: () => api<{ items: { id: string; version_no: number; engine_version: string; approved_at: string }[] }>(`/v1/reports/${id}/versions`) });

  const act = useMutation({
    mutationFn: ({ action, body }: { action: string; body?: unknown }) => api(`/v1/reports/${id}/${action}`, { method: 'POST', body }),
    onSuccess: (_d, { action }) => {
      toast(({ submit: 'Submitted for review', approve: 'Report approved', release: 'Report released to the client', reject: 'Report rejected' } as Record<string, string>)[action] ?? 'Done');
      setRejecting(false);
      setReason('');
      qc.invalidateQueries({ queryKey: ['report', id] });
      qc.invalidateQueries({ queryKey: ['report-versions', id] });
      qc.invalidateQueries({ queryKey: ['reports', businessId] });
    },
  });

  if (r.error) return <ErrorBanner error={r.error} />;
  if (!r.data) return <Loading />;
  const rep = r.data;
  const hasContent = rep.content && Object.keys(rep.content).length > 0;

  return (
    <div className="stack">
      <Panel
        title={<div className="stack-sm"><h3>{rep.title}</h3><span className="muted small">{humanize(rep.type)} report, version {rep.version_no}</span></div>}
        actions={
          <>
            {(rep.status === 'draft' || rep.status === 'rejected') && <Button busy={act.isPending} onClick={() => act.mutate({ action: 'submit' })}>Submit for review</Button>}
            {rep.status === 'review' && canApprove && (
              <>
                <Button variant="secondary" onClick={() => setRejecting(true)}>Reject</Button>
                <Button busy={act.isPending} onClick={() => act.mutate({ action: 'approve' })}>Approve</Button>
              </>
            )}
            {rep.status === 'approved' && canApprove && <Button busy={act.isPending} onClick={() => act.mutate({ action: 'release' })}>Release to client</Button>}
          </>
        }
      >
        <div className="stack">
          <div className="row"><Status value={rep.status} /><span className="muted">{NEXT_STEP[rep.status]}</span></div>
          {rep.status === 'review' && !canApprove && <Banner tone="info">Waiting for someone with report approval permission.</Banner>}
          {rep.status === 'rejected' && rep.rejection_reason && <Banner tone="warn">Rejected: {rep.rejection_reason}</Banner>}
          {act.error && <ErrorBanner error={act.error} />}
          {versions.data && versions.data.items.length > 0 && (
            <p className="small muted">
              Approved versions: {versions.data.items.map((v) => `v${v.version_no} on ${dateTime(v.approved_at)} (engine ${v.engine_version})`).join('; ')}
            </p>
          )}
        </div>
      </Panel>
      {hasContent ? (
        <ReportContent content={rep.content} />
      ) : (
        <Panel><Empty title="No figures in this report yet">Submitting it for review takes a snapshot of the current costing and pricing.</Empty></Panel>
      )}
      <Modal open={rejecting} onClose={() => setRejecting(false)} title="Reject this report"
        footer={<><Button variant="secondary" onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" disabled={!reason.trim()} busy={act.isPending} onClick={() => act.mutate({ action: 'reject', body: { reason } })}>Reject report</Button></>}>
        <Field label="What needs fixing?" hint="Visible to staff only.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </div>
  );
}

function CreateReport({ open, onClose, businessId, onCreated }: { open: boolean; onClose: () => void; businessId: string; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState('costing');
  const [title, setTitle] = useState('');
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/v1/reports', { body: { businessId, type, title: title.trim() } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['reports', businessId] });
      onCreated(r.id);
      onClose();
      setTitle('');
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="New report"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!title.trim()} busy={create.isPending} onClick={() => create.mutate()}>Create draft</Button></>}>
      <div className="stack">
        <Field label="Title" hint="The client sees this title once the report is released"><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Menu costing, December 2026" autoFocus /></Field>
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}</Select>
        </Field>
        {create.error && <ErrorBanner error={create.error} />}
      </div>
    </Modal>
  );
}
