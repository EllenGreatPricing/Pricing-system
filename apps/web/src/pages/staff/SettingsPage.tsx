import { useEffect, useState } from 'react';
import { Navigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { useConfirm } from '../../components/Confirm';
import { Banner, Button, ErrorBanner, Field, Input, Loading, PageBand, Panel, Select, Status, useToast } from '../../components/ui';
import { businessesKey } from './StaffLayout';

type Settings = {
  code_enabled: boolean; code_prefix: string; code_separator: string; code_digits: number; code_next: number; next_code: string | null;
  default_fee_amount: number | null; default_fee_currency: string; default_costing_currency: string; without_code: number;
  paymentCurrencies: string[]; paymentsConfigured: boolean; intakeConfigured: boolean;
};
const KEY = ['settings'];
const SEPARATORS = [['', 'None'], ['-', 'Hyphen (-)'], ['/', 'Slash (/)'], ['.', 'Dot (.)']] as const;

/**
 * Development task B, section 7: the Super Admin sets how Business IDs are written, and the
 * defaults used when a food costing request is approved and its business is created.
 */
export function SettingsPage() {
  const me = useMe<StaffMe>();
  const superAdmin = !!me.data && can.superAdmin(me.data);
  const settings = useQuery({ queryKey: KEY, queryFn: () => api<Settings>('/v1/settings'), enabled: superAdmin });

  if (me.data && !superAdmin) return <Navigate to="/staff" replace />;
  if (settings.error) return <ErrorBanner error={settings.error} />;
  if (!settings.data) return <Loading />;
  const s = settings.data;

  return (
    <div className="stack">
      <PageBand title="Settings" sub="Business IDs, and the defaults for food costing requests. Every change is recorded in the activity log." />
      <BusinessIds s={s} />
      <RequestDefaults s={s} />
      <Panel title="Connections">
        <dl className="kv">
          <dt>Website requests</dt>
          <dd>{s.intakeConfigured ? <Status value="active" label="Connected" /> : <><Status value="warning" label="Not connected" /> <span className="muted small">Set INTAKE_SECRET on the server, and the same value on the website.</span></>}</dd>
          <dt>Paystack</dt>
          <dd>{s.paymentsConfigured ? <Status value="active" label="Connected" /> : <><Status value="warning" label="Not connected" /> <span className="muted small">Set PAYSTACK_SECRET_KEY on the server: the secret key of the account the website uses.</span></>}</dd>
        </dl>
      </Panel>
    </div>
  );
}

function BusinessIds({ s }: { s: Settings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const start = () => ({ enabled: s.code_enabled, prefix: s.code_prefix, separator: s.code_separator, digits: String(s.code_digits), next: String(s.code_next) });
  const [form, setForm] = useState(start);
  useEffect(() => setForm(start()), [s.code_enabled, s.code_prefix, s.code_separator, s.code_digits, s.code_next]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(form) !== JSON.stringify(start());
  const digits = Math.min(8, Math.max(1, Number(form.digits) || 1));
  const preview = `${form.prefix.toUpperCase()}${form.separator}${String(Number(form.next) || 1).padStart(digits, '0')}`;

  const save = useMutation({
    mutationFn: () => api<Settings>('/v1/settings', { method: 'PUT', body: { codeEnabled: form.enabled, codePrefix: form.prefix.trim().toUpperCase(), codeSeparator: form.separator, codeDigits: digits, codeNext: Number(form.next) || 1 } }),
    onSuccess: (d) => { qc.setQueryData(KEY, d); toast('Business ID format saved'); },
  });
  const assign = useMutation({
    mutationFn: () => api<{ assigned: number; settings: Settings }>('/v1/settings/business-ids/assign', { method: 'POST' }),
    onSuccess: (d) => {
      qc.setQueryData(KEY, d.settings);
      qc.invalidateQueries({ queryKey: businessesKey });
      toast(`${d.assigned} ${d.assigned === 1 ? 'business was' : 'businesses were'} given an ID`);
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const fields = (save.error as { fields?: Record<string, string> } | null)?.fields ?? {};

  return (
    <Panel title="Business ID" actions={dirty && <><Button variant="secondary" size="small" onClick={() => setForm(start())}>Discard</Button><Button size="small" busy={save.isPending} onClick={() => save.mutate()}>Save format</Button></>}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          Every new business, whether added by hand or created from a paid request, is given the next ID in this format. Changing the format applies to IDs issued from then on. <strong>An ID already given to a business never changes.</strong>
        </p>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          <span>Give each new business an ID</span>
        </label>
        <div className="grid-form">
          <Field label="Prefix" hint="Up to 8 letters and digits. Can be left empty." error={fields.codePrefix}>
            <Input maxLength={8} value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value.replace(/[^a-zA-Z0-9]/g, '') })} style={{ textTransform: 'uppercase' }} />
          </Field>
          <Field label="Separator">
            <Select value={form.separator} onChange={(e) => setForm({ ...form, separator: e.target.value })}>
              {SEPARATORS.map(([v, label]) => <option key={label} value={v}>{label}</option>)}
            </Select>
          </Field>
          <Field label="Number of digits" hint="The number is padded with zeros to this length" error={fields.codeDigits}>
            <Input type="number" min={1} max={8} value={form.digits} onChange={(e) => setForm({ ...form, digits: e.target.value })} />
          </Field>
          <Field label="Next number" hint="A number already in use is skipped" error={fields.codeNext}>
            <Input type="number" min={1} value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />
          </Field>
        </div>
        <Banner tone={form.enabled ? 'info' : 'warn'}>
          {form.enabled ? <>The next business will be given <strong>{preview}</strong>.</> : <>Switched off: new businesses are created without an ID. With this format the first ID would be <strong>{preview}</strong>.</>}
        </Banner>
        {save.error && !Object.keys(fields).length && <Banner tone="error">{errorMessage(save.error)}</Banner>}
        {s.code_enabled && !dirty && s.without_code > 0 && (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <span className="muted">{s.without_code} {s.without_code === 1 ? 'business has' : 'businesses have'} no ID yet.</span>
            <Button variant="secondary" size="small" busy={assign.isPending}
              onClick={async () => {
                if (await confirm({ title: 'Give IDs to businesses without one?', body:`${s.without_code} ${s.without_code === 1 ? 'business' : 'businesses'} will be given an ID in the current format, oldest first, starting at ${s.next_code}. This cannot be undone: an ID, once given, is kept.`, confirmLabel: 'Give IDs' })) assign.mutate();
              }}>
              Give them IDs now
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}

function RequestDefaults({ s }: { s: Settings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const start = () => ({ fee: s.default_fee_amount ? String(s.default_fee_amount / 100) : '', feeCurrency: s.default_fee_currency, costing: s.default_costing_currency });
  const [form, setForm] = useState(start);
  useEffect(() => setForm(start()), [s.default_fee_amount, s.default_fee_currency, s.default_costing_currency]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(form) !== JSON.stringify(start());
  const save = useMutation({
    mutationFn: () => api<Settings>('/v1/settings', { method: 'PUT', body: { defaultFeeAmount: form.fee.replace(/,/g, '').trim() || null, defaultFeeCurrency: form.feeCurrency, defaultCostingCurrency: form.costing.trim().toUpperCase() } }),
    onSuccess: (d) => { qc.setQueryData(KEY, d); toast('Defaults saved'); },
  });
  const fields = (save.error as { fields?: Record<string, string> } | null)?.fields ?? {};
  return (
    <Panel title="Food costing requests" actions={dirty && <><Button variant="secondary" size="small" onClick={() => setForm(start())}>Discard</Button><Button size="small" busy={save.isPending} onClick={() => save.mutate()}>Save defaults</Button></>}>
      <div className="stack">
        <div className="grid-form">
          <Field label="Usual fee" hint="Offered when a request is approved; whoever approves can change it. Leave empty to enter it each time." error={fields.defaultFeeAmount}>
            <Input inputMode="decimal" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value })} placeholder="No usual fee" />
          </Field>
          <Field label="Payment currency" hint="The currency the fee is paid in. It must be switched on in the Paystack account.">
            <Select value={form.feeCurrency} onChange={(e) => setForm({ ...form, feeCurrency: e.target.value })}>
              {s.paymentCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Costing currency for a new business" hint="Given to a business created from a request, whatever currency the fee was paid in. Confirmed or changed when the business is reviewed." error={fields.defaultCostingCurrency}>
            <Input maxLength={3} value={form.costing} onChange={(e) => setForm({ ...form, costing: e.target.value })} style={{ textTransform: 'uppercase' }} />
          </Field>
        </div>
        {save.error && !Object.keys(fields).length && <Banner tone="error">{errorMessage(save.error)}</Banner>}
      </div>
    </Panel>
  );
}
