export type QueryResult<T> = { rows: T[]; rowCount: number };

/** A connection inside one transaction with request context already applied. */
export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database {
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Owner-level multi-statement execution. Migrations and test setup only. */
  execAsOwner(sql: string): Promise<void>;
  close(): Promise<void>;
}
