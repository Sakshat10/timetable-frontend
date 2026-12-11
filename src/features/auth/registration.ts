import { z } from "zod";
import { isApiError } from "@/lib/api/errors";
import type { RegisterAdminBody } from "@/lib/api/types";
import { PASSWORD_RULES, schoolAccessRefusal } from "./access";

/**
 * School administrator registration with a one-time registration code (backend POST /api/admin/register).
 *
 * The platform owner creates the school and shares two things with it: the School ID and a one-time registration code. The school's first
 * administrator enters both, with their email and a password they choose, and then signs in normally. No school is created here and no name is
 * asked for. The backend decides everything (the code's validity, the school's status); this module only checks the shape early and words the
 * answers.
 */

/** The backend's code format (src/modules/school/setup-token.ts): `stk_` and 43 URL-safe characters. Surrounding spaces from a paste are ignored. */
export const REGISTRATION_CODE_PATTERN = /^stk_[A-Za-z0-9_-]{43}$/;

export const REGISTRATION_FIELDS = ["schoolId", "registrationCode", "email", "password", "confirmPassword"] as const;

// Mirrors the backend's registerAdminSchema (src/modules/admin/admin.schema.ts); confirmPassword is checked here only.
export const registrationSchema = z
  .object({
    schoolId: z.string().trim().min(1, "Enter your School ID").uuid("A School ID looks like 3f2b…-…: copy it exactly as you received it"),
    registrationCode: z
      .string()
      .trim()
      .min(1, "Enter your registration code")
      .regex(REGISTRATION_CODE_PATTERN, "Enter the registration code exactly as you received it (it starts with stk_)"),
    email: z.string().trim().min(1, "Enter your email address").max(254, "Use at most 254 characters").email("Enter a valid email address"),
    password: z
      .string()
      .min(8, "Use at least 8 characters")
      .max(100, "Use at most 100 characters")
      .regex(/[A-Z]/, "Add an upper-case letter")
      .regex(/[a-z]/, "Add a lower-case letter")
      .regex(/[0-9]/, "Add a number"),
    confirmPassword: z.string().min(1, "Type the password again"),
  })
  .refine((v) => v.password === v.confirmPassword, { message: "The passwords don’t match", path: ["confirmPassword"] });

export type RegistrationValues = z.infer<typeof registrationSchema>;
export { PASSWORD_RULES };

/** The request body: exactly the backend's field names, trimmed, the email lower-cased. Never the confirmation (the backend takes the password once). */
export function toRegisterBody(values: RegistrationValues): RegisterAdminBody {
  return {
    schoolId: values.schoolId.trim(),
    registrationCode: values.registrationCode.trim(),
    email: values.email.trim().toLowerCase(),
    password: values.password,
  };
}

export type RegistrationFailure =
  /** A field error the form attaches to its input (400). `message` is null when every problem landed on a field. */
  | { kind: "fields"; message: string | null }
  /** Unknown school, wrong code, another school's code, expired, revoked or already used: the backend gives ONE answer for all of them. */
  | { kind: "invalid-code"; message: string }
  /** The code is valid but the school does not admit administrators now (suspended, subscription). The code is still usable later. */
  | { kind: "refused"; message: string }
  | { kind: "has-admin"; message: string }
  | { kind: "rate-limited"; message: string }
  /** The request may or may not have created the account (lost reply, timeout, 5xx). Never retried automatically. */
  | { kind: "uncertain"; message: string }
  | { kind: "other"; message: string };

/** Words a failed registration. `applyFieldErrors` attaches 400 field errors to the inputs and returns the ones that fit no field. */
export function describeRegistrationFailure(error: unknown, applyFieldErrors: (error: unknown) => string[]): RegistrationFailure {
  if (!isApiError(error)) return { kind: "other", message: "Couldn’t register. Please try again." };
  if (error.uncertain) {
    return {
      kind: "uncertain",
      message:
        "We couldn’t confirm whether your account was created. Try signing in with the email and password you chose. If that doesn’t work, register again: the code is only used up when an account is created.",
    };
  }
  if (error.status === 400) {
    const leftovers = applyFieldErrors(error);
    return { kind: "fields", message: leftovers[0] ?? null };
  }
  if (error.status === 401) {
    return {
      kind: "invalid-code",
      message:
        "The School ID or registration code isn’t valid, or the code has expired, was revoked or was already used. Check both, or ask the platform team for a new code.",
    };
  }
  const refusal = schoolAccessRefusal(error);
  if (refusal) return { kind: "refused", message: `${refusal.title}. ${refusal.message}` };
  if (error.status === 409) return { kind: "has-admin", message: "This school already has an administrator. Ask them to add you, or sign in if this is your account." };
  if (error.status === 429) return { kind: "rate-limited", message: "Too many registration attempts from this network. Please wait up to an hour and try again." };
  return { kind: "other", message: error.message };
}

/** The login page's notice after a registration (`/login?registered=1`). Nothing else is carried: no email, no code, no School ID in the URL. */
export const REGISTERED_PARAM = "registered";
