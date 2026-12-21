import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { dateTime, isPeriod, monthLabel, periodAgo } from '../../lib/format';
import { downloadBlob, downloadCsv, REPORT_TYPES, reportNeedsPeriod, reportToCsv, reportTypeLabel } from '../../lib/reports';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { ReportContent } from '../../components/ReportContent';
import { useConfirm } from '../../components/Confirm';
import { useUnsavedChanges } from '../../lib/unsaved';
import { useDocumentTitle } from '../../lib/title';
import { useWorkspace } from './BusinessWorkspace';

type ReportRow = {
  id: string; series_id: string; type: string; title: string; period: string | null; version_no: number; status: string;
  approved_at: string | null; released_at: string | null; updated_at: string;
};
type Report = ReportRow & { content: any; rejection_reason: string | null; snapshot_version_id: string | null; observations: string | null };
type Version = { id: string; version_no: number; status: string; approved_at: string | null; released_at: string | null; engine_version: string | null };

const NEXT_STEP: Record<string, string> = {
  draft: 'Submit for review to freeze the current figures into this report.',
  review: 'An approver checks the frozen figures, then approves or rejects.',
  approved: 'Approved and saved permanently. Release it to make it visible to the client.',
  released: 'The client can see this report in their portal.',
  rejected: 'Fix the figures, then submit again. The report comes back as a new version.',
};

const describe = (r: { type: string; period: string | null; version_no: number }) =>
  `${reportTypeLabel(r.type)}${r.period ? `, ${monthLabel(r.period)}` : ''}, version ${r.version_no}`;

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
        <Panel><Empty title="No reports yet" action={<Button onClick={() => setCreating(true)}>Start a report</Button>}>A report freezes this business’s figures at a point in time.</Empty></Panel>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 320px) minmax(0, 1fr)', gap: 16, alignItems: 'start' }} className="reports-grid">
          <Panel flush>
            <div className="list-rows">
              {list.data.items.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="list-row"
                  aria-current={r.id === current ? 'true' : undefined}
                  onClick={() => setSelected(r.id)}
                  style={{ width: '100%', textAlign: 'left', border: 0, font: 'inherit', cursor: 'pointer', background: r.id === current ? 'var(--ok-wash)' : 'transparent' }}
                >
                  <span className="list-main"><strong>{r.title}</strong><span>{describe(r)}</span></span>
                  <Status value={r.status} />
                </button>
              ))}
            </div>
          </Panel>
          {/* Keyed by report: nothing typed or shown for one report carries over to the next. */}
          {current && <ReportDetail key={current} id={current} businessId={b.id} businessName={b.business_name} canApprove={scope.canApproveReports} onSelect={setSelected} />}
        </div>
      )}
      <CreateReport open={creating} onClose={() => setCreating(false)} businessId={b.id} onCreated={setSelected} />
    </div>
  );
}

