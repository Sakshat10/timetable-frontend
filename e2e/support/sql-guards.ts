/**
 * Pure safety checks for the e2e tests' direct SQL (e2e/support/db.ts). No database and no child process here, so every
 * check is unit-tested without a database (sql-guards.test.ts).
 *
 * The forced-password-change helper may change ONE row: an administrator that the running test created itself, recognised by
 * its exact id AND a test-only email (qa-forced-…@example.invalid). Seeded administrators (admin@e2e.local, generator@e2e.local)
 * can never match. The identity of the database is proven in the same statement as the update, so a wrong target changes nothing.
 */

export const E2E_DB = "timetable_dashboard_e2e_test";
/** The comment that `e2e.sh create` writes on the disposable database (timetable-backend/e2e/dashboard/e2e.sh, DB_MARKER). */
export const E2E_DB_MARKER = "timetable-dashboard-e2e: disposable local database, safe to reset";
export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1"] as const;
const LOOPBACK_SERVER_ADDRESSES = ["127.0.0.1", "::1", "socket"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Test-only addresses: `.invalid` is reserved (RFC 2606), so no real account can have one. */
const TEST_ADMIN_EMAIL = /^qa-forced-[a-z0-9-]{1,64}@example\.invalid$/;
export const TEST_ADMIN_EMAIL_LIKE = "qa-forced-%@example.invalid";

export function assertLoopbackHost(host: string): void {
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) throw new Error(`Refusing to run SQL: host '${host}' is not loopback`);
}

export function assertAdminId(id: string): void {
  if (!UUID.test(id)) throw new Error("Refusing to run SQL: the admin id is not a lowercase UUID");
}

export function assertTestAdminEmail(email: string): void {
  if (!TEST_ADMIN_EMAIL.test(email)) throw new Error("Refusing to run SQL: only a test-created admin (qa-forced-…@example.invalid) may be changed");
}

/** SELECT that returns `database|server address|marker` on one line (psql -At). */
export const IDENTITY_SQL =
  "select current_database() || '|' || coalesce(host(inet_server_addr()), 'socket') || '|' || " +
  "coalesce(shobj_description((select oid from pg_database where datname = current_database()), 'pg_database'), '')";

/** Proves the connection is THE disposable database on this machine, from the server's own answers. */
export function assertIdentity(output: string): void {
  const [db = "", addr = "", ...rest] = output.trim().split("|");
  const marker = rest.join("|");
  if (db !== E2E_DB) throw new Error(`Refusing to run SQL: connected to '${db}', expected ${E2E_DB}`);
  if (!LOOPBACK_SERVER_ADDRESSES.includes(addr)) throw new Error("Refusing to run SQL: the database server is not on this machine");
  if (marker !== E2E_DB_MARKER) throw new Error(`Refusing to run SQL: ${E2E_DB} has no disposable-database marker`);
}

/**
 * One statement: the identity guard and the update succeed or change nothing together. Matches the exact id AND the exact
 * test email AND the test-only pattern, and returns the id of every changed row.
 */
export function forcePasswordChangeSql(adminId: string, email: string): string {
  assertAdminId(adminId);
  assertTestAdminEmail(email); // after this, the email contains only [a-z0-9-@.]: safe inside a SQL literal
  return [
    "with guard as (",
    `  select current_database() = '${E2E_DB}'`,
    `     and coalesce(host(inet_server_addr()), 'socket') in (${LOOPBACK_SERVER_ADDRESSES.map((a) => `'${a}'`).join(", ")})`,
    `     and shobj_description((select oid from pg_database where datname = current_database()), 'pg_database') = '${E2E_DB_MARKER}' as ok`,
    "), changed as (",
    `  update admins set "mustChangePassword" = true`,
    `  where id = '${adminId}' and email = '${email}' and email like '${TEST_ADMIN_EMAIL_LIKE}' and (select ok from guard)`,
    "  returning id",
    ")",
    "select id from changed",
  ].join("\n");
}

/** The RETURNING output (psql -At -q: one id per line) must be exactly the one expected admin. */
export function assertExactlyOneRow(output: string, adminId: string): void {
  const rows = output.split("\n").map((line) => line.trim()).filter(Boolean);
  if (rows.length !== 1 || rows[0] !== adminId) {
    throw new Error(`Expected the update to change exactly the one test-created admin; it returned ${rows.length} row(s)`);
  }
}
