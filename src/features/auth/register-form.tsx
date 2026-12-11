"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, KeyRound } from "lucide-react";
import { FieldGroup } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { applyServerErrors, FormAlert, TextField } from "@/components/shared/form-fields";
import { PendingButton } from "@/components/shared/confirm-dialog";
import { authApi } from "@/lib/api/endpoints";
import { LAST_SCHOOL_ID_KEY } from "./login-form";
import {
  PASSWORD_RULES,
  REGISTERED_PARAM,
  REGISTRATION_FIELDS,
  describeRegistrationFailure,
  registrationSchema,
  toRegisterBody,
  type RegistrationValues,
} from "./registration";

/**
 * Administrator registration: School ID + one-time registration code + email + password (twice). The school already exists (the platform owner
 * created it); this registers its first administrator, who then signs in on the login page. The code and the password live only in this form's
 * state: never stored, never put in a URL, never logged. After success the form is cleared and the login page opens with a notice.
 */
export function RegisterForm() {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const form = useForm<RegistrationValues>({
    resolver: zodResolver(registrationSchema),
    defaultValues: { schoolId: "", registrationCode: "", email: "", password: "", confirmPassword: "" },
  });

  // A second click or Enter cannot send a second registration while the first is in flight: the only submit button is disabled while submitting,
  // which also blocks the browser's implicit (Enter) submission.
  async function onSubmit(values: RegistrationValues) {
    setFormError(null);
    try {
      const body = toRegisterBody(values);
      await authApi.register(body);
      try {
        localStorage.setItem(LAST_SCHOOL_ID_KEY, body.schoolId); // the login form fills the School ID in
      } catch {
        /* convenience only */
      }
      setDone(true);
      form.reset({ schoolId: "", registrationCode: "", email: "", password: "", confirmPassword: "" });
      router.replace(`/login?${REGISTERED_PARAM}=1`);
    } catch (error) {
      const failure = describeRegistrationFailure(error, (e) => applyServerErrors(e, form.setError, REGISTRATION_FIELDS, { setupToken: "registrationCode" }));
      form.setValue("password", "");
      form.setValue("confirmPassword", "");
      if (failure.kind === "invalid-code") form.setFocus("registrationCode");
      setFormError(failure.message);
    }
  }

  return (
    <Card className="gap-6 rounded-2xl py-8 shadow-raised [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
      <CardHeader className="gap-1.5">
        <div className="mb-1 flex size-10 items-center justify-center rounded-xl bg-primary-soft text-primary" aria-hidden>
          <KeyRound className="size-5" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" data-slot="card-title">
          Register as your school’s administrator
        </h1>
        <CardDescription className="text-[15px]">
          Enter the School ID and the one-time registration code you received from the platform team, then choose the email and password you will sign in with.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {done ? (
          <div role="status" className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success-muted px-3.5 py-3 text-sm text-foreground">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            Your administrator account is ready. Taking you to sign in…
          </div>
        ) : null}
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-5">
          <FieldGroup className="gap-4">
            <TextField control={form.control} name="schoolId" label="School ID" autoComplete="off" autoFocus />
            <TextField
              control={form.control}
              name="registrationCode"
              label="Registration code"
              autoComplete="one-time-code"
             
              description="Works once. Ask the platform team for a new one if it has expired."
            />
            <TextField control={form.control} name="email" label="Email address" type="email" autoComplete="email" />
            <TextField control={form.control} name="password" label="Password" type="password" autoComplete="new-password" description={PASSWORD_RULES} maxLength={100} />
            <TextField control={form.control} name="confirmPassword" label="Confirm password" type="password" autoComplete="new-password" maxLength={100} />
          </FieldGroup>
          <FormAlert>{formError}</FormAlert>
          <PendingButton type="submit" className="h-11 w-full text-[15px]" size="lg" pending={form.formState.isSubmitting || done}>
            Create administrator account
          </PendingButton>
        </form>
        <p className="border-t pt-5 text-center text-sm text-muted-foreground">
          Already registered?{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