function ReportDetail({ id, businessId, businessName, canApprove, onSelect }: { id: string; businessId: string; businessName: string; canApprove: boolean; onSelect: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirmStep = useConfirm();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const r = useQuery({ queryKey: ['report', id], queryFn: () => api<Report>(`/v1/reports/${id}`) });
  const versions = useQuery({ queryKey: ['report-versions', id], queryFn: () => api<{ items: Version[] }>(`/v1/reports/${id}/versions`) });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['report', id] });
    qc.invalidateQueries({ queryKey: ['report-versions'] });
    qc.invalidateQueries({ queryKey: ['reports', businessId] });
  };

  const act = useMutation({
    mutationFn: async ({ action, body, saveFirst }: { action: string; body?: unknown; saveFirst?: Record<string, unknown> }) => {
      // Audit: typed observations are saved as part of Submit, not lost or made to block it.
      if (saveFirst) await api(`/v1/reports/${id}`, { method: 'PATCH', body: saveFirst });
      return api<Report & { emailDelivered?: boolean; sentTo?: string }>(`/v1/reports/${id}/${action}`, { method: 'POST', body });
    },
    onSuccess: (res, { action }) => {
      // U1: the client is told by email only when the email actually went out.
      const released = res.emailDelivered ? `Report released. ${res.sentTo ?? 'The client'} has been emailed.` : 'Report released. No email was sent: let the client know it is in their portal.';
      toast(({ submit: 'Submitted for review', approve: 'Report approved', release: released, reject: 'Report rejected', revise: `Version ${res.version_no} started as a draft` } as Record<string, string>)[action] ?? 'Done', action === 'release' && !res.emailDelivered ? 'error' : undefined);
      setRejecting(false);
      setReason('');
      refresh();
      if (action === 'revise') onSelect(res.id);
    },
  });

  const [observations, setObservations] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  useEffect(() => { setObservations(null); setPeriod(null); }, [r.data?.updated_at]);
  const draftChanges = () => ({ ...(observations !== null ? { observations: observations.trim() || null } : {}), ...(period !== null ? { period } : {}) });
  const saveDraft = useMutation({
    mutationFn: () => api(`/v1/reports/${id}`, { method: 'PATCH', body: draftChanges() }),
    onSuccess: () => { toast('Report details saved'); refresh(); },
  });

  useDocumentTitle(r.data?.title);
  useUnsavedChanges((observations !== null && observations !== (r.data?.observations ?? '')) || (period !== null && period !== r.data?.period));
  // Spec 3.7: a PDF of the frozen content, marked "not released" until it is. The API records the download.
  // Declared before the early returns below: a hook after them crashed the page (React error #310).
  const pdf = useMutation({
    mutationFn: () => api<Blob>(`/v1/reports/${id}/pdf`, { blob: true }),
    onSuccess: (file) => downloadBlob(`${r.data?.title ?? 'Report'} v${r.data?.version_no ?? ''}.pdf`, file),
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Couldn’t make the PDF. Try again.', 'error'),
  });
  if (r.error) return <ErrorBanner error={r.error} />;
  if (!r.data) return <Loading />;
  const rep = r.data;
  const hasContent = rep.content && Object.keys(rep.content).length > 0;
  const editable = rep.status === 'draft' || rep.status === 'rejected';
  const all = versions.data?.items ?? [];
  const isLatest = all.length === 0 || all[all.length - 1]!.id === rep.id;
  const blockers = act.error instanceof ApiError && act.error.code === 'REPORT_NOT_READY' ? (act.error.fields?.blockers ?? '').split(' | ').filter(Boolean) : null;
  const dirty = (observations !== null && observations !== (rep.observations ?? '')) || (period !== null && period !== rep.period);
  // U2: approving and releasing cannot be undone, so each names exactly what it applies to first.
  const details = [
    { label: 'Business', value: businessName },
    { label: 'Report', value: rep.title },
    { label: 'Version', value: `${rep.version_no}${rep.period ? `, ${monthLabel(rep.period)}` : ''}` },
  ];
  const approve = async () => {
    if (await confirmStep({ title: 'Approve this report?', body: 'The figures are saved permanently as approved. Changing them later needs a new version.', details, confirmLabel: 'Approve report' })) act.mutate({ action: 'approve' });
  };
  const release = async () => {
    if (await confirmStep({ title: 'Release this report to the client?', body: 'The client can see it in their portal straight away and is told by email. This cannot be taken back.', details, confirmLabel: 'Release to client' })) act.mutate({ action: 'release' });
  };
  // M12: downloads are recorded in the activity log before the file is made.
  const recordDownload = (format: 'print' | 'csv') => api(`/v1/reports/${rep.id}/download`, { body: { format } }).catch(() => undefined);

  return (
    <div className="stack">
      <Panel
        title={<div className="stack-sm"><h3>{rep.title}</h3><span className="muted small">{describe(rep)}</span></div>}
        actions={
          <>
            {editable && <Button busy={act.isPending} disabled={dirty && period !== null && !isPeriod(period)} onClick={() => act.mutate({ action: 'submit', saveFirst: dirty ? draftChanges() : undefined })}>Submit for review</Button>}
            {rep.status === 'review' && canApprove && (
              <>
                <Button variant="secondary" onClick={() => setRejecting(true)}>Reject</Button>
                <Button busy={act.isPending} onClick={approve}>Approve</Button>
              </>
            )}
            {rep.status === 'approved' && canApprove && <Button busy={act.isPending} onClick={release}>Release to client</Button>}
            {(rep.status === 'approved' || rep.status === 'released') && isLatest && (
              <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate({ action: 'revise' })}>Start a new version</Button>
            )}
          </>
        }
      >
        <div className="stack">
          <div className="row"><Status value={rep.status} /><span className="muted">{NEXT_STEP[rep.status]}</span></div>
          {rep.status === 'review' && !canApprove && <Banner tone="info">Waiting for someone with report approval permission.</Banner>}
          {rep.status === 'rejected' && rep.rejection_reason && <Banner tone="warn">Rejected: {rep.rejection_reason}</Banner>}
          {!isLatest && <Banner tone="info">This is an earlier version, kept exactly as it was approved. A newer version exists below.</Banner>}
          {blockers ? (
            <Banner tone="error">
              This report cannot be submitted until every figure in it is calculated:
              <ul>{blockers.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </Banner>
          ) : act.error ? <ErrorBanner error={act.error} /> : null}

          {editable && (
            <div className="stack-sm">
              {reportNeedsPeriod(rep.type) && (
                <Field label="Month covered"><Input type="month" style={{ maxWidth: 200 }} value={period ?? rep.period ?? ''} onChange={(e) => setPeriod(e.target.value)} /></Field>
              )}
              <Field label="Observations and recommendations" hint="Shown to the client in the report. Do not put internal notes here.">
                <Textarea rows={4} value={observations ?? rep.observations ?? ''} onChange={(e) => setObservations(e.target.value)} />
              </Field>
              {dirty && (
                <div className="row">
                  <Button size="small" busy={saveDraft.isPending} disabled={period !== null && !isPeriod(period)} onClick={() => saveDraft.mutate()}>Save details</Button>
                  <span className="small muted">Submit for review saves these too.</span>
                </div>
              )}
              <ErrorBanner error={saveDraft.error} />
            </div>
          )}

          {all.length > 1 && (
            <div className="stack-sm">
              <strong className="small">Versions of this report</strong>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {all.map((v) => (
                  <Button key={v.id} size="small" variant={v.id === rep.id ? 'primary' : 'secondary'} aria-current={v.id === rep.id ? 'true' : undefined} onClick={() => onSelect(v.id)}>
                    Version {v.version_no}: {v.status}{v.approved_at ? `, approved ${dateTime(v.approved_at)}` : ''}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {hasContent && (
            <div className="row">
              <Button variant="secondary" size="small" busy={pdf.isPending} onClick={() => pdf.mutate()}>Download PDF</Button>
              <Button variant="secondary" size="small" onClick={async () => { await recordDownload('csv'); downloadCsv(`${rep.title} v${rep.version_no}.csv`, reportToCsv(rep.title, rep.content)); }}>Download spreadsheet (CSV)</Button>
              <Button variant="ghost" size="small" onClick={async () => { await recordDownload('print'); window.print(); }}>Print</Button>
            </div>
          )}
        </div>
      </Panel>
      {hasContent ? (
        <ReportContent content={rep.content} title={rep.title} />
      ) : (
        <Panel><Empty title="No figures in this report yet">Submitting it for review takes a snapshot of the current figures.</Empty></Panel>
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
  const [period, setPeriod] = useState(periodAgo(1));
  const needs = reportNeedsPeriod(type);
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/v1/reports', { body: { businessId, type, title: title.trim(), period: needs ? period : null } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['reports', businessId] });
      onCreated(r.id);
      onClose();
      setTitle('');
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="New report"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!title.trim() || (needs && !isPeriod(period))} busy={create.isPending} onClick={() => create.mutate()}>Create draft</Button></>}>
      <div className="stack">
        <Field label="Title" hint="The client sees this title once the report is released"><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Menu costing, December 2026" autoFocus /></Field>
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value)}>{REPORT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select>
        </Field>
        {needs && <Field label="Month covered" hint="Uses the sales recorded for this month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>}
        {create.error && <ErrorBanner error={create.error} />}
      </div>
    </Modal>
  );
}
