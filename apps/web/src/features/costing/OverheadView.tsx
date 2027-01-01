import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { currentPeriod, date, dateTime, humanize, isPeriod, monthLabel, naira, periodAgo, rateAsPct, sym } from '../../lib/format';
import { BandFigures, Banner, Button, Empty, ErrorBanner, Field, Figures, Input, Loading, Modal, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { FREQUENCIES, FromOnboarding, isDecimal, isPositive, OnboardingSource, opt, trimZeros, useRecalc, useRetire, type Recalculated } from './shared';
import { useConfirm } from '../../components/Confirm';
import { useUnsavedChanges } from '../../lib/unsaved';

type Expense = {
  id: string; description: string; category: string | null; amount: string; period: string;
  classification: 'overhead' | 'direct'; cost_behaviour: 'fixed' | 'variable' | 'unclassified'; row_version: number;
  frequency: (typeof FREQUENCIES)[number]['value']; monthly_amount: string | null; notes: string | null;
  /** Tied to an entry of the client's onboarding, which is where its amount, frequency and month are changed. */
  from_onboarding?: boolean;
};
type Revenue = { id: string; period: string; revenue: string };
type Rate = {
  id: string; method: string; assessment_period: string; total_overhead: string; total_revenue: string; rate: string;
  approved: boolean; approved_at: string | null; created_at: string;
  assumptions: string | null; effective_from: string | null; notes: string | null;
  // M6: set when an expense or revenue month inside the assessed period changed after approval.
  inputs_changed_at?: string | null;
  /** The months no longer add up to the totals this rate was calculated from. */
  inputs_changed?: boolean;
};
/** Counted in its own month only, not spread over the months after. */
const ownMonthOnly = (f: string) => f === 'monthly' || f === 'one_off';
/** Spec 2.4.5 and 2.10.3: a projected rate is always labelled as one. */
const basisLabel = (m: string) => (m === 'projected' ? 'Projected' : 'Historical');
const periodText = (r: Rate) => (r.method === 'projected' && !r.assessment_period.includes('..') ? 'One projected month' : r.assessment_period.replace('..', ' to '));

// Counted on year and month, so the default never skips a month at the end of a long one.
const monthsBack = periodAgo;

/** What the client expects, from onboarding. Kept apart from the expenses and revenue that were actually recorded. */
type Projections = {
  figures: { id: string; period: string; monthly_revenue: string; monthly_expenses: string; assumptions: string | null }[];
  expenses: { id: string; description: string; category: string | null; amount: string; frequency: string; monthly_amount: string | null; period: string; notes: string | null }[];
  expensesMonthlyTotal: string; expensesNotConverted: number;
};

type LabourWarning = { message: string; recipes: { id: string; name: string }[] };
type ExpenseSaved = { overheadRateInputsChanged?: boolean; labourWarning?: LabourWarning | null };

export function OverheadView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const { mark } = useRecalc();
  const confirmStep = useConfirm();
  const { retire } = useRetire('expenses', () => {
    qc.invalidateQueries({ queryKey: ['expenses', base] });
    qc.invalidateQueries({ queryKey: ['overhead-rates', base] });
  });
  const askRetire = async (e: Expense) => {
    if (await confirmStep({ title: `Retire ${e.description}?`, body: `It stops counting towards overhead for ${monthLabel(e.period)}${ownMonthOnly(e.frequency) ? '' : ' and the months after'}. An approved rate that used it is flagged for recalculation. It can be restored.`, confirmLabel: 'Retire expense', tone: 'danger' })) {
      retire.mutate({ id: e.id, name: e.description });
    }
  };
  const expenses = useQuery({ queryKey: ['expenses', base], queryFn: () => api<{ items: Expense[] }>(`${base}/expenses`) });
  const revenue = useQuery({ queryKey: ['revenue', base], queryFn: () => api<{ items: Revenue[] }>(`${base}/revenue`) });
  const rates = useQuery({ queryKey: ['overhead-rates', base], queryFn: () => api<{ items: Rate[] }>(`${base}/overhead-rates`) });
  const projections = useQuery({ queryKey: ['projections', base], queryFn: () => api<Projections>(`${base}/projections`), enabled: scope.kind === 'staff' });

  const [adding, setAdding] = useState(false);
  // Spec 2.3.4: a staff cost saved as overhead while recipes carry direct labour.
  const [labourWarning, setLabourWarning] = useState<LabourWarning | null>(null);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [from, setFrom] = useState(monthsBack(3));
  const [to, setTo] = useState(monthsBack(1));
  const [method, setMethod] = useState<'historical' | 'projected'>('historical');
  const [calc, setCalc] = useState<{ overheadRate: Rate; months: { period: string; overhead: string; revenue: string }[] } | null>(null);
  const [projOverhead, setProjOverhead] = useState('');
  const [projRevenue, setProjRevenue] = useState('');
  const [assumptions, setAssumptions] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const canCalculate = method === 'projected' ? isDecimal(projOverhead) && isPositive(projRevenue) : isPeriod(from) && isPeriod(to) && from <= to;

  const calculate = useMutation({
    mutationFn: () => api<{ overheadRate: Rate; months: { period: string; overhead: string; revenue: string }[] }>(`${base}/overhead-rate/calculate`, {
      body: {
        ...(method === 'projected' ? { method, projectedOverhead: projOverhead, projectedRevenue: projRevenue } : { method, fromPeriod: from, toPeriod: to }),
        assumptions: opt(assumptions), effectiveFrom: opt(effectiveFrom),
      },
    }),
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

  /** Puts the client's projected figures into the projected-rate form. Nothing is calculated until the consultant asks. */
  const fillProjection = (overhead: string, revenue: string | null, basis: string) => {
    setMethod('projected');
    setCalc(null);
    setProjOverhead(trimZeros(overhead));
    if (revenue !== null) setProjRevenue(trimZeros(revenue));
    setAssumptions(basis);
    toast('Projected figures filled in above. Check them, then calculate the rate.');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const approved = rates.data?.items.filter((r) => r.approved).sort((a, b) => (b.approved_at ?? '').localeCompare(a.approved_at ?? ''))[0];
  const byPeriod = groupByPeriod(expenses.data?.items ?? []);

  return (
    <div className="stack">
      {approved && (
        <BandFigures
          figures={[
            { label: 'Approved rate in use', value: rateAsPct(approved.rate, 2) },
            { label: 'Total overhead', value: naira(approved.total_overhead) },
            { label: 'Total revenue', value: naira(approved.total_revenue) },
          ]}
        />
      )}
      <Panel title="Overhead recovery rate">
        <div className="stack">
          {rates.isLoading ? (
            <Loading />
          ) : approved ? (
            <Figures
              nowrap
              items={[
                { label: 'Basis', value: <Status value={approved.method === 'projected' ? 'pending' : 'active'} label={basisLabel(approved.method)} /> },
                { label: 'Period assessed', value: periodText(approved) },
                { label: 'Approved', value: dateTime(approved.approved_at) },
                ...(approved.effective_from ? [{ label: 'Effective from', value: date(approved.effective_from) }] : []),
              ]}
            />
          ) : (
            <Banner tone="warn">No overhead rate is approved yet, so recipes cannot be priced. Enter expenses and monthly revenue, then calculate and approve a rate.</Banner>
          )}
          {(approved?.inputs_changed || approved?.inputs_changed_at) && (
            <Banner tone="warn">
              An expense or a month’s revenue in {periodText(approved)} changed{approved.inputs_changed_at ? ` on ${date(approved.inputs_changed_at)}` : ''}, after this rate was approved. Prices still use it.
              Calculate the rate again for the same period below and approve the new figure.
            </Banner>
          )}
          {approved?.method === 'projected' && <Banner tone="warn">This rate is built on projected figures, not on recorded trading. Replace it with a historical rate once three months of records exist.</Banner>}
          {approved?.assumptions && <p className="small"><strong>Assumptions:</strong> {approved.assumptions}</p>}
          <p className="small muted">
            The rate is total overhead ÷ total revenue across the whole period. It is never an average of each month's percentage, because quiet months would count as much as busy ones.
          </p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="Basis" hint={method === 'historical' ? 'Three months of records is the preferred period' : 'For a new business without reliable records'}>
              <Select value={method} onChange={(e) => { setMethod(e.target.value as 'historical' | 'projected'); setCalc(null); }}>
                <option value="historical">Historical figures</option>
                <option value="projected">Projected figures</option>
              </Select>
            </Field>
            {method === 'historical' ? (
              <>
                <Field label="From month"><Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
                <Field label="To month"><Input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
              </>
            ) : (
              <>
                <Field label={`Projected monthly overhead (${sym()})`}><NumberInput value={projOverhead} onChange={setProjOverhead} /></Field>
                <Field label={`Projected monthly revenue (${sym()})`}><NumberInput value={projRevenue} onChange={setProjRevenue} /></Field>
              </>
            )}
            <Field label="Effective from"><Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></Field>
            <Button busy={calculate.isPending} disabled={!canCalculate} onClick={() => calculate.mutate()}>Calculate rate</Button>
          </div>
          <Field label="Assumptions" hint="What the figures are based on. Kept with the rate.">
            <Textarea rows={2} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} />
          </Field>
          <ErrorBanner error={calculate.error ?? approve.error} />
          {calc && (
            <div className="stack-sm">
              <table className="table">
                <thead><tr><th>Month</th><th className="num">Overhead</th><th className="num">Revenue</th></tr></thead>
                <tbody>
                  {calc.months.map((m) => (
                    <tr key={m.period}><td>{m.period === 'projected' ? 'Projected month' : monthLabel(m.period)}</td><td className="num">{naira(m.overhead)}</td><td className="num">{naira(m.revenue)}</td></tr>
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
                  {naira(calc.overheadRate.total_overhead)} ÷ {naira(calc.overheadRate.total_revenue)} = <strong>{rateAsPct(calc.overheadRate.rate, 2)}</strong>{' '}
                  <Status value={calc.overheadRate.method === 'projected' ? 'pending' : 'active'} label={basisLabel(calc.overheadRate.method)} />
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
                      <td>{periodText(r)}</td>
                      <td>{basisLabel(r.method)}</td>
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

      {projections.data && (projections.data.figures.length > 0 || projections.data.expenses.length > 0) && (
        <ProjectedPanel p={projections.data} onUse={fillProjection} />
      )}

      <OnboardingSource scope={scope} section="operating_costs" what="Operating expenses" add="Add or edit an expense" />
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Panel title="Actual expenses" flush>
          <ErrorBanner error={expenses.error} />
          {labourWarning && (
            <div className="panel-body">
              <Banner tone="warn">
                {labourWarning.message} Recipes with direct labour: {labourWarning.recipes.map((r) => r.name).join(', ')}.{' '}
                <Button variant="ghost" size="small" onClick={() => setLabourWarning(null)}>Dismiss</Button>
              </Banner>
            </div>
          )}
          {expenses.isLoading ? (
            <div className="panel-body"><Loading /></div>
          ) : byPeriod.length === 0 ? (
            <Empty title="No expenses yet">Rent, power, salaries and other running costs appear here once the client submits Operating Expenses, or the team enters them in onboarding. A cost paid every week, quarter or year is entered once and counted each month at its monthly equivalent.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Expense</th><th>Type</th><th className="num">Amount</th><th /></tr></thead>
                <tbody>
                  {byPeriod.map(([period, rows]) => (
                    <PeriodRows key={period} period={period} rows={rows} onEdit={setEditing} onRetire={askRetire} />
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
          onSaved={(r) => {
            setLabourWarning(r?.labourWarning ?? null);
            toast(r?.overheadRateInputsChanged ? 'Saved. The approved overhead rate used this month, so it is flagged for recalculation.' : editing ? 'Expense saved' : 'Expense added');
            qc.invalidateQueries({ queryKey: ['overhead-rates', base] });
            qc.invalidateQueries({ queryKey: ['recipes'] });
            setAdding(false);
            setEditing(null);
            qc.invalidateQueries({ queryKey: ['expenses', base] });
          }}
        />
      )}
    </div>
  );
}

/**
 * The client's projections from onboarding, always labelled as projections. They can fill the
 * projected-rate form; they are never part of the actual expenses and revenue listed below.
 */
function ProjectedPanel({ p, onUse }: { p: Projections; onUse: (overhead: string, revenue: string | null, basis: string) => void }) {
  return (
    <Panel title={<div className="row"><h3>Projected figures from the client</h3><Status value="pending" label="Projected" /></div>} flush>
      <div className="panel-body">
        <p className="small muted" style={{ maxWidth: '72ch' }}>
          What the client expects, as they gave it during onboarding. These are not records: they are kept apart from the actual expenses and revenue below and are never added to them. Use them only for a projected overhead rate.
        </p>
      </div>
      {p.figures.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Relevant period</th><th className="num">Projected monthly revenue</th><th className="num">Projected monthly operating expenses</th><th>Notes / assumptions</th><th /></tr></thead>
            <tbody>
              {p.figures.map((f) => (
                <tr key={f.id}>
                  <td>{monthLabel(f.period)}</td>
                  <td className="num">{naira(f.monthly_revenue)}</td>
                  <td className="num">{naira(f.monthly_expenses)}</td>
                  <td className="small">{f.assumptions ?? <span className="muted">—</span>}</td>
                  <td className="num">
                    <Button variant="secondary" size="small"
                      onClick={() => onUse(f.monthly_expenses, f.monthly_revenue, `Client’s projection for ${monthLabel(f.period)}, given at onboarding.${f.assumptions ? ` ${f.assumptions}` : ''}`)}>
                      Use for a projected rate
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {p.expenses.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Projected expense</th><th>Relevant period</th><th className="num">Amount as given</th><th className="num">A month</th></tr></thead>
            <tbody>
              {p.expenses.map((e) => (
                <tr key={e.id}>
                  <td>{e.description}{e.category && e.category !== e.description && <div className="small muted">{e.category}</div>}{e.notes && <div className="small muted">{e.notes}</div>}</td>
                  <td>{monthLabel(e.period)}</td>
                  <td className="num">{naira(e.amount)}<div className="small muted">{e.frequency.toLowerCase()}</div></td>
                  <td className="num">{e.monthly_amount === null ? <span className="muted">Not converted</span> : naira(e.monthly_amount)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={3}><strong>Projected expenses a month</strong>{p.expensesNotConverted > 0 && <span className="small muted"> (leaves out {p.expensesNotConverted} that could not be converted)</span>}</td>
                <td className="num"><strong>{naira(p.expensesMonthlyTotal)}</strong></td>
              </tr>
            </tbody>
          </table>
          <div className="panel-body">
            <Button variant="secondary" size="small" onClick={() => onUse(p.expensesMonthlyTotal, null, 'Projected overhead is the total of the client’s projected operating expenses, given at onboarding.')}>
              Use this total as projected overhead
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

function groupByPeriod(items: Expense[]): [string, Expense[]][] {
  const m = new Map<string, Expense[]>();
  for (const e of items) m.set(e.period, [...(m.get(e.period) ?? []), e]);
  return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function PeriodRows({ period, rows, onEdit, onRetire }: { period: string; rows: Expense[]; onEdit: (e: Expense) => void; onRetire: (e: Expense) => void }) {
  return (
    <>
      <tr><td colSpan={4} style={{ background: 'var(--surface-2)' }}><strong>{monthLabel(period)}</strong></td></tr>
      {rows.map((e) => (
        <tr key={e.id}>
          <td>
            {e.description}{e.from_onboarding && <> <FromOnboarding /></>}
            {e.category && e.category !== e.description && <div className="small muted">{e.category}</div>}
            {e.notes && <div className="small muted">{e.notes}</div>}
          </td>
          <td className="small">
            <Status value={e.classification === 'overhead' ? 'none' : 'info'} label={e.classification === 'overhead' ? 'Overhead' : 'Direct'} />{' '}
            <span className="muted">{e.cost_behaviour === 'unclassified' ? 'Fixed or variable not set' : humanize(e.cost_behaviour)}</span>
          </td>
          <td className="num">
            {naira(e.amount)}
            {e.frequency === 'one_off' && <div className="small muted">one-off</div>}
            {!ownMonthOnly(e.frequency) && <div className="small muted">{FREQUENCIES.find((x) => x.value === e.frequency)?.label.toLowerCase()} from this month; {naira(e.monthly_amount)} a month</div>}
          </td>
          <td className="num">
            <Button variant="ghost" size="small" onClick={() => onEdit(e)}>{e.from_onboarding ? 'Classify' : 'Edit'}</Button>
            <Button variant="ghost" size="small" onClick={() => onRetire(e)}>Retire</Button>
          </td>
        </tr>
      ))}
    </>
  );
}

function ExpenseModal({ base, expense, onClose, onSaved }: { base: string; expense: Expense | null; onClose: () => void; onSaved: (r: ExpenseSaved | undefined) => void }) {
  const [initial] = useState(() => ({
    description: expense?.description ?? '',
    category: expense?.category ?? '',
    amount: expense ? trimZeros(expense.amount) : '',
    period: expense?.period ?? currentPeriod(),
    classification: expense?.classification ?? 'overhead',
    costBehaviour: expense?.cost_behaviour ?? 'fixed',
    frequency: expense?.frequency ?? 'monthly',
    notes: expense?.notes ?? '',
  }));
  const [f, setF] = useState(initial);
  // What the client's onboarding holds is changed there; how the cost is treated is the team's, set here.
  const sourced = !!expense?.from_onboarding;
  const release = useUnsavedChanges(JSON.stringify(f) !== JSON.stringify(initial));
  const save = useMutation({
    mutationFn: () => {
      const body = sourced ? { classification: f.classification, costBehaviour: f.costBehaviour, notes: opt(f.notes) } : { ...f, category: opt(f.category), notes: opt(f.notes) };
      return expense
        ? api<ExpenseSaved>(`/v1/expenses/${expense.id}`, { method: 'PATCH', body: { rowVersion: expense.row_version, ...body } })
        : api<ExpenseSaved>(`${base}/expenses`, { body });
    },
    onSuccess: (r) => { release(); onSaved(r); },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={sourced ? 'Classify expense' : expense ? 'Edit expense' : 'Add expense'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!f.description.trim() || !isDecimal(f.amount) || !isPeriod(f.period)} onClick={() => save.mutate()}>{expense ? 'Save expense' : 'Add expense'}</Button>
        </>
      }
    >
      <div className="stack">
        <ErrorBanner error={save.error} />
        {sourced && <Banner tone="info">The description, amount, frequency and month of this expense come from the client’s onboarding and are changed in Operating Expenses there. Its type and behaviour are set here.</Banner>}
        <div className="grid-form">
          <Field label="Description"><Input value={f.description} disabled={sourced} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label="Category"><Input value={f.category} disabled={sourced} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Rent, utilities, salaries" /></Field>
          <Field label={`Amount (${sym()})`}><NumberInput value={f.amount} disabled={sourced} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label="How often it is paid" hint={ownMonthOnly(f.frequency) ? 'Counted in this month only' : 'Counted every month from the month below, at its monthly equivalent'}>
            <Select value={f.frequency} disabled={sourced} onChange={(e) => setF({ ...f, frequency: e.target.value as Expense['frequency'] })}>
              {FREQUENCIES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
            </Select>
          </Field>
          <Field label={ownMonthOnly(f.frequency) ? 'Month' : 'From month'}><Input type="month" value={f.period} disabled={sourced} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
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
        <Field label="Notes"><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        {f.classification === 'direct' && <Banner tone="info">A direct cost is left out of the overhead rate. Make sure it is on the recipe it belongs to, so it is counted once.</Banner>}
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
    mutationFn: () => api<{ overheadRateInputsChanged?: boolean }>(`${base}/revenue/${period}`, { method: 'PUT', body: { revenue: amount } }),
    onSuccess: (r) => {
      toast(r?.overheadRateInputsChanged ? `Revenue saved for ${monthLabel(period)}. The approved overhead rate used this month, so it is flagged for recalculation.` : `Revenue saved for ${monthLabel(period)}`);
      qc.invalidateQueries({ queryKey: ['overhead-rates', base] });
      qc.invalidateQueries({ queryKey: ['recipes'] });
      setAmount('');
      qc.invalidateQueries({ queryKey: ['revenue', base] });
    },
  });
  return (
    <Panel title="Revenue by month">
      <div className="stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
          <Field label={`Revenue (${sym()})`}><NumberInput value={amount} onChange={setAmount} /></Field>
          <Button busy={save.isPending} disabled={!isPeriod(period) || !isDecimal(amount)} onClick={() => save.mutate()}>Save revenue</Button>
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
