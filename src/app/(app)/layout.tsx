import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { isApiError } from "@/lib/api/errors";
import { serverGet } from "@/lib/api/server";
import type { Admin, School } from "@/lib/api/types";
import { SessionProvider } from "@/features/auth/session-provider";
import { AccessRefusedNotice } from "@/features/auth/access-refused";
import { changePasswordHref, isPasswordChangeRequired, schoolAccessRefusal } from "@/features/auth/access";
import { AppShell } from "@/components/layout/app-shell";
import { ErrorState } from "@/components/shared/states";

/**
 * Authoritative auth gate (FRONTEND-ARCHITECTURE.md §2.2): every signed-in page renders only after
 * GET /api/admin/me succeeds with the forwarded session cookie. A 401 redirects to /login.
 *
 * A session that still holds a temporary password (`mustChangePassword`, or 403 PASSWORD_CHANGE_REQUIRED from the school
 * read) is sent to /change-password; a refused school (suspended, subscription not permitting access) sees why instead of
 * the application. The backend enforces both on every request; this only chooses the screen.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const path = (await headers()).get("x-pathname") ?? "";
  let admin: Admin | null = null;
  let school: School | null = null;
  let failure: unknown = null;
  try {
    admin = await serverGet<Admin>("/api/admin/me");
    if (!admin.mustChangePassword) school = await serverGet<School>(`/api/schools/${encodeURIComponent(admin.schoolId)}`);
  } catch (error) {
    failure = error;
  }

  // redirect() throws, so it stays outside the try block.
  if (isApiError(failure) && failure.status === 401) {
    redirect(path && path !== "/" ? `/login?next=${encodeURIComponent(path)}` : "/login");
  }
  if (admin?.mustChangePassword || isPasswordChangeRequired(failure)) redirect(changePasswordHref(path));

  const refusal = schoolAccessRefusal(failure);
  if (refusal) return <AccessRefusedNotice refusal={refusal} />;

  if (!admin || !school) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ErrorState
          title="Can’t reach the timetable service"
          message={isApiError(failure) ? failure.message : "The timetable service did not respond. Please try again in a moment."}
          className="w-full max-w-lg"
        />
      </main>
    );
  }

  return (
    <SessionProvider admin={admin} school={school}>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
