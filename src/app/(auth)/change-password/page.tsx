import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isApiError } from "@/lib/api/errors";
import { serverGet } from "@/lib/api/server";
import type { Admin } from "@/lib/api/types";
import { ErrorState } from "@/components/shared/states";
import { afterPasswordChangePath, changePasswordHref, schoolAccessRefusal } from "@/features/auth/access";
import { ChangePasswordForm } from "@/features/auth/change-password-form";

export const metadata: Metadata = { title: "Choose a new password" };

/**
 * The forced first-login password change. Reached only by a session whose admin still holds a temporary password
 * (`mustChangePassword` from GET /api/admin/me); any other session goes on to its destination. The backend refuses every
 * other school API with 403 PASSWORD_CHANGE_REQUIRED until POST /api/admin/change-password succeeds.
 */
export default async function ChangePasswordPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const raw = (await searchParams).next;
  const next = afterPasswordChangePath(typeof raw === "string" ? raw : null);

  let admin: Admin | null = null;
  let failure: unknown = null;
  try {
    admin = await serverGet<Admin>("/api/admin/me");
  } catch (error) {
    failure = error;
  }

  // redirect() throws, so it stays outside the try block.
  if (isApiError(failure) && failure.status === 401) redirect(`/login?next=${encodeURIComponent(changePasswordHref(next))}`);
  // A refused school: the landing route shows the access notice (with sign-out).
  if (schoolAccessRefusal(failure)) redirect("/");
  if (admin && !admin.mustChangePassword) redirect(next);

  if (!admin) {
    return (
      <ErrorState
        title="Can’t reach the timetable service"
        message={isApiError(failure) ? failure.message : "The timetable service did not respond. Please try again in a moment."}
      />
    );
  }
  return <ChangePasswordForm email={admin.email} next={next} />;
}
