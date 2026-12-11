import { afterEach, describe, expect, it, vi } from "vitest";
import { normaliseHttpError } from "@/lib/api/errors";
import { apiEnvelope, onAccessRefused } from "@/lib/api/client";
import {
  afterPasswordChangePath,
  changePasswordHref,
  changePasswordSchema,
  isPasswordChangeRequired,
  schoolAccessRefusal,
  SCHOOL_ACCESS_CODES,
} from "./access";

const refusal = (code: string, status = 403) => normaliseHttpError({ status, body: { success: false, message: "Backend text", code }, method: "GET", retryAfter: null });

describe("access refusals (backend auth.middleware + school-access rule)", () => {
  it("reads the top-level `code` of an access refusal", () => {
    const e = refusal("PASSWORD_CHANGE_REQUIRED");
    expect(e.code).toBe("PASSWORD_CHANGE_REQUIRED");
    expect(isPasswordChangeRequired(e)).toBe(true);
    expect(schoolAccessRefusal(e)).toBeNull();
  });

  it.each(SCHOOL_ACCESS_CODES)("explains %s with a clear title and message", (code) => {
    const r = schoolAccessRefusal(refusal(code));
    expect(r?.code).toBe(code);
    expect(r?.title.length).toBeGreaterThan(10);
    expect(r?.message).toMatch(/administrator/);
  });

  it("ignores unknown codes, other statuses and non-API errors", () => {
    expect(schoolAccessRefusal(refusal("SOMETHING_ELSE"))).toBeNull();
    expect(schoolAccessRefusal(refusal("SCHOOL_SUSPENDED", 409))).toBeNull();
    expect(isPasswordChangeRequired(refusal("PASSWORD_CHANGE_REQUIRED", 400))).toBe(false);
    expect(schoolAccessRefusal(new Error("x"))).toBeNull();
  });
});

describe("change-password destinations", () => {
  it("keeps a safe destination and never loops back to the change screen", () => {
    expect(changePasswordHref(null)).toBe("/change-password");
    expect(changePasswordHref("/years/y1/teachers?tab=a")).toBe(`/change-password?next=${encodeURIComponent("/years/y1/teachers?tab=a")}`);
    expect(changePasswordHref("/change-password?next=/x")).toBe("/change-password");
    expect(afterPasswordChangePath("/Change-Password")).toBe("/");
    expect(afterPasswordChangePath("//evil.example/x")).toBe("/");
    expect(afterPasswordChangePath("/login")).toBe("/");
    expect(afterPasswordChangePath("/years/y1/dashboard")).toBe("/years/y1/dashboard");
  });
});

describe("changePasswordSchema (mirrors backend passwordSchema + changePasswordSchema)", () => {
  const parse = (v: Partial<Record<"currentPassword" | "newPassword" | "confirmPassword", string>>) =>
    changePasswordSchema.safeParse({ currentPassword: "Temp-Pass-1", newPassword: "NewPass123", confirmPassword: "NewPass123", ...v });
  const messages = (r: ReturnType<typeof parse>) => (r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));

  it("accepts a valid change", () => expect(parse({}).success).toBe(true));
  it("requires the current password", () => expect(messages(parse({ currentPassword: "" }))).toContain("currentPassword: Enter your current (temporary) password"));
  it.each([
    ["Short1A", "at least 8"],
    ["alllowercase1", "upper-case"],
    ["ALLUPPERCASE1", "lower-case"],
    ["NoNumbersHere", "number"],
    [`Aa1${"x".repeat(98)}`, "at most 100"],
  ])("rejects the weak password %s", (pw, hint) => {
    expect(messages(parse({ newPassword: pw, confirmPassword: pw })).join(" ")).toContain(hint);
  });
  it("requires the confirmation to match", () => expect(messages(parse({ confirmPassword: "NewPass124" }))).toContain("confirmPassword: The passwords don’t match"));
  it("requires a password different from the temporary one", () =>
    expect(messages(parse({ currentPassword: "NewPass123" }))).toContain("newPassword: Choose a password different from the temporary one"));
});

describe("client refusal signal", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("notifies listeners of a coded 403 and still throws the error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "m", code: "SCHOOL_SUSPENDED" }), { status: 403 })));
    const seen: string[] = [];
    const off = onAccessRefused((code) => seen.push(code));
    await expect(apiEnvelope("GET", "/api/teachers")).rejects.toMatchObject({ status: 403, code: "SCHOOL_SUSPENDED" });
    off();
    await expect(apiEnvelope("GET", "/api/teachers")).rejects.toMatchObject({ status: 403 });
    expect(seen).toEqual(["SCHOOL_SUSPENDED"]);
  });
});
