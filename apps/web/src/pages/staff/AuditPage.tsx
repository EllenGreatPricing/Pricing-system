import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { useMe, type StaffMe } from '../../lib/scope';
import { Button, Empty, ErrorBanner, Field, Input, Loading, PageBand, Panel, Select, Status } from '../../components/ui';
import { useBusinesses } from './StaffLayout';
import { useDirectory } from './Overview';

// U8: action groups to filter by. A trailing dot matches every action in the group.
const ACTIONS = [
  ['staff.login', 'Staff sign-ins'], ['client.login', 'Client sign-ins'], ['business.', 'Business records'], ['workspace.', 'Workspace changes'],
  ['licence.', 'Licences'], ['submission.', 'Onboarding sections'], ['document.', 'Documents'], ['ingredient.', 'Ingredients'],
  ['recipe.', 'Recipes'], ['pricing.', 'Prices'], ['expense.', 'Expenses'], ['recalculate', 'Recalculations'], ['report.', 'Reports'],
  ['staff.', 'Staff accounts'], ['role.', 'User permissions'], ['client_account.', 'Client accounts'], ['export.', 'Exports'],
] as const;

type Entry = { id: string; at: string; actor_type: string; actor_id: string | null; business_id: string | null; action: string; entity: string | null; entity_id: string | null; outcome: string; ip: string | null; before: unknown; after: unknown };

const PAGE = 50;

export function AuditPage() {
  const me = useMe<StaffMe>();
  const biz = useBusinesses();
  const [businessId, setBusinessId] = useState('');
  const [entity, setEntity] = useState('');
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const dir = useDirectory();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);

  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (businessId) qs.set('business_id', businessId);
  if (entity) qs.set('entity', entity);
  if (actor) qs.set('actor_id', actor);
  if (action) qs.set('action', action);
  if (from) qs.set('from', new Date(`${from}T00:00:00`).toISOString());
  if (to) qs.set('to', new Date(`${to}T23:59:59`).toISOString());
  const q = useQuery({ queryKey: ['audit', qs.toString()], queryFn: () => api<{ items: Entry[] }>(`/v1/audit?${qs}`) });
  const bizName = (id: string | null) => (id ? biz.data?.items.find((b) => b.id === id)?.business_name ?? 'Removed or other business' : '—');

  const scopeNote =
    me.data?.role === 'super_admin' ? 'Every recorded action across the system.'
      : me.data?.role === 'admin' ? 'Actions on every business, plus your own.'
        : 'Your own actions.';

  return (
    <div className="stack">
      <PageBand title="Activity log" sub={`${scopeNote} Entries can’t be edited or deleted.`} />
      <Panel>
        <div className="grid-form">
          <Field label="Business">
            <Select value={businessId} onChange={(e) => { setBusinessId(e.target.value); setOffset(0); }}>
              <option value="">All</option>
              {biz.data?.items.map((b) => <option key={b.id} value={b.id}>{b.business_name}</option>)}
            </Select>
          </Field>
          <Field label="Record type">
            <Select value={entity} onChange={(e) => { setEntity(e.target.value); setOffset(0); }}>
              <option value="">All</option>
              {['businesses', 'staff_accounts', 'client_accounts', 'submissions', 'onboarding_links', 'documents', 'reports', 'ingredients', 'recipes', 'pricing', 'competitors', 'expenses', 'revenue_periods', 'overhead_rates', 'sales_summaries', 'menu_observations', 'licences', 'export_jobs', 'route'].map((e) => <option key={e} value={e}>{e === 'route' ? 'Access attempts' : humanize(e)}</option>)}
            </Select>
          </Field>
          <Field label="Person">
            <Select value={actor} onChange={(e) => { setActor(e.target.value); setOffset(0); }}>
              <option value="">Anyone</option>
              {dir.data?.items.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
            </Select>
          </Field>
          <Field label="Action">
            <Select value={action} onChange={(e) => { setAction(e.target.value); setOffset(0); }}>
              <option value="">Any</option>
              {ACTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setOffset(0); }} /></Field>
          <Field label="To"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setOffset(0); }} /></Field>
        </div>
      </Panel>
      <Panel flush>
        {q.error ? <div className="panel-body"><ErrorBanner error={q.error} /></div> : !q.data ? <div className="panel-body"><Loading /></div> : q.data.items.length === 0 ? (
          <Empty title="No activity matches these filters" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>When</th><th>Action</th><th>Business</th><th>By</th><th>Result</th><th /></tr></thead>
              <tbody>
                {q.data.items.map((e) => (
                  <Fragment key={e.id}>
                    <tr>
                      <td className="muted small" style={{ whiteSpace: 'nowrap' }}>{dateTime(e.at)}</td>
                      <td>{humanize(e.action.replace('.', ' '))}</td>
                      <td>{bizName(e.business_id)}</td>
                      <td className="small">{(e.actor_id && dir.data?.items.find((s) => s.id === e.actor_id)?.full_name) || humanize(e.actor_type)}{e.ip ? <span className="muted"> from {e.ip}</span> : null}</td>
                      <td><Status value={e.outcome === 'success' ? 'done' : e.outcome === 'denied' ? 'rejected' : 'failed'} label={humanize(e.outcome)} /></td>
                      <td className="num">{(e.before || e.after) ? <Button variant="ghost" size="small" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>{open === e.id ? 'Hide' : 'Details'}</Button> : null}</td>
                    </tr>
                    {open === e.id && (
                      <tr>
                        <td colSpan={6} style={{ background: 'var(--surface-2)' }}>
                          <div className="grid-2">
                            {e.before != null && <div><strong className="small">Before</strong><pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(e.before, null, 2)}</pre></div>}
                            {e.after != null && <div><strong className="small">After</strong><pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(e.after, null, 2)}</pre></div>}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <div className="row">
        <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Newer</Button>
        <Button variant="secondary" disabled={!q.data || q.data.items.length < PAGE} onClick={() => setOffset(offset + PAGE)}>Older</Button>
      </div>
    </div>
  );
}
