import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { assertExactlyOneRow, assertIdentity, assertLoopbackHost, E2E_DB, forcePasswordChangeSql, IDENTITY_SQL } from "./sql-guards";

/**
 * Direct SQL for the few tests that need it (AUTH-PROXY-TEST-PLAN T4.1/T4.2, the forced password change), ONLY on the disposable
 * database. Before every statement the server itself must prove it is that database, on this machine, with the disposable marker
 * (sql-guards.ts). Values are validated (no user input reaches SQL).
 */
const DB = E2E_DB;
const HOST = "localhost";

function psql(sql: string): string {
  assertLoopbackHost(HOST);
  const base = ["-X", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-h", HOST, "-U", userInfo().username, "-d", DB];
  assertIdentity(execFileSync("psql", [...base, "-c", IDENTITY_SQL]).toString());
  return execFileSync("psql", [...base, "-c", sql]).toString().trim();
}

function tokenHash(token: string): string {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("unexpected session token format");
  return createHash("sha256").update(token).digest("hex");
}

export function sessionRow(token: string): { expiresAt: string; lastUsedAt: string } | null {
  const out = psql(`select "expiresAt", "lastUsedAt" from admin_sessions where "sessionToken" = '${tokenHash(token)}'`);
  if (!out) return null;
  const [expiresAt = "", lastUsedAt = ""] = out.split("|");
  return { expiresAt, lastUsedAt };
}

export function expireSession(token: string): void {
  psql(`update admin_sessions set "expiresAt" = now() - interval '1 minute' where "sessionToken" = '${tokenHash(token)}'`);
}

/**
 * Gives an admin that THIS test created a temporary password state (what the platform owner's reset does), so the forced change can
 * be tested without an owner account. Changes exactly one row or fails: the exact id AND the test-only email (qa-forced-…@example.invalid),
 * with the database identity re-proven inside the same statement. Seeded administrators can never match.
 */
export function requirePasswordChange(adminId: string, email: string): void {
  assertExactlyOneRow(psql(forcePasswordChangeSql(adminId, email)), adminId);
}
