import { describe, expect, it } from "vitest";
import {
  assertAdminId,
  assertExactlyOneRow,
  assertIdentity,
  assertLoopbackHost,
  assertTestAdminEmail,
  E2E_DB,
  E2E_DB_MARKER,
  forcePasswordChangeSql,
} from "./sql-guards";

const ID = "3f2b6c1e-8a4d-4c2b-9e7f-1a2b3c4d5e6f";
const EMAIL = "qa-forced-1733842000000@example.invalid";

describe("database identity (checked before every statement)", () => {
  it("accepts only the disposable database, on this machine, with its marker", () => {
    for (const addr of ["127.0.0.1", "::1", "socket"]) expect(() => assertIdentity(`${E2E_DB}|${addr}|${E2E_DB_MARKER}\n`)).not.toThrow();
  });
  it.each([
    ["another database", `timetable_dashboard|::1|${E2E_DB_MARKER}`, /connected to 'timetable_dashboard'/],
    ["a remote server", `${E2E_DB}|10.0.0.5|${E2E_DB_MARKER}`, /not on this machine/],
    ["a Neon-like host", `${E2E_DB}|54.12.1.9|${E2E_DB_MARKER}`, /not on this machine/],
    ["no marker", `${E2E_DB}|::1|`, /no disposable-database marker/],
    ["a different marker", `${E2E_DB}|::1|production`, /no disposable-database marker/],
    ["empty output", "", /connected to ''/],
  ])("refuses %s", (_name, output, message) => {
    expect(() => assertIdentity(output)).toThrow(message);
  });
  it("allows only loopback hosts for the connection", () => {
    expect(() => assertLoopbackHost("localhost")).not.toThrow();
    expect(() => assertLoopbackHost("127.0.0.1")).not.toThrow();
    for (const host of ["ep-cool-db.neon.tech", "10.0.0.5", "localhost.evil.example", ""]) expect(() => assertLoopbackHost(host)).toThrow(/not loopback/);
  });
});

describe("target admin (only the one this test created)", () => {
  it("accepts a UUID and a qa-forced-…@example.invalid address", () => {
    expect(() => assertAdminId(ID)).not.toThrow();
    expect(() => assertTestAdminEmail(EMAIL)).not.toThrow();
  });
  it.each(["admin@e2e.local", "generator@e2e.local", "qa-contract-1@example.invalid", "qa-forced-1@example.com", "QA-FORCED-1@example.invalid", "qa-forced-@example.invalid", "qa-forced-1'@example.invalid", "x qa-forced-1@example.invalid"])(
    "never accepts %s",
    (email) => expect(() => assertTestAdminEmail(email)).toThrow(/test-created admin/),
  );
  it.each(["", "1", `${ID}'; drop table admins; --`, ID.toUpperCase()])("never accepts the id %j", (id) => {
    expect(() => assertAdminId(id)).toThrow(/UUID/);
  });
});

describe("the update statement", () => {
  const sql = forcePasswordChangeSql(ID, EMAIL);
  it("matches the exact id AND the exact email AND the test-only pattern, and returns the changed ids", () => {
    expect(sql).toContain(`where id = '${ID}' and email = '${EMAIL}' and email like 'qa-forced-%@example.invalid'`);
    expect(sql).toMatch(/returning id\s*\)\s*select id from changed$/);
    expect(sql).toContain(`update admins set "mustChangePassword" = true`);
  });
  it("proves the database identity inside the same statement", () => {
    expect(sql).toContain(`current_database() = '${E2E_DB}'`);
    expect(sql).toContain(`in ('127.0.0.1', '::1', 'socket')`);
    expect(sql).toContain(`'pg_database') = '${E2E_DB_MARKER}' as ok`);
    expect(sql).toContain("and (select ok from guard)");
  });
  it("changes nothing else: one table, one column, no other statement", () => {
    expect(sql.match(/update /g)).toHaveLength(1);
    expect(sql).not.toMatch(/;|delete|insert|drop|truncate|alter/i);
  });
  it("is never built for a seeded admin or a malformed id", () => {
    expect(() => forcePasswordChangeSql(ID, "admin@e2e.local")).toThrow();
    expect(() => forcePasswordChangeSql("not-a-uuid", EMAIL)).toThrow();
  });
});

describe("affected rows (RETURNING)", () => {
  it("accepts exactly the one expected id", () => expect(() => assertExactlyOneRow(`${ID}\n`, ID)).not.toThrow());
  it.each([
    ["no row", ""],
    ["two rows", `${ID}\n${ID}`],
    ["another admin", "00000000-0000-4000-8000-000000000001"],
    ["a command tag only", "UPDATE 1"],
  ])("fails for %s", (_name, output) => {
    expect(() => assertExactlyOneRow(output, ID)).toThrow(/exactly the one test-created admin/);
  });
});
