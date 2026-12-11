import { Lock } from "lucide-react";
import type { AccessRefusal } from "./access";
import { SignOutButton } from "./sign-out-button";

/** Shown instead of the application when the backend refuses the school (suspended account, subscription not permitting access). */
export function AccessRefusedNotice({ refusal }: { refusal: AccessRefusal }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <section
        aria-labelledby="access-refused-title"
        className="flex w-full max-w-lg flex-col items-center gap-4 rounded-2xl border bg-surface px-6 py-10 text-center shadow-raised"
      >
        <div className="flex size-11 items-center justify-center rounded-xl bg-warning-muted text-warning-foreground" aria-hidden>
          <Lock className="size-5" />
        </div>
        <div className="space-y-1.5">
          <h1 id="access-refused-title" className="text-lg font-semibold text-foreground">
            {refusal.title}
          </h1>
          <p className="text-sm text-muted-foreground">{refusal.message}</p>
        </div>
        <SignOutButton />
      </section>
    </main>
  );
}
