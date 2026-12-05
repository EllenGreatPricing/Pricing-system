import type { Database } from './types';

/**
 * Confirms a hosted database is set up the way requests need it: the login
 * role can drop to egf_app, and the host's public Data API roles hold no
 * grants on the tables. Throws with the reason when it is not.
 */
export async function checkHostedDatabase(db: Database): Promise<string[]> {
  const report: string[] = [];
  const who = (await db.transaction((q) => q.query<{ u: string; v: string }>('SELECT current_user AS u, version() AS v'))).rows[0]!;
  report.push(`connected as ${who.u} (${who.v.split(' ').slice(0, 2).join(' ')})`);

  const tables = await db.transaction(async (q) => {
    // The first step of every request: it fails here if the login role is not a member of egf_app.
    await q.query('SET LOCAL ROLE egf_app');
    const me = (await q.query<{ u: string }>('SELECT current_user AS u')).rows[0]!.u;
    if (me !== 'egf_app') throw new Error(`requests would run as ${me}, not egf_app`);
    return (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`)).rows[0]!.n;
  });
  if (tables === 0) throw new Error('egf_app can see no tables. Run the migrations first.');
  report.push(`requests run as egf_app, which can see ${tables} tables`);

  const open = (
    await db.transaction((q) =>
      q.query<{ grantee: string; n: number }>(
        `SELECT grantee, count(*)::int AS n FROM information_schema.role_table_grants
          WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'service_role') GROUP BY grantee`,
      ),
    )
  ).rows;
  if (open.length) throw new Error(`Data API roles still hold table grants: ${open.map((r) => `${r.grantee} (${r.n})`).join(', ')}. Run the migrations.`);
  report.push('the Data API roles hold no grants on the tables');
  return report;
}
