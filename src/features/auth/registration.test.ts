import { describe, expect, it } from "vitest";
import { normaliseHttpError } from "@/lib/api/errors";
import { adminDisplayName } from "./admin-name";
import { REGISTRATION_CODE_PATTERN, describeRegistrationFailure, registrationSchema, toRegisterBody } from "./registration";

const SCHOOL = "3f2b6c1e-8a4d-4c2b-9e7f-1a2b3c4d5e6f";
const CODE = `stk_${"a".repeat(43)}`;
const valid = { schoolId: SCHOOL, registrationCode: CODE, email: "Head@School.test", password: "Chosen-Pass-1", confirmPassword: "Chosen-Pass-1" };
const failure = (status: number, body: Record<string, unknown>) => normaliseHttpError({ status, body: { success: false, ...body }, method: "POST", retryAfter: null });
const noFields = () => [];

describe("registration schema (mirrors the backend's registerAdminSchema)", () => {
  it("accepts a valid registration and the backend's code format only", () => {
    expect(registrationSchema.safeParse(valid).success).toBe(true);
    expect(REGISTRATION_CODE_PATTERN.test(CODE)).toBe(true);
    for (const bad of ["", "stk_short", `STK_${"a".repeat(43)}`, `stk_${"a".repeat(44)}`, `stk_${"a".repeat(42)}!`]) {
      expect(registrationSchema.safeParse({ ...valid, registrationCode: bad }).success, bad).toBe(false);
    }
    expect(registrationSchema.safeParse({ ...valid, registrationCode: `  ${CODE}\n` }).success).toBe(true);
  });

  it("applies the school password rules and needs a matching confirmation", () => {
    for (const password of ["Short1A", "alllowercase1", "ALLUPPERCASE1", "NoDigitsHere"]) {
      expect(registrationSchema.safeParse({ ...valid, password, confirmPassword: password }).success, password).toBe(false);
    }
    const mismatch = registrationSchema.safeParse({ ...valid, confirmPassword: "Chosen-Pass-2" });
    expect(mismatch.success).toBe(false);
    expect(mismatch.error?.issues[0]?.path).toEqual(["confirmPassword"]);
  });

  it("builds the request body: trimmed, email lower-cased, no confirmation and no name", () => {
    const body = toRegisterBody(registrationSchema.parse({ ...valid, schoolId: ` ${SCHOOL} `, registrationCode: ` ${CODE} ` }));
    expect(body).toEqual({ schoolId: SCHOOL, registrationCode: CODE, email: "head@school.test", password: "Chosen-Pass-1" });
  });
});

describe("describeRegistrationFailure", () => {
  it("one message for every invalid-code case (the backend does not say which)", () => {
    expect(describeRegistrationFailure(failure(401, { message: "Invalid or expired registration code" }), noFields)).toMatchObject({ kind: "invalid-code" });
  });

  it("a refused school, an existing administrator and the rate limit each get their own explanation", () => {
    expect(describeRegistrationFailure(failure(403, { message: "x", code: "SUBSCRIPTION_NOT_STARTED" }), noFields)).toMatchObject({ kind: "refused", message: expect.stringContaining("hasn’t started yet") });
    expect(describeRegistrationFailure(failure(409, { message: "x", code: "SCHOOL_HAS_ADMIN" }), noFields)).toMatchObject({ kind: "has-admin" });
    expect(describeRegistrationFailure(failure(429, { message: "x" }), noFields)).toMatchObject({ kind: "rate-limited" });
  });

  it("validation errors go to the fields; what fits no field is shown", () => {
    expect(describeRegistrationFailure(failure(400, { message: "Validation failed", errors: { x: ["Odd"] } }), () => ["Odd"])).toEqual({ kind: "fields", message: "Odd" });
    expect(describeRegistrationFailure(failure(400, { message: "Validation failed", errors: { email: ["Bad"] } }), () => [])).toEqual({ kind: "fields", message: null });
  });

  it("a lost reply or a server error is uncertain, never 'failed'", () => {
    expect(describeRegistrationFailure(failure(500, { message: "boom" }), noFields).kind).toBe("uncertain");
    expect(describeRegistrationFailure(new Error("x"), noFields).kind).toBe("other");
  });
});

describe("adminDisplayName", () => {
  it("shows the email for an administrator who registered without a name", () => {
    expect(adminDisplayName({ name: null, email: "head@school.test" })).toBe("head@school.test");
    expect(adminDisplayName({ name: " ", email: "head@school.test" })).toBe("head@school.test");
    expect(adminDisplayName({ name: "Asha Rao", email: "asha@school.test" })).toBe("Asha Rao");
  });
});
