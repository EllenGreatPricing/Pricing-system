import { humanize, isPeriod } from '../../lib/format';
import { Banner, Status } from '../../components/ui';

// The onboarding form as the API defines it (apps/api/src/lib/onboarding-forms.ts): answers are
// shown to staff under the same labels the client saw.
type Choice = { value: string; label: string };
type Col = { key: string; label: string; type?: string; options?: Choice[]; other?: boolean; source?: string; columns?: Col[] };
type FormField = { key: string; label: string; type: string; options?: Choice[]; other?: boolean; otherOptions?: Choice[]; columns?: Col[]; basis?: 'actual' | 'projected' };
export type OnboardingForm = { section: string; title: string; fields: FormField[] };
export type ReviewNote = { item: string; note: string };

const OTHER = 'Other';
const str = (v: unknown) => (v == null ? '' : String(v));
const fromKey = (k: string) => humanize(k.replace(/([A-Z])/g, '_$1').toLowerCase());
const labelIn = (options: Choice[] | undefined, v: string) => options?.find((o) => o.value === v)?.label ?? v;
const monthName = (period: string) => new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
/** What a product pick holds in place of a record's id when the client typed a product that is not in their list. */
const UNLISTED = 'unlisted';

/** A choice as the client meant it: the label of what was picked, or their own words after "Other". */
function choice(def: { options?: Choice[]; other?: boolean; otherOptions?: Choice[] }, row: Record<string, unknown>, key: string): string {
  const v = str(row[key]);
  if (v === OTHER && def.other) {
    const own = str(row[`${key}Other`]);
    return own ? `${labelIn(def.otherOptions, own)} (other)` : 'Other, not specified';
  }
  return labelIn(def.options, v);
}

/** One answer in a list: a choice as the client meant it, or the lines of a recipe, one to a row. */
function cell(c: Col, row: Record<string, unknown>) {
  if (c.type === 'lines') {
    const lines = (Array.isArray(row[c.key]) ? row[c.key] : []) as Record<string, unknown>[];
    if (!lines.length) return '';
    return <ul className="plain-list">{lines.map((l, i) => <li key={i}>{(c.columns ?? []).map((s) => (s.type === 'select' ? choice(s, l ?? {}, s.key) : str(l?.[s.key]))).filter(Boolean).join(' · ')}</li>)}</ul>;
  }
  if (c.type === 'month') { const v = str(row[c.key]); return isPeriod(v) ? monthName(v) : v; }
  // A product the client typed because it was not in their list: for internal review.
  if (c.source && str(row[`${c.key}Id`]) === UNLISTED) return <>{str(row[c.key])} <Status value="pending" label="Not in their list" /></>;
  return c.type === 'select' ? choice(c, row, c.key) : str(row[c.key]);
}

/** What the team should look at before validating: yields flagged for internal review, rows that cannot be carried over. */
export function ReviewNotes({ notes }: { notes: ReviewNote[] | undefined }) {
  if (!notes?.length) return null;
  return (
    <Banner tone="warn">
      For your attention before validating:
      <ul>{notes.map((n, i) => <li key={i}><strong>{n.item}:</strong> {n.note}</li>)}</ul>
    </Banner>
  );
}

export function Answers({ form, payload }: { form: OnboardingForm | undefined; payload: Record<string, unknown> }) {
  const data = payload ?? {};
  const known = new Set((form?.fields ?? []).flatMap((f) => [f.key, `${f.key}Other`]));
  // Anything saved under an earlier version of the form is still shown, under its stored name.
  const extra = Object.keys(data).filter((k) => !known.has(k) && str(data[k]) !== '' && !(Array.isArray(data[k]) && (data[k] as unknown[]).length === 0));
  if (!form?.fields.length && extra.length === 0) return <p className="muted">No answers in this section.</p>;
  const plain = (form?.fields ?? []).filter((f) => f.type !== 'list');
  const lists = (form?.fields ?? []).filter((f) => f.type === 'list');
  return (
    <div className="stack">
      {(plain.length > 0 || extra.some((k) => !Array.isArray(data[k]))) && (
        <dl className="kv">
          {plain.map((f) => {
            const v = f.type === 'multiselect'
              ? (Array.isArray(data[f.key]) ? (data[f.key] as unknown[]).map((x) => (str(x) === OTHER ? `${str(data[`${f.key}Other`]) || 'not specified'} (other)` : labelIn(f.options, str(x)))).join(', ') : '')
              : f.type === 'select' ? choice(f, data, f.key) : f.type === 'confirm' ? (str(data[f.key]) === 'yes' ? 'Yes' : 'No') : str(data[f.key]);
            return <div key={f.key} style={{ display: 'contents' }}><dt>{f.label}</dt><dd>{v || '—'}</dd></div>;
          })}
          {extra.filter((k) => !Array.isArray(data[k])).map((k) => <div key={k} style={{ display: 'contents' }}><dt>{fromKey(k)}</dt><dd>{str(data[k])}</dd></div>)}
        </dl>
      )}
      {lists.map((f) => {
        const rows = (Array.isArray(data[f.key]) ? data[f.key] : []) as Record<string, unknown>[];
        const cols = f.columns ?? [];
        // Columns the form no longer asks for (a supplier typed under the earlier form) are kept in view.
        const legacy = [...new Set(rows.flatMap((r) => Object.keys(r ?? {})))].filter((k) => k !== 'id' && !cols.some((c) => c.key === k || `${c.key}Other` === k || `${c.key}Id` === k) && rows.some((r) => str(r?.[k]) !== ''));
        return (
          <div key={f.key} className="stack-sm">
            <strong className="small">
              {f.label} ({rows.length}){' '}
              {/* Actual and projected figures are never shown under one heading. */}
              {f.basis && <Status value={f.basis === 'projected' ? 'pending' : 'active'} label={f.basis === 'projected' ? 'Projected' : 'Actual'} />}
            </strong>
            {rows.length === 0 ? <span className="muted small">None listed</span> : (
              <div className="table-wrap panel">
                <table className="table">
                  <thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}{legacy.map((k) => <th key={k}>{fromKey(k)}</th>)}</tr></thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i}>
                        {cols.map((c) => <td key={c.key}>{cell(c, r ?? {})}</td>)}
                        {legacy.map((k) => <td key={k}>{str(r?.[k])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
      {extra.filter((k) => Array.isArray(data[k])).map((k) => (
        <div key={k} className="stack-sm">
          <strong className="small">{fromKey(k)}</strong>
          <span className="small">{(data[k] as unknown[]).map((x) => (x && typeof x === 'object' ? Object.values(x).map(str).filter(Boolean).join(', ') : str(x))).join('; ')}</span>
        </div>
      ))}
    </div>
  );
}
