import { createHash, randomUUID } from 'node:crypto';
import { D, costPerStandardUnit } from '@egf/engine';
import type { Queryable } from '../db/types';
import { AppError } from '../errors';
import { audit } from '../lib/audit';
import { canMeasure, packUnitsOf, recordCosting } from '../lib/ingredient-costing';
import {
  ONBOARDING_FORMS, SOURCES, amount, monthName, monthOf, planDirectCost, planExpense, planExpenses, planIngredient, planPackaging, planProfile, planProjection,
  planRecipe, planSale, planYield, type RefSource,
} from '../lib/onboarding-forms';
import { insertIngredient, updateIngredientFromOnboarding } from '../routes/costing';
import { insertSale } from '../routes/analysis';
import { flagRatesFor } from './overhead';
import { recalculate } from './recalculate';

/**
 * Onboarding is where a business's information is entered; the costing modules read it. This
 * writes every entry of a client's onboarding onto the record it belongs to (an ingredient, a
 * packaging item, a product with its lines, a direct cost, an expense, a sales line, a
 * projection), and does so again whenever the entry changes, whoever changed it.
 *
 * Each entry is tied to one record (`onboarding_sync`), so it is never made twice. An entry is
 * written again only when it differs from what was last written, so a save that did not touch
 * it leaves its record alone. What cannot be written safely is not guessed: the reason is kept
 * beside the entry and shown to the team.
 *
 * Costings that depend on a changed record are recalculated as any other change recalculates
 * them. An approved costing stays as approved in `versions`; its recipe is marked as changed
 * until someone approves the new figures.
 */

export type SyncActor = { actorType: 'staff' | 'client' | 'onboarding' | 'anonymous'; actorId: string | null; ip?: string };
type Row = Record<string, unknown>;
type Link = {
  id: string; section: string; list: string; entry_ref: string; item: string; signature: string | null; target_table: string | null; target_id: string | null;
  applied: boolean; meta: Record<string, any>; notes: string[]; removed_at: string | null;
};
export type SyncNote = { section: string; item: string; reason: string };
export type SyncResult = {
  sections: string[];
  /** Entries now tied to a record, by kind: the state of the connection, not only what this run did. */
  created: Record<string, number>;
  /** What this run did. */
  changes: { added: string[]; updated: string[]; removed: string[] };
  /** Entries that are not, or not fully, in their module, and why. */
  skipped: SyncNote[];
  /** Costings this run recalculated. An approved one keeps its approved version. */
  affected: { id: string; name: string; status: string; changedSinceApproval: boolean }[];
  /** Set when the run could not finish; nothing of it was kept. */
  failed?: string;
};

const MASTER_TABLE: Record<RefSource, string> = { ingredients: 'ingredients', packaging: 'packaging_items', recipes: 'recipes' };
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((r): r is Row => !!r && typeof r === 'object' && !Array.isArray(r)) : []);
const norm = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const NORM_SQL = (col: string) => `regexp_replace(lower(trim(${col})), '\\s+', ' ', 'g')`;
/** The same answers give the same text whatever order their keys come back in (the database does not keep it). */
const canonical = (v: unknown): unknown => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as Row).sort().map((k) => [k, canonical((v as Row)[k])])) : v);
const signature = (...parts: unknown[]) => createHash('sha1').update(JSON.stringify(canonical(parts))).digest('hex');
const LIVE = new Set(['submitted', 'validated']);
/** The lists of each section whose entries are tied to records. */
const LISTS: [section: string, field: string][] = [
  ['ingredients', 'ingredients'], ['ingredient_yield', 'yields'], ['packaging', 'items'], ['recipes', 'recipes'], ['direct_costs', 'costs'],
  ['sales_history', 'productSales'], ['operating_costs', 'expenses'], ['operating_costs', 'projected'], ['projected_figures', 'figures'],
];
const titleOf = (section: string) => ONBOARDING_FORMS.find((f) => f.section === section)?.title ?? section;

/** A section is written onto the records once it is with the consultant, or once the team has saved it. */
const isLive = (s: { status: string; imported_at: unknown; synced_at: unknown; section: string }, force: string[]) =>
  s.status !== 'waived' && (LIVE.has(s.status) || !!s.synced_at || !!s.imported_at || force.includes(s.section));

/**
 * Runs the sync inside the caller's transaction, behind a savepoint: if it cannot finish, what
 * it did is undone and the caller's own change (the client's submission, the team's save) stands.
 */
export async function syncOnboardingSafely(q: Queryable, businessId: string, actor: SyncActor, opts: { force?: string[]; today: string }): Promise<SyncResult> {
  await q.query('SAVEPOINT onboarding_sync_run');
  try {
    const result = await syncOnboarding(q, businessId, actor, opts);
    await q.query('RELEASE SAVEPOINT onboarding_sync_run');
    return result;
  } catch (err) {
    await q.query('ROLLBACK TO SAVEPOINT onboarding_sync_run');
    const message = err instanceof Error ? err.message : String(err);
    await audit(q, { ...actor, businessId, action: 'onboarding.sync', entity: 'submissions', outcome: 'failed', after: { error: message.slice(0, 500) } });
    return { sections: [], created: {}, changes: { added: [], updated: [], removed: [] }, skipped: [], affected: [],
      failed: 'The information was saved, but it could not be passed on to the costing modules. Try “Update the modules” on the Onboarding tab.' };
  }
}

