import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { currentPeriod, dateTime, humanize, monthLabel, naira, rateAsPct } from '../../lib/format';
import { Banner, Button, Empty, ErrorBanner, Field, Figures, Input, Loading, Modal, NumberInput, Panel, Select, Status, useToast } from '../../components/ui';
import { opt, trimZeros, useRecalc, type Recalculated } from './shared';

type Expense = {
  id: string; description: string; category: string | null; amount: string; period: string;
  classification: 'overhead' | 'direct'; cost_behaviour: 'fixed' | 'variable' | 'unclassified'; row_version: number;
};
type Revenue = { id: string; period: string; revenue: string };
type Rate = {
  id: string; method: string; assessment_period: string; total_overhead: string; total_revenue: string; rate: string;
  approved: boolean; approved_at: string | null; created_at: string;
};

function monthsBack(n: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function OverheadView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const { mark } = useRecalc();
  const expenses = useQuery({ queryKey: ['expenses', base], queryFn: () => api<{ items: Expense[] }>(`${base}/expenses`) });
  const revenue = useQuery({ queryKey: ['revenue', base], queryFn: () => api<{ items: Revenue[] }>(`${base}/revenue`) });
  const rates = useQuery({ queryKey: ['overhead-rates', base], queryFn: () => api<{ items: Rate[] }>(`${base}/overhead-rates`) });

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [from, setFrom] = useState(monthsBack(3));
  const [to, setTo] = useState(monthsBack(1));
  const [method, setMethod] = useState<'historical' | 'projected'>('historical');
  const [calc, setCalc] = useState<{ overheadRate: Rate; months: { period: string; overhead: string; revenue: string }[] } | null>(null);

  const calculate = useMutation({
    mutationFn: () => api<{ overheadRate: Rate; months: { period: string; overhead: string; revenue: string }[] }>(`${base}/overhead-rate/calculate`, { body: { fromPeriod: from, toPeriod: to, method } }),
    onSuccess: (r) => {
      setCalc(r);
      qc.invalidateQueries({ queryKey: ['overhead-rates', base] });
    },
  });
  const approve = useMutation({
    mutationFn: (id: string) => api<{ recalculated: Recalculated }>(`${base}/overhead-rate/approve`, { body: { overheadRateId: id } }),
    onSuccess: (r) => {
      toast('Overhead rate approved. Prices now use it.');
      mark(r.recalculated);
      setCalc(null);
      qc.invalidateQueries({ queryKey: ['overhead-rates', base] });
      qc.invalidateQueries({ queryKey: ['recipes'] });
      qc.invalidateQueries({ queryKey: ['recipe'] });
    },
  });

  if (scope.kind !== 'staff') return <Banner tone="info">Overhead is managed by your consultant.</Banner>;

  const approved = rates.data?.items.filter((r) => r.approved).sort((a, b) => (b.approved_at ?? '').localeCompare(a.approved_at ?? ''))[0];
  const byPeriod = groupByPeriod(expenses.data?.items ?? []);

  return (
    <div className="stack">
      <Panel title="Overhead recovery rate">
        <div className="stack">
          {approved ? (
            <Figures
              items={[
                { label: 'Approved rate in use', value: rateAsPct(approved.rate, 2) },
                { label: 'Period assessed', value: approved.assessment_period.replace('..', ' to ') },
                { label: 'Total overhead', value: naira(approved.total_overhead) },
                { label: 'Total revenue', value: naira(approved.total_revenue) },
                { label: 'Approved', value: dateTime(approved.approved_at) },
              ]}
            />
          ) : (
            <Banner tone="warn">No overhead rate is approved yet, so recipes cannot be priced. Enter expenses and monthly revenue, then calculate and approve a rate.</Banner>
          )}
          <p className="small muted">
            The rate is total overhead ÷ total revenue across the whole period. It is never an average of each month's percentage, because quiet months would count as much as busy ones.
          </p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="From month"><Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To month"><Input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <Field label="Basis">
              <Select value={method} onChange={(e) => setMethod(e.target.value as 'historical' | 'projected')}>
                <option value="historical">Historical figures</option>
                <option value="projected">Projected figures</option>
              </Select>
            </Field>
            <Button busy={calculate.isPending} disabled={!from || !to} onClick={() => calculate.mutate()}>Calculate rate</Button>
          </div>
          <ErrorBanner error={calculate.error ?? approve.error} />
          {calc && (
            <div className="stack-sm">
              <table className="table">
                <thead><tr><th>Month</th><th className="num">Overhead</th><th className="num">Revenue</th></tr></thead>
                <tbody>
                  {calc.months.map((m) => (
                    <tr key={m.period}><td>{monthLabel(m.period)}</td><td className="num">{naira(m.overhead)}</td><td className="num">{naira(m.revenue)}</td></tr>
                  ))}
                  <tr>
                    <td><strong>Total</strong></td>
                    <td className="num"><strong>{naira(calc.overheadRate.total_overhead)}</strong></td>
                    <td className="num"><strong>{naira(calc.overheadRate.total_revenue)}</strong></td>
                  </tr>
                </tbody>
              </table>
              <div className="row-between">
                <p>
                  {naira(calc.overheadRate.total_overhead)} ÷ {naira(calc.overheadRate.total_revenue)} = <strong>{rateAsPct(calc.overheadRate.rate, 2)}</strong>
                </p>
                <Button busy={approve.isPending} onClick={() => approve.mutate(calc.overheadRate.id)}>Approve this rate</Button>
              </div>
            </div>
          )}
          {rates.data && rates.data.items.some((r) => !r.approved) && !calc && (
            <details>
              <summary className="small">Calculated rates not yet approved</summary>
              <table className="table">
                <tbody>
                  {rates.data.items.filter((r) => !r.approved).map((r) => (
                    <tr key={r.id}>
                      <td>{r.assessment_period.replace('..', ' to ')}</td>
                      <td>{humanize(r.method)}</td>
                      <td className="num">{rateAsPct(r.rate, 2)}</td>
                      <td className="num"><Button size="small" variant="secondary" onClick={() => approve.mutate(r.id)}>Approve</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </div>
      </Panel>

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Panel title="Expenses" actions={<Button onClick={() => setAdding(true)}>Add expense</Button>} flush>
          <ErrorBanner error={expenses.error} />
          {expenses.isLoading ? (
            <div className="panel-body"><Loading /></div>
          ) : byPeriod.length === 0 ? (
            <Empty title="No expenses yet">Add rent, power, salaries and other running costs month by month.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Expense</th><th>Type</th><th className="num">Amount</th><th /></tr></thead>
                <tbody>
                  {byPeriod.map(([period, rows]) => (
                    <PeriodRows key={period} period={period} rows={rows} onEdit={setEditing} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <RevenuePanel base={base} items={revenue.data?.items ?? []} loading={revenue.isLoading} />
      </div>

      {(adding || editing) && (
        <ExpenseModal
          base={base}
          expense={editing}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
          onSaved={() => {
            toast(editing ? 'Expense saved' : 'Expense added');
            setAdding(false);
            setEditing(null);
            qc.invalidateQueries({ queryKey: ['expenses', base] });
          }}
        />
      )}
    </div>
  );
}

function groupByPeriod(items: Expense[]): [string, Expense[]][] {
  const m = new Map<string, Expense[]>();
  for (const e of items) m.set(e.period, [...(m.get(e.period) ?? []), e]);
  return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function PeriodRows({ period, rows, onEdit }: { period: string; rows: Expense[]; onEdit: (e: Expense) => void }) {
  return (
    <>
      <tr><td colSpan={4} style={{ background: 'var(--surface-2)' }}><strong>{monthLabel(period)}</strong></td></tr>
      {rows.map((e) => (
        <tr key={e.id}>
          <td>{e.description}{e.category && <div className="small muted">{e.category}</div>}</td>
          <td className="small">
            <Status value={e.classification === 'overhead' ? 'none' : 'info'} label={e.classification === 'overhead' ? 'Overhead' : 'Direct'} />{' '}
            <span className="muted">{e.cost_behaviour === 'unclassified' ? 'Fixed or variable not set' : humanize(e.cost_behaviour)}</span>
          </td>
          <td className="num">{naira(e.amount)}</td>
          <td className="num"><Button variant="ghost" size="small" onClick={() => onEdit(e)}>Edit</Button></td>
        </tr>
      ))}
    </>
  );
}

function ExpenseModal({ base, expense, onClose, onSaved }: { base: string; expense: Expense | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    description: expense?.description ?? '',
    category: expense?.category ?? '',
    amount: expense ? trimZeros(expense.amount) : '',
    period: expense?.period ?? currentPeriod(),
    classification: expense?.classification ?? 'overhead',
    costBehaviour: expense?.cost_behaviour ?? 'fixed',
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, category: opt(f.category) };
      return expense
        ? api(`/v1/expenses/${expense.id}`, { method: 'PATCH', body: { rowVersion: expense.row_version, ...body } })
        : api(`${base}/expenses`, { body });
    },
    onSuccess: onSaved,
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={expense ? 'Edit expense' : 'Add expense'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!f.description || !f.amount || !f.period} onClick={() => save.mutate()}>{expense ? 'Save expense' : 'Add expense'}</Button>
        </>
      }
    >
      <div className="stack">
        <ErrorBanner error={save.error} />
        <div className="grid-form">
          <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label="Category"><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Rent, utilities, salaries" /></Field>
          <Field label="Amount (₦)"><NumberInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label="Month"><Input type="month" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
          <Field label="Type" hint="Direct costs belong to recipes; overhead is shared across everything">
            <Select value={f.classification} onChange={(e) => setF({ ...f, classification: e.target.value as Expense['classification'] })}>
              <option value="overhead">Overhead</option>
              <option value="direct">Direct</option>
            </Select>
          </Field>
          <Field label="Behaviour" hint="Fixed costs drive the break-even point">
            <Select value={f.costBehaviour} onChange={(e) => setF({ ...f, costBehaviour: e.target.value as Expense['cost_behaviour'] })}>
              <option value="fixed">Fixed</option>
              <option value="variable">Variable</option>
              <option value="unclassified">Not sure yet</option>
            </Select>
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function RevenuePanel({ base, items, loading }: { base: string; items: Revenue[]; loading: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [period, setPeriod] = useState(monthsBack(1));
  const [amount, setAmount] = useState('');
  const save = useMutation({
    mutationFn: () => api(`${base}/revenue/${period}`, { method: 'PUT', body: { revenue: amount } }),
    onSuccess: () => {
      toast(`Revenue saved for ${monthLabel(period)}`);
      setAmount('');
      qc.invalidateQueries({ queryKey: ['revenue', base] });
    },
  });
  return (
    <Panel title="Revenue by month">
      <div className="stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
          <Field label="Revenue (₦)"><NumberInput value={amount} onChange={setAmount} /></Field>
          <Button busy={save.isPending} disabled={!period || !amount} onClick={() => save.mutate()}>Save revenue</Button>
        </div>
        <ErrorBanner error={save.error} />
        {loading ? <Loading /> : items.length === 0 ? (
          <p className="muted small">No revenue recorded. Each month in the assessment period needs revenue before a rate can be calculated.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Month</th><th className="num">Revenue</th></tr></thead>
            <tbody>
              {[...items].reverse().map((r) => (
                <tr key={r.id}>
                  <td>{monthLabel(r.period)}</td>
                  <td className="num"><button type="button" className="btn ghost small" onClick={() => { setPeriod(r.period); setAmount(trimZeros(r.revenue)); }}>{naira(r.revenue)}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}
