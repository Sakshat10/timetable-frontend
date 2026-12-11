import { beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { E2E_DB, E2E_DB_MARKER } from "./sql-guards";
import { requirePasswordChange } from "./db";

// psql is never run: execFileSync is replaced, and each test scripts what the "server" answers.
vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
const exec = vi.mocked(execFileSync);

const ID = "3f2b6c1e-8a4d-4c2b-9e7f-1a2b3c4d5e6f";
const EMAIL = "qa-forced-1733842000000@example.invalid";
const IDENTITY_OK = `${E2E_DB}|::1|${E2E_DB_MARKER}\n`;
const sqlOf = (call: unknown[]) => (call[1] as string[]).at(-1)!;

beforeEach(() => exec.mockReset());

describe("requirePasswordChange (db.ts wiring, no database)", () => {
  it("checks identity first, then runs the single guarded update on localhost, and accepts exactly one returned row", () => {
    exec.mockReturnValueOnce(Buffer.from(IDENTITY_OK)).mockReturnValueOnce(Buffer.from(`${ID}\n`));
    expect(() => requirePasswordChange(ID, EMAIL)).not.toThrow();
    expect(exec).toHaveBeenCalledTimes(2);
    const [identityCall, updateCall] = exec.mock.calls;
    expect(sqlOf(identityCall!)).toMatch(/^select current_database\(\)/);
    expect(sqlOf(updateCall!)).toContain(`where id = '${ID}' and email = '${EMAIL}'`);
    for (const call of exec.mock.calls) {
      const args = call[1] as string[];
      expect(args[args.indexOf("-h") + 1]).toBe("localhost");
      expect(args[args.indexOf("-d") + 1]).toBe(E2E_DB);
      expect(args).toContain("ON_ERROR_STOP=1");
    }
  });

  it("never sends the update when the identity check fails", () => {
    exec.mockReturnValueOnce(Buffer.from(`${E2E_DB}|10.1.2.3|${E2E_DB_MARKER}`));
    expect(() => requirePasswordChange(ID, EMAIL)).toThrow(/not on this machine/);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("never connects for a seeded admin or a malformed id", () => {
    expect(() => requirePasswordChange(ID, "admin@e2e.local")).toThrow(/test-created admin/);
    expect(() => requirePasswordChange("x", EMAIL)).toThrow(/UUID/);
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    ["zero rows (wrong id/email, or the in-statement guard said no)", ""],
    ["a different row", "00000000-0000-4000-8000-000000000001\n"],
  ])("fails on %s", (_name, returned) => {
    exec.mockReturnValueOnce(Buffer.from(IDENTITY_OK)).mockReturnValueOnce(Buffer.from(returned));
    expect(() => requirePasswordChange(ID, EMAIL)).toThrow(/exactly the one test-created admin/);
  });
});