export async function syncOnboarding(q: Queryable, bid: string, actor: SyncActor, opts: { force?: string[]; today: string }): Promise<SyncResult> {
  const force = opts.force ?? [];
  const who = actor.actorId;
  const all = (await q.query('SELECT id, section, status, payload, imported_at, synced_at FROM submissions WHERE business_id = $1 ORDER BY section FOR UPDATE', [bid])).rows as
    { id: string; section: string; status: string; payload: Row | null; imported_at: string | null; synced_at: string | null }[];
  const live = all.filter((s) => isLive(s, force));
  const changes = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  const touchedRecipes = new Set<string>();

  // Every entry carries an id of its own, so its record is still found after the entry is renamed.
  for (const s of live) {
    const payload = { ...(s.payload ?? {}) } as Row;
    let stamped = false;
    for (const [section, field] of LISTS) {
      if (section !== s.section || !Array.isArray(payload[field])) continue;
      payload[field] = (payload[field] as unknown[]).map((r) => {
        if (!r || typeof r !== 'object' || Array.isArray(r) || text((r as Row).id)) return r;
        stamped = true;
        return { ...(r as Row), id: randomUUID() };
      });
    }
    if (stamped) { await q.query('UPDATE submissions SET payload = $2 WHERE id = $1', [s.id, JSON.stringify(payload)]); s.payload = payload; }
  }

  const sub = (section: string) => live.find((s) => s.section === section);
  /** Carried over before entries were tied to records: the records are taken as they stand. */
  const baseline = (section: string) => { const s = sub(section); return !!s && !!s.imported_at && !s.synced_at; };
  const entries = (section: string, field: string) => list(sub(section)?.payload?.[field]);

  const links = new Map<string, Link>();
  for (const l of (await q.query<Link>('SELECT id, section, list, entry_ref, item, signature, target_table, target_id, applied, meta, notes, removed_at FROM onboarding_sync WHERE business_id = $1', [bid])).rows) {
    links.set(`${l.section}|${l.list}|${l.entry_ref}`, l);
  }
  const linkOf = (section: string, field: string, ref: string) => links.get(`${section}|${field}|${ref}`);
  /** Nothing about the entry, or about what it depends on, has changed since it was last written. */
  const same = (l: Link | undefined, sig: string) => !!l && !l.removed_at && l.signature === sig;
  async function save(section: string, field: string, ref: string, v: { item: string; signature: string | null; table?: string | null; target?: string | null; applied: boolean; meta?: Record<string, any>; notes?: string[]; removed?: boolean }) {
    const row = (await q.query<Link>(
      `INSERT INTO onboarding_sync (business_id, section, list, entry_ref, item, signature, target_table, target_id, applied, meta, notes, removed_at, synced_at, synced_by, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $12 THEN now() END, now(), $13, $13)
       ON CONFLICT (business_id, section, list, entry_ref) DO UPDATE SET item = EXCLUDED.item, signature = EXCLUDED.signature, target_table = EXCLUDED.target_table,
         target_id = EXCLUDED.target_id, applied = EXCLUDED.applied, meta = EXCLUDED.meta, notes = EXCLUDED.notes, removed_at = EXCLUDED.removed_at,
         synced_at = now(), synced_by = EXCLUDED.synced_by
       RETURNING id, section, list, entry_ref, item, signature, target_table, target_id, applied, meta, notes, removed_at`,
      [bid, section, field, ref, v.item.slice(0, 300), v.signature, v.table ?? null, v.target ?? null, v.applied, JSON.stringify(v.meta ?? {}), JSON.stringify(v.notes ?? []), !!v.removed, who])).rows[0]!;
    links.set(`${section}|${field}|${ref}`, row);
  }

  let savepoints = 0;
  /** One entry's write. If it is refused, it alone is undone and the reason is returned. */
  async function attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
    const name = `onboarding_entry_${++savepoints}`;
    await q.query(`SAVEPOINT ${name}`);
    try {
      const value = await fn();
      await q.query(`RELEASE SAVEPOINT ${name}`);
      return { ok: true, value };
    } catch (err) {
      await q.query(`ROLLBACK TO SAVEPOINT ${name}`);
      if (err instanceof AppError) return { ok: false, reason: err.message };
      if ((err as { code?: string }).code === '23505') return { ok: false, reason: 'Another record already has these details' };
      throw err;
    }
  }
  const recalc = async (changed: Parameters<typeof recalculate>[2]) => {
    for (const o of await recalculate(q, bid, changed)) if (o.entity === 'recipes') touchedRecipes.add(o.id);
  };

  /**
   * The record a pick points at: the record itself, the record made from the picked entry, or
   * one with the entry's name (as it is now, or as it was when picked).
   */
  const linked = async (source: RefSource, id: string, name: string) => {
    const { section, field } = SOURCES[source];
    const entry = id ? list((all.find((x) => x.section === section)?.payload as Row | undefined)?.[field]).find((r) => text(r.id) === id) : undefined;
    const names = [...new Set([text(entry?.name), name].filter(Boolean).map((n) => n.toLowerCase()))];
    return (await q.query(
      `SELECT * FROM ${MASTER_TABLE[source]} WHERE business_id = $1 AND archived_at IS NULL AND (id::text = $2 OR onboarding_ref = $2 OR lower(name) = ANY($3::text[]))
        ORDER BY (id::text = $2) DESC, (onboarding_ref IS NOT DISTINCT FROM $2) DESC, created_at LIMIT 1`, [bid, id, names])).rows[0];
  };
  /** The record an entry of a named list belongs to: the one it is tied to, then the one carrying its id, then one with its name. */
  async function recordOf(table: string, l: Link | undefined, ref: string, name: string, refsInList: Set<string>) {
    if (l?.target_id) {
      const tied = (await q.query(`SELECT * FROM ${table} WHERE id = $1 AND business_id = $2 FOR UPDATE`, [l.target_id, bid])).rows[0];
      if (tied) return tied;
    }
    const found = (await q.query(
      `SELECT * FROM ${table} WHERE business_id = $1 AND (onboarding_ref = $2 OR (archived_at IS NULL AND ${NORM_SQL('name')} = $3))
        ORDER BY (onboarding_ref IS NOT DISTINCT FROM $2) DESC, archived_at NULLS FIRST, created_at LIMIT 1 FOR UPDATE`, [bid, ref, norm(name)])).rows[0];
    // A record that belongs to another entry of the same list is that entry's, whatever it is called.
    if (found && found.onboarding_ref && found.onboarding_ref !== ref && refsInList.has(found.onboarding_ref)) return { clash: true as const, name: found.name as string };
    return found;
  }
  const refsOf = (rows: Row[]) => new Set(rows.map((r) => text(r.id)).filter(Boolean));

  // ── Business profile: onto the business record itself, never a second record ──
  let profileNote: SyncNote | null = null;
  const profile = sub('business_profile')?.payload;
  if (profile) {
    const p = planProfile(profile);
    const before = (await q.query('SELECT business_type, operating_models, country, region, city, address, currency FROM businesses WHERE id = $1 FOR UPDATE', [bid])).rows[0];
    const after = (await q.query(
      `UPDATE businesses SET business_type = COALESCE($2, business_type),
              operating_models = CASE WHEN cardinality($3::text[]) > 0 THEN $3::text[] ELSE operating_models END,
              country = COALESCE($4, country), region = COALESCE($5, region), city = COALESCE($6, city), address = COALESCE($7, address),
              currency = COALESCE($8, currency)
        WHERE id = $1 AND (business_type, operating_models, country, region, city, address, currency) IS DISTINCT FROM
              (COALESCE($2, business_type), CASE WHEN cardinality($3::text[]) > 0 THEN $3::text[] ELSE operating_models END,
               COALESCE($4, country), COALESCE($5, region), COALESCE($6, city), COALESCE($7, address), COALESCE($8, currency))
        RETURNING business_type, operating_models, country, region, city, address, currency`,
      [bid, p.business_type, p.operating_models, p.country, p.region, p.city, p.address, p.currency])).rows[0];
    if (after) {
      await audit(q, { ...actor, businessId: bid, action: 'business.profile_from_onboarding', entity: 'businesses', entityId: bid, before, after });
      changes.updated.push('Business profile');
    }
    if (text(profile.currency) && !p.currency) profileNote = { section: 'business_profile', item: 'Costing currency', reason: 'Not a recognised currency, so the costing currency was left as it is' };
  }

  // ── Ingredients: one record per entry. 2 bags of 25 kg become two packs of 25 kg, costed per gram ──
  {
    const rows = entries('ingredients', 'ingredients');
    const refs = refsOf(rows);
    for (const row of rows) {
      const plan = planIngredient(row);
      const ref = text(row.id);
      if (!plan.name || !ref) continue;
      const sig = signature(row);
      const l = linkOf('ingredients', 'ingredients', ref);
      if (same(l, sig)) continue;
      const put = (v: Partial<Parameters<typeof save>[3]>) => save('ingredients', 'ingredients', ref, { item: plan.name, signature: sig, table: 'ingredients', target: l?.target_id ?? null, applied: false, ...v });
      const rec = await recordOf('ingredients', l, ref, plan.name, refs);
      if (rec?.clash) { await put({ notes: [`An ingredient called “${rec.name}” already belongs to another entry`] }); continue; }
      if (!plan.input) { await put({ applied: !!rec && !rec.archived_at, target: rec?.id ?? null, notes: [plan.problem!] }); continue; }
      if (!rec) {
        const made = await attempt(async () => {
          const { row: ing } = await insertIngredient(q, bid, who, plan.input!);
          await q.query('UPDATE ingredients SET onboarding_ref = $2 WHERE id = $1', [ing.id, ref]);
          return ing.id as string;
        });
        if (made.ok) { await put({ applied: true, target: made.value }); changes.added.push(`Ingredient: ${plan.name}`); }
        else await put({ signature: null, notes: [made.reason] });
        continue;
      }
      if (rec.onboarding_ref !== ref) await q.query('UPDATE ingredients SET onboarding_ref = $2 WHERE id = $1', [rec.id, ref]);
      // Already there before it was tied to this entry: the record is kept as it stands.
      if (!l) {
        await put({ applied: true, target: rec.id, notes: baseline('ingredients') ? [] : ['An ingredient with this name already exists. It is now tied to this entry, and its figures were left as they were'] });
        continue;
      }
      if (rec.archived_at && !l.removed_at) { await put({ target: rec.id, notes: ['This ingredient is retired in the workspace. Restore it under Ingredients for the change to apply'] }); continue; }
      const done = await attempt(async () => {
        if (rec.archived_at) await q.query('UPDATE ingredients SET archived_at = NULL, archived_by = NULL WHERE id = $1', [rec.id]);
        const r = await updateIngredientFromOnboarding(q, actor, rec.id, plan.input!, opts.today);
        for (const o of r.recalculated) if (o.entity === 'recipes') touchedRecipes.add(o.id);
      });
      if (done.ok) { await put({ applied: true, target: rec.id }); changes.updated.push(`Ingredient: ${plan.name}`); }
      else await put({ applied: !rec.archived_at, target: rec.id, signature: null, notes: [`The change could not be applied: ${done.reason}`] });
    }
  }

  // ── Yield: onto the ingredient it names. Worked out here from the two quantities ──
  for (const row of entries('ingredient_yield', 'yields')) {
    const y = planYield(row);
    const ref = text(row.id);
    if (!y.ingredient || !y.response || !ref) continue;
    const ing = (await q.query(
      `SELECT * FROM ingredients WHERE business_id = $1 AND ${NORM_SQL('name')} = $2 AND archived_at IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE`, [bid, norm(y.ingredient)])).rows[0];
    const sig = signature(row, ing?.id ?? null);
    const l = linkOf('ingredient_yield', 'yields', ref);
    if (same(l, sig)) continue;
    const kind = y.response === 'not_applicable' ? 'none' : y.yieldPct ? 'yield' : 'flag';
    const put = (v: Partial<Parameters<typeof save>[3]>) => save('ingredient_yield', 'yields', ref, { item: y.ingredient, signature: sig, table: 'ingredients', target: ing?.id ?? null, applied: false, meta: { kind }, ...v });
    if (!ing) {
      if (kind !== 'none') await put({ notes: [`There is no ingredient with this name in the workspace${y.yieldPct ? '' : '. Once it is added, its yield still needs deciding: the client had no figures'}`] });
      continue;
    }
    if (baseline('ingredient_yield') && !l) { await put({ applied: kind !== 'none' }); continue; }
    const had = l?.applied ? (l.meta.kind as string) : null;
    if (kind === 'none') {
      if (had === 'flag') await q.query(`UPDATE ingredients SET yield_review = NULL WHERE id = $1 AND yield_review = 'needed'`, [ing.id]);
      await put({});
      continue;
    }
    // A yield the team recorded itself is not replaced by the first reading of the client's answer.
    if (!had && (ing.yield_pct !== null || ing.usable_qty !== null)) { await put({ notes: ['This ingredient already has a yield recorded, which was left as it is'] }); continue; }
    const note = y.notes && !l ? `Client note on yield: ${y.notes}` : null;
    if (y.yieldPct) {
      await q.query(
        `UPDATE ingredients SET yield_pct = $2, yield_method = 'measured', costing_method = 'yield_adjusted', yield_review = NULL, usable_qty = NULL,
                yield_original_qty = NULL, yield_usable_qty = NULL, yield_unit = NULL, notes = left(concat_ws(E'\n', notes, $3::text), 2000) WHERE id = $1`,
        [ing.id, y.yieldPct, note]);
      await recalc({ entity: 'ingredient', id: ing.id });
      await recordCosting(q, ing.id, who, null, ing);
      await put({ applied: true });
    } else {
      // The client has no figures (or figures that cannot be used): the team decides the yield.
      if (had === 'yield') {
        await q.query(`UPDATE ingredients SET yield_pct = NULL, yield_method = NULL, costing_method = 'standard', yield_review = 'needed' WHERE id = $1`, [ing.id]);
        await recalc({ entity: 'ingredient', id: ing.id });
        await recordCosting(q, ing.id, who, null, ing);
      } else {
        await q.query(`UPDATE ingredients SET yield_review = 'needed', notes = left(concat_ws(E'\n', notes, $2::text), 2000) WHERE id = $1`, [ing.id, note]);
      }
      await put({ applied: true, notes: y.problem ? [`${y.problem}. The ingredient is flagged for a yield decision`] : [] });
    }
    (l ? changes.updated : changes.added).push(`Yield: ${y.ingredient}`);
  }

  // ── Packaging: the business's packaging records, kept apart from ingredients ──
  {
    const rows = entries('packaging', 'items');
    const refs = refsOf(rows);
    for (const row of rows) {
      const plan = planPackaging(row);
      const ref = text(row.id);
      if (!plan.name || !ref) continue;
      const sig = signature(row);
      const l = linkOf('packaging', 'items', ref);
      if (same(l, sig)) continue;
      const notes = plan.note ? [plan.note] : [];
      const put = (v: Partial<Parameters<typeof save>[3]>) => save('packaging', 'items', ref, { item: plan.name, signature: sig, table: 'packaging_items', target: l?.target_id ?? null, applied: false, notes, ...v });
      const rec = await recordOf('packaging_items', l, ref, plan.name, refs);
      if (rec?.clash) { await put({ notes: [`A packaging item called “${rec.name}” already belongs to another entry`] }); continue; }
      if (!plan.input) { await put({ applied: !!rec && !rec.archived_at, target: rec?.id ?? null, notes: [plan.problem!] }); continue; }
      const k = plan.input;
      const each = costPerStandardUnit(k.price, k.packCount, k.unitsPerPack);
      if (!each.ok) { await put({ applied: !!rec && !rec.archived_at, target: rec?.id ?? null, notes: [each.errors.map((e) => e.message).join('; ')] }); continue; }
      const cost = each.value.toFixed(6);
      if (!rec) {
        const made = await attempt(async () => (await q.query<{ id: string }>(
          `INSERT INTO packaging_items (business_id, name, category, purchase_unit, pack_count, units_per_pack, price, cost_per_unit, usual_qty, usual_per, notes, created_by, onboarding_ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
          [bid, k.name, k.category, k.purchaseUnit, k.packCount, k.unitsPerPack, k.price, cost, k.usualQty, k.usualPer, k.notes, who, ref])).rows[0]!.id);
        if (made.ok) { await put({ applied: true, target: made.value }); changes.added.push(`Packaging: ${plan.name}`); }
        else await put({ signature: null, notes: [made.reason] });
        continue;
      }
      if (rec.onboarding_ref !== ref) await q.query('UPDATE packaging_items SET onboarding_ref = $2 WHERE id = $1', [rec.id, ref]);
      if (!l) {
        await put({ applied: true, target: rec.id, notes: baseline('packaging') ? notes : ['A packaging item with this name already exists. It is now tied to this entry, and its figures were left as they were'] });
        continue;
      }
      if (rec.archived_at && !l.removed_at) { await put({ target: rec.id, notes: ['This packaging item is retired in the workspace. Restore it for the change to apply'] }); continue; }
      const done = await attempt(async () => {
        const after = (await q.query(
          `UPDATE packaging_items SET name = $2, category = $3, purchase_unit = $4, pack_count = $5, units_per_pack = $6, price = $7, cost_per_unit = $8, usual_qty = $9, usual_per = $10,
                  archived_at = NULL, archived_by = NULL WHERE id = $1 RETURNING *`,
          [rec.id, k.name, k.category, k.purchaseUnit, k.packCount, k.unitsPerPack, k.price, cost, k.usualQty, k.usualPer])).rows[0];
        // A new cost each reaches every product that uses the item.
        if (!new D(rec.cost_per_unit).eq(after.cost_per_unit)) {
          await q.query('UPDATE direct_cost_items SET unit_cost = round($2::numeric, 4) WHERE packaging_item_id = $1', [rec.id, after.cost_per_unit]);
          const used = (await q.query<{ id: string }>(
            `SELECT DISTINCT r.id FROM direct_cost_items d JOIN recipes r ON r.id = d.recipe_id WHERE d.packaging_item_id = $1 AND r.archived_at IS NULL`, [rec.id])).rows;
          for (const r of used) await recalc({ entity: 'recipe', id: r.id });
        }
        await audit(q, { ...actor, businessId: bid, action: 'packaging_item.update', entity: 'packaging_items', entityId: rec.id, before: rec, after: { ...after, source: 'onboarding' } });
      });
      if (done.ok) { await put({ applied: true, target: rec.id }); changes.updated.push(`Packaging: ${plan.name}`); }
      else await put({ applied: !rec.archived_at, target: rec.id, signature: null, notes: [`The change could not be applied: ${done.reason}`] });
    }
  }

  // ── Recipes: a product with its batch, its ingredient lines and its packaging, each line tied
  // to the ingredient or packaging record it was picked from, and today's selling price ──
  {
    const rows = entries('recipes', 'recipes');
    const refs = refsOf(rows);
    for (const row of rows) {
      const plan = planRecipe(row);
      const ref = text(row.id);
      if (!plan.name || !ref) continue;
      const ingredients: any[] = [];
      for (const ln of plan.lines) ingredients.push(await linked('ingredients', ln.id, ln.name));
      const packs: any[] = [];
      for (const k of plan.packaging) packs.push(await linked('packaging', k.id, k.name));
      // A line waits for its ingredient: once that is in the workspace, or its units change, the recipe is read again.
      const sig = signature(row, ingredients.map((i) => (i ? [i.id, i.standard_unit, i.custom_unit, i.pack_levels, i.density_g_per_ml, i.piece_qty, i.piece_unit] : null)), packs.map((p) => p?.id ?? null));
      const l = linkOf('recipes', 'recipes', ref);
      if (same(l, sig)) continue;
      const put = (v: Partial<Parameters<typeof save>[3]>) => save('recipes', 'recipes', ref, { item: plan.name, signature: sig, table: 'recipes', target: l?.target_id ?? null, applied: false, meta: l?.meta ?? {}, ...v });
      const rec = await recordOf('recipes', l, ref, plan.name, refs);
      if (rec?.clash) { await put({ notes: [`A product called “${rec.name}” already belongs to another entry`] }); continue; }
      if (!plan.input) { await put({ applied: !!rec && !rec.archived_at, target: rec?.id ?? null, notes: [plan.problem!] }); continue; }
      const p = plan.input;
      const countsOf = async (id: string) => (await q.query<{ lines: number; packs: number }>(
        `SELECT (SELECT count(*)::int FROM recipe_lines WHERE recipe_id = $1) AS lines,
                (SELECT count(*)::int FROM direct_cost_items WHERE recipe_id = $1 AND kind = 'packaging' AND packaging_item_id IS NOT NULL) AS packs`, [id])).rows[0]!;
      if (rec && !l) {
        if (rec.onboarding_ref !== ref) await q.query('UPDATE recipes SET onboarding_ref = $2 WHERE id = $1', [rec.id, ref]);
        const c = await countsOf(rec.id);
        await put({ applied: true, target: rec.id, meta: { lines: c.lines, packagingLines: c.packs, lineIngredients: [], packIds: [], price: p.currentPrice, notes: null },
          notes: baseline('recipes') ? [] : ['A product with this name already exists. It is now tied to this entry, and its recipe was left as it was'] });
        continue;
      }
      if (rec && rec.archived_at && !l!.removed_at) { await put({ target: rec.id, notes: ['This product is retired in the workspace. Restore it under Recipes for the change to apply'] }); continue; }

      const notes: string[] = [];
      const done = await attempt(async () => {
        let id: string;
        if (!rec) {
          id = (await q.query<{ id: string }>(
            `INSERT INTO recipes (business_id, name, category, portion_size, expected_output, expected_saleable_output, output_unit, notes, onboarding_ref, created_by,
               production_unit, batch_size, batch_unit, portion_qty, portion_unit)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $7, $11, $12, $13, $14) RETURNING id`,
            [bid, p.name, p.category, p.portionSize, p.expectedOutput, p.expectedSaleableOutput, p.outputUnit, p.notes, ref, who, p.batchSize, p.batchUnit, p.portionQty, p.portionUnit])).rows[0]!.id;
        } else {
          id = rec.id;
          const twin = (await q.query<{ name: string }>(
            `SELECT name FROM recipes WHERE business_id = $1 AND archived_at IS NULL AND id <> $2 AND ${NORM_SQL('name')} = $3 LIMIT 1`, [bid, id, norm(p.name)])).rows[0];
          if (twin) throw new AppError(409, 'DUPLICATE_NAME', `another product is already called “${twin.name}”`);
          // The notes are replaced only while they are still the ones written from onboarding.
          const keepNotes = l!.meta.notes !== undefined && l!.meta.notes !== null && rec.notes !== l!.meta.notes;
          const after = (await q.query(
            `UPDATE recipes SET name = $2, category = $3, portion_size = $4, expected_output = $5, expected_saleable_output = $6, output_unit = $7, production_unit = $7,
                    batch_size = $8, batch_unit = $9, portion_qty = $10, portion_unit = $11, notes = CASE WHEN $13 THEN notes ELSE $12 END, onboarding_ref = $14,
                    archived_at = NULL, archived_by = NULL WHERE id = $1 RETURNING *`,
            [id, p.name, p.category, p.portionSize, p.expectedOutput, p.expectedSaleableOutput, p.outputUnit, p.batchSize, p.batchUnit, p.portionQty, p.portionUnit, p.notes, keepNotes || l!.meta.notes == null, ref])).rows[0];
          // The lines and packaging this entry put there are replaced; anything the team added beside them stays.
          await q.query('DELETE FROM recipe_lines WHERE recipe_id = $1 AND ingredient_id = ANY($2::uuid[])', [id, l!.meta.lineIngredients ?? []]);
          await q.query(`DELETE FROM direct_cost_items WHERE recipe_id = $1 AND kind = 'packaging' AND packaging_item_id = ANY($2::uuid[])`, [id, l!.meta.packIds ?? []]);
          // Changing an approved recipe starts a new draft version; the approved one stays in `versions`.
          if (after.status === 'approved') await q.query(`UPDATE recipes SET status = 'draft', version_no = version_no + 1, changed_since_approval = false WHERE id = $1`, [id]);
          await audit(q, { ...actor, businessId: bid, action: 'recipe.update', entity: 'recipes', entityId: id, before: { name: rec.name, status: rec.status, version_no: rec.version_no }, after: { name: after.name, source: 'onboarding' } });
        }
        const lineIngredients: string[] = [];
        for (const [position, ln] of plan.lines.entries()) {
          const ing = ingredients[position];
          if (!ing) { notes.push(`Ingredient “${ln.name}” is not in the workspace, so its line was left out. Add the ingredient in Ingredient Information and the line follows.`); continue; }
          if (!ln.qty || Number(ln.qty) <= 0) { notes.push(`Ingredient “${ing.name}” has no quantity, so its line was left out`); continue; }
          // The unit the client measures in must be one this ingredient can be costed from.
          const unit = packUnitsOf(ing).find((u) => u.name.toLowerCase() === ln.unit)?.name ?? ln.unit;
          if (!canMeasure(ing, unit, ln.qty)) {
            notes.push(`Ingredient “${ing.name}” is measured in ${ln.unitLabel || 'an unknown unit'} in this recipe but costed per ${ing.standard_unit}, so its line was left out. Give a quantity that can be converted.`);
            continue;
          }
          if (lineIngredients.includes(ing.id) || (await q.query('SELECT 1 FROM recipe_lines WHERE recipe_id = $1 AND ingredient_id = $2', [id, ing.id])).rows.length) continue;
          await q.query('INSERT INTO recipe_lines (business_id, recipe_id, ingredient_id, qty, unit, created_by, position) VALUES ($1, $2, $3, $4, $5, $6, $7)', [bid, id, ing.id, ln.qty, unit, who, position]);
          lineIngredients.push(ing.id);
        }
        const packIds: string[] = [];
        for (const [n, k] of plan.packaging.entries()) {
          const pack = packs[n];
          if (!pack) { notes.push(`Packaging item “${k.name}” is not in the workspace, so it was left out`); continue; }
          if (!k.qty || Number(k.qty) <= 0) { notes.push(`Packaging item “${pack.name}” has no quantity, so it was left out`); continue; }
          if (packIds.includes(pack.id) || (await q.query(`SELECT 1 FROM direct_cost_items WHERE recipe_id = $1 AND packaging_item_id = $2`, [id, pack.id])).rows.length) continue;
          // A recipe's costs are for the batch: so many for each product sold is that many times the saleable output.
          const qty = k.per === 'product' ? new D(k.qty).times(p.expectedSaleableOutput).toDecimalPlaces(6).toString() : k.qty;
          await q.query(
            `INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, packaging_item_id, created_by) VALUES ($1, $2, 'packaging', $3, $4, $5, $6, $7)`,
            [bid, id, pack.name, qty, new D(pack.cost_per_unit).toFixed(4), pack.id, who]);
          packIds.push(pack.id);
        }
        // Today's selling price follows the entry only when the entry's own price changed.
        if (!rec || (l!.meta.price ?? null) !== p.currentPrice) {
          if (p.currentPrice) {
            await q.query(
              `INSERT INTO pricing (business_id, recipe_id, current_price, created_by) VALUES ($1, $2, $3, $4)
               ON CONFLICT (recipe_id) DO UPDATE SET current_price = EXCLUDED.current_price`, [bid, id, p.currentPrice, who]);
          } else if (rec) {
            await q.query('UPDATE pricing SET current_price = NULL WHERE recipe_id = $1', [id]);
          }
        }
        await recalc({ entity: 'recipe', id });
        return { id, meta: { lines: lineIngredients.length, packagingLines: packIds.length, lineIngredients, packIds, price: p.currentPrice, notes: p.notes } };
      });
      if (done.ok) {
        await put({ applied: true, target: done.value.id, meta: done.value.meta, notes: [...notes, ...plan.attention] });
        (rec ? changes.updated : changes.added).push(`Product: ${plan.name}`);
      } else {
        await put({ applied: !!rec && !rec.archived_at, target: rec?.id ?? null, signature: null, notes: [`${rec ? 'The change could not be applied' : 'It could not be added'}: ${done.reason}`] });
      }
    }
  }

  // ── Other direct production costs: onto the product each belongs to, as a direct cost of one
  // batch. Never an operating expense, which is where overhead is worked out from ──
  for (const row of entries('direct_costs', 'costs')) {
    const cost = planDirectCost(row);
    const ref = text(row.id);
    if (!cost.description || !ref) continue;
    const recipe = await linked('recipes', cost.productId, cost.productName);
    const sig = signature(row, recipe?.id ?? null);
    const l = linkOf('direct_costs', 'costs', ref);
    if (same(l, sig)) continue;
    const put = (v: Partial<Parameters<typeof save>[3]>) => save('direct_costs', 'costs', ref, { item: cost.description, signature: sig, table: 'direct_cost_items', applied: false, meta: l?.meta ?? {}, ...v });
    /** The cost this entry put on a product. The recipe editor rewrites its lines, so it is found by what it says, not by id. */
    const placed = async (m: Record<string, any>) => (m.recipeId
      ? (await q.query<{ id: string }>('SELECT id FROM direct_cost_items WHERE recipe_id = $1 AND kind = $2 AND description = $3 AND packaging_item_id IS NULL LIMIT 1', [m.recipeId, m.kind, m.description])).rows[0]
      : undefined);
    if (!cost.input) { await put({ applied: !!(l?.applied), notes: [cost.problem!] }); continue; }
    const meta = { recipeId: recipe?.id ?? null, kind: cost.input.kind, description: cost.input.description };
    if (baseline('direct_costs') && !l) { await put({ applied: !!recipe && !!(await placed(meta)), meta }); continue; }
    const old = l?.applied ? await placed(l.meta) : undefined;
    if (!recipe) {
      if (old) { await q.query('DELETE FROM direct_cost_items WHERE id = $1', [old.id]); await recalc({ entity: 'recipe', id: l!.meta.recipeId }); }
      await put({ meta, notes: [`Product “${cost.productName}” is not in the workspace, so this cost has nothing to attach to. Add the product in Recipe Information and the cost follows.`] });
      continue;
    }
    if (old && l!.meta.recipeId === recipe.id) {
      await q.query('UPDATE direct_cost_items SET kind = $2, description = $3, unit_cost = $4 WHERE id = $1', [old.id, cost.input.kind, cost.input.description, cost.input.amount]);
    } else {
      if (old) { await q.query('DELETE FROM direct_cost_items WHERE id = $1', [old.id]); await recalc({ entity: 'recipe', id: l!.meta.recipeId }); }
      await q.query(
        `INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, created_by) VALUES ($1, $2, $3, $4, 1, $5, $6)`,
        [bid, recipe.id, cost.input.kind, cost.input.description, cost.input.amount, who]);
      if (cost.notes && !l) await q.query(`UPDATE recipes SET notes = left(concat_ws(E'\n', notes, $2::text), 2000) WHERE id = $1`, [recipe.id, `Client note on “${cost.description}”: ${cost.notes}`]);
    }
    await recalc({ entity: 'recipe', id: recipe.id });
    await put({ applied: true, meta });
    (l?.applied ? changes.updated : changes.added).push(`Direct cost: ${cost.description}`);
  }

  // ── Total revenue by month, as the provisional form asked for it. Read once; never overwrites
  // a month the team has entered ──
  let revenueMonths = 0;
  const legacyRevenue: SyncNote[] = [];
  {
    const s = sub('sales_history');
    if (s && !s.synced_at && !s.imported_at) {
      for (const row of list(s.payload?.monthlyRevenue)) {
        const m = monthOf(row.month);
        const revenue = amount(row.revenue);
        if (!m || revenue === null) { if (text(row.month) || text(row.revenue)) legacyRevenue.push({ section: 'sales_history', item: text(row.month) || 'Revenue row', reason: 'Month or revenue is not readable' }); continue; }
        const ins = await q.query(`INSERT INTO revenue_periods (business_id, period, revenue, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (business_id, period) DO NOTHING RETURNING id`, [bid, m, revenue, who]);
        if (ins.rows.length) revenueMonths++;
        else legacyRevenue.push({ section: 'sales_history', item: m, reason: 'Revenue is already recorded for this month' });
      }
    }
  }

  // ── Product sales: actual figures, each tied to the product the client picked. A product that
  // is none of theirs still goes in, as "Not matched", which keeps it out of the product analysis
  // until the team has looked at it. A changed line is voided and entered again, never erased ──
  for (const row of entries('sales_history', 'productSales')) {
    const sale = planSale(row);
    const ref = text(row.id);
    if (!sale.product || !ref) continue;
    const recipe = await linked('recipes', sale.productId, sale.product);
    const sig = signature(row, recipe?.id ?? null);
    const l = linkOf('sales_history', 'productSales', ref);
    if (same(l, sig)) continue;
    const item = `${sale.product}${sale.period ? ` (${monthName(sale.period)})` : ''}`;
    const put = (v: Partial<Parameters<typeof save>[3]>) => save('sales_history', 'productSales', ref, { item, signature: sig, table: 'sales_summaries', target: l?.target_id ?? null, applied: false, ...v });
    if (sale.problem) { await put({ applied: !!l?.applied, notes: [`${sale.problem}. Correct this record in Product Sales Information`] }); continue; }
    const productName = (recipe?.name as string | undefined) ?? sale.product;
    const others = (await q.query<{ id: string }>(
      `SELECT id FROM sales_summaries WHERE business_id = $1 AND period = $2 AND lower(product_name) = lower($3) AND voided_at IS NULL AND id IS DISTINCT FROM $4::uuid LIMIT 1`,
      [bid, sale.period, productName, l?.target_id ?? null])).rows[0];
    if (baseline('sales_history') && !l) { await put({ applied: !!others, target: others?.id ?? null, meta: { unmatched: !recipe } }); continue; }
    if (others) { await put({ applied: !!l?.applied, notes: ['Sales are already recorded for this product and month'] }); continue; }
    if (l?.target_id) await q.query('UPDATE sales_summaries SET voided_at = now(), voided_by = $2 WHERE id = $1 AND voided_at IS NULL', [l.target_id, who]);
    const made = await insertSale(q, bid, who, { period: sale.period!, productName, qtySold: sale.qtySold!, revenue: sale.revenue!, ...(recipe ? { productId: recipe.id as string } : {}) });
    await put({ applied: true, target: made.id, meta: { unmatched: !recipe },
      notes: recipe ? [] : ['Not one of the products in the workspace. For internal review: the line is on the Sales tab as “Not matched”. Match it to a product there, or add the product in Recipe Information.'] });
    (l?.applied ? changes.updated : changes.added).push(`Sales: ${item}`);
  }

  // ── Operating expenses the business has actually had: onto the Overhead tab, with the amount
  // and frequency the client gave and the comparable monthly figure beside them. Whether each is
  // fixed or variable is the team's decision, and is kept when the entry changes ──
  {
    const named = entries('operating_costs', 'expenses').filter((r) => planExpense(r).name);
    const plans = planExpenses(named);
    const told = new Set<string>();
    for (const [n, row] of named.entries()) {
      const e = plans[n]!;
      const ref = text(row.id);
      if (!ref) continue;
      const sig = signature(row, e.frequency, !!e.repeated);
      const l = linkOf('operating_costs', 'expenses', ref);
      const item = `${e.name}${e.period ? ` (${monthName(e.period)})` : ''}`;
      const repeats = e.repeated && e.frequency !== 'monthly' && !told.has(e.name.toLowerCase());
      if (repeats) told.add(e.name.toLowerCase());
      if (same(l, sig)) continue;
      const put = (v: Partial<Parameters<typeof save>[3]>) => save('operating_costs', 'expenses', ref, { item, signature: sig, table: 'expenses', target: l?.target_id ?? null, applied: false, meta: l?.meta ?? {}, ...v });
      if (!e.amount || !e.period || !e.frequency || !e.monthlyAmount) { await put({ applied: !!l?.applied, notes: [`${e.problem}. Change the entry in Operating Expenses to a frequency that can be counted, or correct it there`] }); continue; }
      const note = `From onboarding: paid ${e.frequencyLabel.toLowerCase()}.${e.notes ? ` Client note: ${e.notes}` : ''}`.slice(0, 2000);
      const notes = repeats ? ['Given for more than one month with a recurring frequency, so the later months count the entries together. Take the earlier ones out if the later one replaces them.'] : [];
      if (baseline('operating_costs') && !l) {
        const there = (await q.query<{ id: string }>(
          `SELECT id FROM expenses WHERE business_id = $1 AND lower(description) = lower($2) AND period = $3 AND archived_at IS NULL ORDER BY created_at LIMIT 1`, [bid, e.name, e.period])).rows[0];
        await put({ applied: !!there, target: there?.id ?? null, meta: { notes: null } });
        continue;
      }
      const cur = l?.target_id ? (await q.query('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [l.target_id])).rows[0] : undefined;
      if (cur && cur.archived_at && !l!.removed_at) { await put({ notes: ['This expense is retired on the Overhead tab. Restore it there for the change to apply'] }); continue; }
      if (cur) {
        const after = (await q.query(
          `UPDATE expenses SET description = $2, category = $3, amount = $4, monthly_amount = $5, period = $6, frequency = $7, notes = CASE WHEN $9 THEN $8 ELSE notes END,
                  archived_at = NULL, archived_by = NULL WHERE id = $1 RETURNING *`,
          [cur.id, e.name, e.category, e.amount, e.monthlyAmount, e.period, e.frequency, note, l!.meta.notes != null && cur.notes === l!.meta.notes])).rows[0];
        if (cur.classification === 'overhead') await flagRatesFor(q, bid, [cur.period, after.period], [cur.frequency, after.frequency].find((f: string) => f !== 'monthly') ?? 'monthly');
        await audit(q, { ...actor, businessId: bid, action: 'expense.update', entity: 'expenses', entityId: cur.id, before: cur, after: { ...after, source: 'onboarding' } });
        await put({ applied: true, target: cur.id, meta: { notes: after.notes === note ? note : null }, notes });
        changes.updated.push(`Expense: ${item}`);
      } else {
        const made = (await q.query<{ id: string }>(
          `INSERT INTO expenses (business_id, description, category, amount, monthly_amount, period, frequency, classification, cost_behaviour, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'overhead', 'unclassified', $8, $9) RETURNING id`,
          [bid, e.name, e.category, e.amount, e.monthlyAmount, e.period, e.frequency, note, who])).rows[0]!;
        await flagRatesFor(q, bid, [e.period], e.frequency);
        await put({ applied: true, target: made.id, meta: { notes: note }, notes });
        changes.added.push(`Expense: ${item}`);
      }
    }
  }
  // Expenses the client only expects: into the projected expenses, never the expenses above.
  for (const row of entries('operating_costs', 'projected')) {
    const e = planExpense(row);
    const ref = text(row.id);
    if (!e.name || !ref) continue;
    const sig = signature(row);
    const l = linkOf('operating_costs', 'projected', ref);
    if (same(l, sig)) continue;
    const item = `${e.name}${e.period ? ` (${monthName(e.period)})` : ''}, projected`;
    const put = (v: Partial<Parameters<typeof save>[3]>) => save('operating_costs', 'projected', ref, { item, signature: sig, table: 'projected_expenses', target: l?.target_id ?? null, applied: false, ...v });
    if (!e.amount || !e.period) { await put({ applied: !!l?.applied, notes: [e.problem!] }); continue; }
    if (baseline('operating_costs') && !l) {
      const there = (await q.query<{ id: string }>(
        `SELECT id FROM projected_expenses WHERE business_id = $1 AND lower(description) = lower($2) AND period = $3 AND archived_at IS NULL ORDER BY created_at LIMIT 1`, [bid, e.name, e.period])).rows[0];
      await put({ applied: !!there, target: there?.id ?? null });
      continue;
    }
    const values = [e.name, e.category, e.amount, e.frequencyLabel.slice(0, 100) || 'Not given', e.monthlyAmount, e.period, e.notes || null];
    const notes = e.monthlyAmount ? [] : [`${e.problem}. It is kept with the projected expenses, without a monthly figure`];
    if (l?.target_id) {
      await q.query(
        `UPDATE projected_expenses SET description = $2, category = $3, amount = $4, frequency = $5, monthly_amount = $6, period = $7, notes = $8, archived_at = NULL WHERE id = $1`, [l.target_id, ...values]);
      await put({ applied: true, notes });
      changes.updated.push(`Projected expense: ${e.name}`);
    } else {
      const made = (await q.query<{ id: string }>(
        `INSERT INTO projected_expenses (business_id, description, category, amount, frequency, monthly_amount, period, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [bid, ...values, who])).rows[0]!;
      await put({ applied: true, target: made.id, notes });
      changes.added.push(`Projected expense: ${e.name}`);
    }
  }

  // ── Projected sales: a table of their own, for a projected overhead rate. Nothing here touches
  // revenue by month, sales or expenses, which hold what actually happened ──
  for (const row of entries('projected_figures', 'figures')) {
    const p = planProjection(row);
    const ref = text(row.id);
    if ((!p.period && !p.revenue && !p.expenses) || !ref) continue;
    const sig = signature(row);
    const l = linkOf('projected_figures', 'figures', ref);
    if (same(l, sig)) continue;
    const item = p.period ? monthName(p.period) : 'Projection';
    const put = (v: Partial<Parameters<typeof save>[3]>) => save('projected_figures', 'figures', ref, { item, signature: sig, table: 'projected_figures', target: l?.target_id ?? null, applied: false, ...v });
    if (p.problem) { await put({ applied: !!l?.applied, notes: [p.problem] }); continue; }
    const there = (await q.query<{ id: string; archived_at: string | null }>('SELECT id, archived_at FROM projected_figures WHERE business_id = $1 AND period = $2 FOR UPDATE', [bid, p.period])).rows[0];
    if (baseline('projected_figures') && !l) { await put({ applied: !!there && !there.archived_at, target: there?.id ?? null }); continue; }
    // A month that already has figures from elsewhere keeps them.
    if (there && there.id !== l?.target_id && !there.archived_at) { await put({ applied: !!l?.applied, notes: ['Projected figures are already recorded for this month'] }); continue; }
    const done = await attempt(async () => {
      const id = l?.target_id && there?.id !== l.target_id ? l.target_id : there?.id;
      if (id) {
        if (there && there.id !== id) throw new AppError(409, 'DUPLICATE', 'Projected figures are already recorded for this month');
        await q.query('UPDATE projected_figures SET period = $2, monthly_revenue = $3, monthly_expenses = $4, assumptions = $5, archived_at = NULL WHERE id = $1', [id, p.period, p.revenue, p.expenses, p.notes || null]);
        return id;
      }
      return (await q.query<{ id: string }>(
        `INSERT INTO projected_figures (business_id, period, monthly_revenue, monthly_expenses, assumptions, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [bid, p.period, p.revenue, p.expenses, p.notes || null, who])).rows[0]!.id;
    });
    if (done.ok) { await put({ applied: true, target: done.value }); (l?.applied ? changes.updated : changes.added).push(`Projection: ${item}`); }
    else await put({ applied: !!l?.applied, signature: null, notes: [done.reason] });
  }

  // ── Entries taken out of onboarding. A record is retired, a sales line voided, never erased;
  // a record something still depends on is kept, and the team is told why ──
  for (const [section, field] of [['direct_costs', 'costs'], ['sales_history', 'productSales'], ['recipes', 'recipes'], ['packaging', 'items'], ['ingredients', 'ingredients'],
    ['ingredient_yield', 'yields'], ['operating_costs', 'expenses'], ['operating_costs', 'projected'], ['projected_figures', 'figures']] as const) {
    if (!sub(section)) continue;
    const present = refsOf(entries(section, field));
    for (const l of [...links.values()].filter((x) => x.section === section && x.list === field && !x.removed_at && !present.has(x.entry_ref))) {
      const gone = (notes: string[] = []) => save(section, field, l.entry_ref, { item: l.item, signature: null, table: l.target_table, target: l.target_id, applied: false, meta: l.meta, removed: true, notes });
      const kept = (reason: string) => save(section, field, l.entry_ref, { item: l.item, signature: null, table: l.target_table, target: l.target_id, applied: l.applied, meta: l.meta, notes: [reason] });
      const wasThere = l.applied && !!l.target_id;
      if (field === 'costs') {
        const old = l.applied && l.meta.recipeId
          ? (await q.query<{ id: string }>('SELECT id FROM direct_cost_items WHERE recipe_id = $1 AND kind = $2 AND description = $3 AND packaging_item_id IS NULL LIMIT 1', [l.meta.recipeId, l.meta.kind, l.meta.description])).rows[0] : undefined;
        if (old) { await q.query('DELETE FROM direct_cost_items WHERE id = $1', [old.id]); await recalc({ entity: 'recipe', id: l.meta.recipeId }); changes.removed.push(`Direct cost: ${l.item}`); }
        await gone();
      } else if (field === 'productSales') {
        if (wasThere && (await q.query('UPDATE sales_summaries SET voided_at = now(), voided_by = $2 WHERE id = $1 AND voided_at IS NULL', [l.target_id, who])).rowCount) changes.removed.push(`Sales: ${l.item}`);
        await gone();
      } else if (field === 'recipes' || field === 'items' || field === 'ingredients') {
        const table = field === 'recipes' ? 'recipes' : field === 'items' ? 'packaging_items' : 'ingredients';
        const rec = wasThere ? (await q.query(`SELECT * FROM ${table} WHERE id = $1 AND archived_at IS NULL FOR UPDATE`, [l.target_id])).rows[0] : undefined;
        if (!rec) { await gone(); continue; }
        let used: string[] = [];
        if (table === 'ingredients') used = (await q.query<{ name: string }>(`SELECT DISTINCT r.name FROM recipe_lines x JOIN recipes r ON r.id = x.recipe_id WHERE x.ingredient_id = $1 AND r.archived_at IS NULL ORDER BY 1`, [rec.id])).rows.map((r) => r.name);
        if (table === 'packaging_items') used = (await q.query<{ name: string }>(`SELECT DISTINCT r.name FROM direct_cost_items x JOIN recipes r ON r.id = x.recipe_id WHERE x.packaging_item_id = $1 AND r.archived_at IS NULL ORDER BY 1`, [rec.id])).rows.map((r) => r.name);
        if (used.length) { await kept(`Taken out of onboarding, but still used in ${used.slice(0, 5).join(', ')}, so the record was kept. Take it out of ${used.length === 1 ? 'that recipe' : 'those recipes'} first.`); continue; }
        if (table === 'recipes' && (await q.query(`SELECT 1 FROM versions WHERE entity = 'recipes' AND entity_id = $1 LIMIT 1`, [rec.id])).rows.length) {
          await kept('Taken out of onboarding, but it has an approved costing, so the product was kept. Retire it under Recipes if it is no longer sold.');
          continue;
        }
        await q.query(`UPDATE ${table} SET archived_at = now(), archived_by = $2 WHERE id = $1`, [rec.id, who]);
        await audit(q, { ...actor, businessId: bid, action: `${table === 'recipes' ? 'recipe' : table === 'ingredients' ? 'ingredient' : 'packaging item'}.retire`, entity: table, entityId: rec.id,
          after: { name: rec.name, reason: 'Taken out of the client’s onboarding' } });
        changes.removed.push(`${table === 'recipes' ? 'Product' : table === 'ingredients' ? 'Ingredient' : 'Packaging'}: ${rec.name}`);
        await gone();
      } else if (field === 'expenses') {
        const rec = wasThere ? (await q.query('SELECT * FROM expenses WHERE id = $1 AND archived_at IS NULL FOR UPDATE', [l.target_id])).rows[0] : undefined;
        if (rec) {
          await q.query('UPDATE expenses SET archived_at = now(), archived_by = $2 WHERE id = $1', [rec.id, who]);
          if (rec.classification === 'overhead') await flagRatesFor(q, bid, [rec.period], rec.frequency);
          await audit(q, { ...actor, businessId: bid, action: 'expense.retire', entity: 'expenses', entityId: rec.id, after: { name: rec.description, reason: 'Taken out of the client’s onboarding' } });
          changes.removed.push(`Expense: ${l.item}`);
        }
        await gone();
      } else if (field === 'projected' || field === 'figures') {
        if (wasThere && (await q.query(`UPDATE ${field === 'projected' ? 'projected_expenses' : 'projected_figures'} SET archived_at = now() WHERE id = $1 AND archived_at IS NULL`, [l.target_id])).rowCount) {
          changes.removed.push(`${field === 'projected' ? 'Projected expense' : 'Projection'}: ${l.item.replace(/, projected$/, '')}`);
        }
        await gone();
      } else {
        // A yield entry taken out leaves the ingredient's yield with the team.
        if (l.applied && l.meta.kind === 'flag' && l.target_id) await q.query(`UPDATE ingredients SET yield_review = NULL WHERE id = $1 AND yield_review = 'needed'`, [l.target_id]);
        await gone();
      }
    }
  }

  if (live.length) await q.query('UPDATE submissions SET synced_at = now(), imported_at = COALESCE(imported_at, now()) WHERE id = ANY($1::uuid[])', [live.map((s) => s.id)]);

  // ── Where the connection stands ──
  const current = [...links.values()].filter((l) => !l.removed_at);
  const count = (field: string, section: string, f: (l: Link) => boolean = () => true) => current.filter((l) => l.section === section && l.list === field && l.applied && f(l)).length;
  const sum = (key: string) => current.filter((l) => l.list === 'recipes' && l.applied).reduce((n, l) => n + (Number(l.meta[key]) || 0), 0);
  const created = {
    profile: profile ? 1 : 0, ingredients: count('ingredients', 'ingredients'), yields: count('yields', 'ingredient_yield', (l) => l.meta.kind === 'yield'),
    yieldFlags: count('yields', 'ingredient_yield', (l) => l.meta.kind === 'flag'), packaging: count('items', 'packaging'), products: count('recipes', 'recipes'),
    recipeLines: sum('lines'), packagingLines: sum('packagingLines'), directCosts: count('costs', 'direct_costs'), expenses: count('expenses', 'operating_costs'),
    projectedExpenses: count('projected', 'operating_costs'), revenueMonths, salesLines: count('productSales', 'sales_history'),
    salesUnmatched: count('productSales', 'sales_history', (l) => !!l.meta.unmatched), projections: count('figures', 'projected_figures'),
  };
  const skipped: SyncNote[] = [
    ...(profileNote ? [profileNote] : []),
    ...LISTS.flatMap(([section, field]) => current.filter((l) => l.section === section && l.list === field).flatMap((l) => l.notes.map((reason) => ({ section, item: l.item, reason })))),
    ...legacyRevenue,
  ];
  const affected = touchedRecipes.size
    ? (await q.query<{ id: string; name: string; status: string; changed_since_approval: boolean }>(
        'SELECT id, name, status, changed_since_approval FROM recipes WHERE id = ANY($1::uuid[]) AND archived_at IS NULL ORDER BY lower(name)', [[...touchedRecipes]])).rows
        .map((r) => ({ id: r.id, name: r.name, status: r.status, changedSinceApproval: r.changed_since_approval }))
    : [];
  const result: SyncResult = { sections: live.map((s) => s.section), created, changes, skipped, affected };
  if (changes.added.length + changes.updated.length + changes.removed.length > 0) {
    await audit(q, { ...actor, businessId: bid, action: 'onboarding.sync', entity: 'submissions',
      after: { sections: result.sections, added: changes.added.slice(0, 200), updated: changes.updated.slice(0, 200), removed: changes.removed.slice(0, 200), recalculated: affected.map((a) => a.name).slice(0, 200) } });
  }
  return result;
}

/** What is not, or not fully, in the modules, section by section, for the Onboarding tab. */
export async function syncState(q: Queryable, businessId: string) {
  const rows = (await q.query<{ section: string; list: string; item: string; applied: boolean; notes: string[]; target_table: string | null; target_id: string | null; entry_ref: string }>(
    `SELECT section, list, item, applied, notes, target_table, target_id, entry_ref FROM onboarding_sync WHERE business_id = $1 AND removed_at IS NULL ORDER BY section, item`, [businessId])).rows;
  const bySection: Record<string, { connected: number; notes: { item: string; note: string }[] }> = {};
  for (const r of rows) {
    const s = (bySection[r.section] ??= { connected: 0, notes: [] });
    if (r.applied) s.connected++;
    for (const note of r.notes) s.notes.push({ item: r.item, note });
  }
  return bySection;
}

export { titleOf as sectionTitle };
