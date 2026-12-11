"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound } from "lucide-react";
import { FieldGroup } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { applyServerErrors, FormAlert, TextField } from "@/components/shared/form-fields";
import { PendingButton } from "@/components/shared/confirm-dialog";
import { authApi } from "@/lib/api/endpoints";
import { resetUnauthorizedSignal } from "@/lib/api/client";
import { isApiError } from "@/lib/api/errors";
import { changePasswordHref, changePasswordSchema, PASSWORD_RULES, schoolAccessRefusal, type ChangePasswordValues } from "./access";
import { SignOutButton } from "./sign-out-button";

const FIELDS = ["currentPassword", "newPassword", "confirmPassword"] as const;

type Outcome = { kind: "changed" } | { kind: "error"; message: ReactNode };

/** Was the password changed after all? GET /api/admin/me reports `mustChangePassword: false` once it was. null: still unknown. */
async function confirmChanged(): Promise<boolean | null> {
  try {
    const me = await authApi.me();
    return me.mustChangePassword !== true;
  } catch {
    return null;
  }
}

/** Turns a failed POST /api/admin/change-password into what the administrator should do next (form fields are set on `setError`). */
export async function describeFailure(error: unknown, applyFieldErrors: (error: unknown) => string[]): Promise<Outcome> {
  if (!isApiError(error)) return { kind: "error", message: "Couldn’t save the new password. Please try again." };

  // Network loss, timeout or a 5xx on the write: the change may or may not have happened. Ask the backend, never re-send.
  if (error.uncertain) {
    const changed = await confirmChanged();
    if (changed === true) return { kind: "changed" };
    if (changed === false) return { kind: "error", message: `Your password was not changed. ${error.message} Please try again.` };
    return {
      kind: "error",
      message:
        "We couldn’t confirm whether your new password was saved. Check your connection and try again. If your temporary password is no longer accepted, the new one is already active.",
    };
  }

  if (error.status === 400) {
    const leftovers = applyFieldErrors(error);
    return leftovers.length > 0 ? { kind: "error", message: leftovers[0] } : { kind: "error", message: null };
  }
  if (error.status === 409) {
    return {
      kind: "error",
      message: (
        <>
          Your password was changed from another window or device.{" "}
          <Link href="/login" className="font-medium underline">
            Sign in again
          </Link>{" "}
          with the new password.
        </>
      ),
    };
  }
  if (error.status === 429) return { kind: "error", message: "Too many attempts. Please wait up to 15 minutes and try again." };

  const refusal = schoolAccessRefusal(error);
  if (refusal) return { kind: "error", message: `${refusal.title}. ${refusal.message}` };
  return { kind: "error", message: error.message };
}

/**
 * The forced first-login password change (POST /api/admin/change-password). On success the backend keeps THIS session
 * (other sessions of the admin are signed out) and clears `mustChangePassword`, so the same cookie now reaches the school
 * APIs: the form confirms that with GET /api/admin/me, clears cached data and opens the destination (the dashboard by default).
 */
export function ChangePasswordForm({ email, next }: { email: string; next: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<ReactNode>(null);
  const [done, setDone] = useState(false);

  const form = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: "", newPassword: "", confirmPassword: "" },
  });

  function finish() {
    setDone(true);
    resetUnauthorizedSignal();
    queryClient.clear();
    router.replace(next);
    router.refresh();
  }

  async function onSubmit(values: ChangePasswordValues) {
    setFormError(null);
    try {
      const result = await authApi.changePassword(values);
      // Re-read the session (the same cookie): it must no longer be restricted before the application opens.
      if (result?.mustChangePassword === true || (await confirmChanged()) === false) {
        setFormError("The password was saved but the session is still restricted. Sign out and sign in with the new password.");
        return;
      }
      finish();
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        // The session ended (expired, or signed out elsewhere): sign in again, then come straight back here.
        window.location.replace(`/login?reason=expired&next=${encodeURIComponent(changePasswordHref(next))}`);
        return;
      }
      const outcome = await describeFailure(error, (e) => applyServerErrors(e, form.setError, FIELDS));
      if (outcome.kind === "changed") {
        finish();
        return;
      }
      if (form.formState.errors.currentPassword || (isApiError(error) && error.fieldError("currentPassword"))) {
        form.setValue("currentPassword", "");
        form.setFocus("currentPassword");
      }
      setFormError(outcome.message);
    }
  }

  return (
    <Card className="gap-6 rounded-2xl py-8 shadow-raised [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
      <CardHeader className="gap-1.5">
        <div className="mb-1 flex size-10 items-center justify-center rounded-xl bg-primary-soft text-primary" aria-hidden>
          <KeyRound className="size-5" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" data-slot="card-title">
          Choose a new password
        </h1>
        <CardDescription className="text-[15px]">
          You signed in with a temporary password. Choose your own password to continue. Until you do, the school’s pages stay locked.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {done ? (
          <div role="status" className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success-muted px-3.5 py-3 text-sm text-foreground">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            Password saved. Opening your dashboard…
          </div>
        ) : null}
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-5" aria-describedby="signed-in-as">
          <p id="signed-in-as" className="text-sm text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{email}</span>
          </p>
          {/* Lets password managers save the new password against the right account. */}
          <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
          <FieldGroup className="gap-4">
            <TextField control={form.control} name="currentPassword" label="Temporary password" type="password" autoComplete="current-password" maxLength={100} />
            <TextField
              control={form.control}
              name="newPassword"
              label="New password"
              type="password"
              autoComplete="new-password"
              description={PASSWORD_RULES}
              maxLength={100}
            />
            <TextField control={form.control} name="confirmPassword" label="Confirm new password" type="password" autoComplete="new-password" maxLength={100} />
          </FieldGroup>
          <FormAlert>{formError}</FormAlert>
          <PendingButton type="submit" className="h-11 w-full text-[15px]" size="lg" pending={form.formState.isSubmitting || done}>
            Save new password
          </PendingButton>
        </form>
        <div className="flex flex-col items-center gap-2 border-t pt-5 text-center text-sm text-muted-foreground">
          <p>Not you, or want to finish later?</p>
          <SignOutButton variant="ghost" />
        </div>
      </CardContent>
    </Card>
  );
}
