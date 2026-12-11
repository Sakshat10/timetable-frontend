import { z } from "zod";
import { isApiError } from "@/lib/api/errors";
import { safeNextPath } from "@/lib/safe-redirect";

/**
 * Session restrictions the backend enforces on every school request (backend auth.middleware.ts, school-access rule):
 *  - a temporary password: 403 PASSWORD_CHANGE_REQUIRED everywhere except GET /api/admin/me and POST /api/admin/change-password;
 *  - a refused school (suspended account, subscription not permitting access): 403 with a reason code, at login and on every request.
 * The frontend only routes the user to the right screen; the backend is the authority.
 */
export const PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED";
export const CHANGE_PASSWORD_PATH = "/change-password";

export type SchoolAccessCode =
  | "SCHOOL_NOT_FOUND"
  | "SCHOOL_SUSPENDED"
  | "SUBSCRIPTION_NOT_STARTED"
  | "SUBSCRIPTION_EXPIRED"
  | "SUBSCRIPTION_CANCELLED"
  | "SUBSCRIPTION_SUSPENDED";

export interface AccessRefusal {
  code: SchoolAccessCode;
  title: string;
  message: string;
}

const CONTACT = "Your school’s data is kept. Contact the platform administrator to restore access.";

const REFUSALS: Record<SchoolAccessCode, Omit<AccessRefusal, "code">> = {
  SCHOOL_SUSPENDED: { title: "This school account is suspended", message: `Sign-in is paused for this school. ${CONTACT}` },
  SUBSCRIPTION_EXPIRED: { title: "Your school’s subscription has expired", message: `Renew the subscription to continue. ${CONTACT}` },
  SUBSCRIPTION_SUSPENDED: { title: "Your school’s subscription is suspended", message: CONTACT },
  SUBSCRIPTION_CANCELLED: { title: "Your school’s subscription was cancelled", message: CONTACT },
  SUBSCRIPTION_NOT_STARTED: { title: "Your school’s subscription hasn’t started yet", message: "Access opens on the subscription’s start date. Contact the platform administrator if this is unexpected." },
  SCHOOL_NOT_FOUND: { title: "This school isn’t available", message: "Contact the platform administrator." },
};

export const SCHOOL_ACCESS_CODES = Object.keys(REFUSALS) as SchoolAccessCode[];

export function isSchoolAccessCode(code: string | null | undefined): code is SchoolAccessCode {
  return typeof code === "string" && code in REFUSALS;
}

/** The user-facing explanation when the backend refused the school (403 with a school-access code); otherwise null. */
export function schoolAccessRefusal(error: unknown): AccessRefusal | null {
  if (!isApiError(error) || error.status !== 403 || !isSchoolAccessCode(error.code)) return null;
  return { code: error.code, ...REFUSALS[error.code] };
}

/** True when the backend refused a request because the session still holds a temporary password. */
export function isPasswordChangeRequired(error: unknown): boolean {
  return isApiError(error) && error.status === 403 && error.code === PASSWORD_CHANGE_REQUIRED;
}

/** The change-password screen, carrying a safe destination for afterwards (never itself or an auth page). */
export function changePasswordHref(next?: string | null): string {
  const target = afterPasswordChangePath(next);
  return target === "/" ? CHANGE_PASSWORD_PATH : `${CHANGE_PASSWORD_PATH}?next=${encodeURIComponent(target)}`;
}

/** Where to go once the password is changed: a safe same-origin path, never back to the change screen. "/" picks the dashboard. */
export function afterPasswordChangePath(next: string | null | undefined): string {
  const target = safeNextPath(next);
  const path = target.split(/[?#]/)[0]!.toLowerCase();
  return path === CHANGE_PASSWORD_PATH || path.startsWith(`${CHANGE_PASSWORD_PATH}/`) ? "/" : target;
}

// Mirrors the backend passwordSchema and changePasswordSchema (src/modules/admin/admin.schema.ts). The backend re-checks everything,
// including that the current password is right and that the new one differs from it (compared with the stored hash).
export const PASSWORD_RULES = "8–100 characters, with an upper-case letter, a lower-case letter and a number.";

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Enter your current (temporary) password").max(100, "Current password is too long"),
    newPassword: z
      .string()
      .min(8, "Use at least 8 characters")
      .max(100, "Use at most 100 characters")
      .regex(/[A-Z]/, "Add an upper-case letter")
      .regex(/[a-z]/, "Add a lower-case letter")
      .regex(/[0-9]/, "Add a number"),
    confirmPassword: z.string().min(1, "Type the new password again"),
  })
  .refine((v) => v.newPassword === v.confirmPassword, { message: "The passwords don’t match", path: ["confirmPassword"] })
  .refine((v) => v.currentPassword === "" || v.newPassword !== v.currentPassword, {
    message: "Choose a password different from the temporary one",
    path: ["newPassword"],
  });

export type ChangePasswordValues = z.infer<typeof changePasswordSchema>;
