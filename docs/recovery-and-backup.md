# Recovery and backup

Procedures for Ellen Great Consulting (specification 1.10, 1.14, 1.21). Nothing here depends on the developer's own accounts.

**Status:** the SuperAdmin recovery steps in section 1 are built and covered by tests. The backup and restore steps in section 2 are the procedure to adopt at deployment; they have not yet been run against a production host, and the restore test in 2.3 must be carried out and signed off before handover.

## 1. Recovering SuperAdmin access

### 1.1 Lost authenticator, recovery codes to hand

1. Sign in with email and password.
2. On the code screen choose **Lost your authenticator? Use a recovery code** and enter one code. Each code works once.
3. You land on **Team**, under **Account recovery**. Choose **Replace my authenticator**. You are signed out.
4. Sign in again and scan the new QR code.
5. Create a fresh set of recovery codes and store them offline.

Create recovery codes on the day the system is handed over: **Team → Account recovery → Create recovery codes**. Keep the printed sheet somewhere only the owner can reach. Creating a new set cancels the old one.

### 1.2 Forgotten password

Use **Forgot your password?** on the sign-in page. The reset link goes to the SuperAdmin's email address and lasts one hour. Two-step sign-in is still required afterwards.

### 1.3 Authenticator and recovery codes both lost

This needs direct access to the database as its owner, which Ellen Great Consulting holds. The application cannot do it, by design: no account inside the application can alter the SuperAdmin.

1. Connect to the production database as the owner role (not the application's login role).
2. Clear the second factor for the SuperAdmin:

   ```sql
   -- There can be more than one SuperAdmin (migration 020): name the account by its email.
   UPDATE staff_accounts SET totp_secret = NULL, totp_enabled = false, failed_logins = 0, locked_until = NULL
   WHERE role = 'super_admin' AND lower(email) = lower('owner@example.com');
   UPDATE refresh_tokens SET revoked_at = now()
   WHERE account_id = (SELECT id FROM staff_accounts WHERE role = 'super_admin' AND lower(email) = lower('owner@example.com'))
     AND revoked_at IS NULL;
   ```

3. Sign in with email and password. The application asks you to set up a new authenticator.
4. Create new recovery codes.
5. Record who did this and when. Because it happens outside the application, it does not appear in the audit log.

### 1.4 Adding or removing a SuperAdmin

More than one SuperAdmin may be active (migration 020): Ellen Great holds its own beside the developer's. Neither can create, promote, deactivate or delete a SuperAdmin from inside the application; each change is an owner-level database operation, recorded by whoever makes it.

To remove one, for example the developer's at handover:

```sql
UPDATE staff_accounts SET status = 'deactivated' WHERE role = 'super_admin' AND lower(email) = lower('old.owner@example.com');
UPDATE refresh_tokens SET revoked_at = now()
WHERE account_id = (SELECT id FROM staff_accounts WHERE lower(email) = lower('old.owner@example.com')) AND revoked_at IS NULL;
```

Keep at least one active SuperAdmin. To add one, either run the SQL that creates the account with an unusable password (the new owner then uses "Forgot password" on the staff sign-in page, which needs email working), or use the seed command, from `apps/api`:

```bash
SUPERADMIN_EMAIL=new.owner@example.com SUPERADMIN_PASSWORD='a-long-password-1' npm run seed:superadmin
```

The old account's history stays attached to it.

### 1.5 A staff member has lost their authenticator

The SuperAdmin opens **Team** and chooses **Reset two-step** on that person's row. They are signed out and set up a new authenticator the next time they sign in.

## 2. Backup and restore

### 2.1 What must be backed up

| What | Where | Why |
|---|---|---|
| The PostgreSQL database | The managed database service | Every record, the audit log, and every approved version. |
| The file store | `STORAGE_DIR`, or the object storage bucket | Client documents and prepared exports. The database holds only their names and locations. |
| Deployment secrets | The host's secret store | `JWT_SECRET`, `URL_SIGNING_SECRET`, `DATABASE_URL`. Losing the first two signs everyone out and breaks open download links; no data is lost. |

Database and files must be backed up together: a restored database that points at missing files shows documents that cannot be opened.

### 2.2 Schedule to adopt

| Item | Frequency | Keep for |
|---|---|---|
| Database: provider's point-in-time recovery | Continuous | 7 days |
| Database: full dump to separate storage | Nightly | 30 daily, 12 monthly |
| File store: sync to separate storage | Nightly | 30 days of versions |
| Restore test (2.3) | Every quarter, and before handover | Record of each test |

Store dumps in a different account or region from the live system, encrypted, readable only by the owner. Ellen Great Consulting approves the final frequency and retention.

A nightly dump, run as a scheduled job on the host:

```bash
pg_dump --format=custom --no-owner "$DATABASE_OWNER_URL" > "egf-$(date +%F).dump"
```

Use the owner connection for dumps. The application's login role is subject to row-level security and would produce an incomplete dump.

### 2.3 Restore test

1. Create an empty PostgreSQL 16 database.
2. Create the application role before restoring, because the dump refers to it:

   ```sql
   CREATE ROLE egf_app NOLOGIN;
   ```

3. Restore:

   ```bash
   pg_restore --no-owner --dbname "$RESTORE_URL" egf-2026-12-01.dump
   ```

4. Copy the file store backup to a new `STORAGE_DIR`.
5. Start the API against the restored database and file store, with `npm run migrate` first (it should report nothing to apply).
6. Check: the SuperAdmin can sign in; one business opens; a released report displays; one uploaded document downloads; the newest audit entry is from shortly before the backup.
7. Record the date, who ran it, how long it took, and the result.

### 2.4 Restoring one deleted or damaged record

Records are soft-deleted or versioned, so most mistakes are undone inside the application:

- A document deleted by mistake: the row still exists with `deleted_at` set; clear it as the database owner.
- A sales line removed by mistake: clear `voided_at` on the row.
- A changed figure: the audit log holds the earlier values; re-enter them.
- A business archived by mistake: **Restore** on its Overview page.

A permanently deleted business can only come back from a backup: restore the backup to a separate database (2.3), then export that business from the restored copy.

### 2.5 If the service is down

1. Check the host's status page and the API's `/health` address.
2. If the database is unreachable, use the provider's point-in-time recovery to the last good time.
3. If the application host is lost, deploy the repository to a new host with the same secrets and point it at the database and file store. No data lives on the application host.
