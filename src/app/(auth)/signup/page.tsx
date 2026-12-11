import type { Metadata } from "next";
import { RegisterForm } from "@/features/auth/register-form";

export const metadata: Metadata = { title: "Register your administrator account" };

/** Registration of a school's first administrator with the School ID and one-time registration code from the platform team (no school is created here). */
export default function SignupPage() {
  return <RegisterForm />;
}
