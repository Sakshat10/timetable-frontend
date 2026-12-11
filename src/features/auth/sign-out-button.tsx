"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { PendingButton } from "@/components/shared/confirm-dialog";
import type { Button } from "@/components/ui/button";
import { authApi } from "@/lib/api/endpoints";

/**
 * Signs out from screens outside the application shell (change-password, access notices). The backend deletes the session
 * and clears the cookie; if the request fails the user still leaves (the next request with that cookie is refused anyway).
 */
export function SignOutButton({ variant = "outline", className }: { variant?: React.ComponentProps<typeof Button>["variant"]; className?: string }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);

  async function signOut() {
    setPending(true);
    try {
      await authApi.logout();
    } catch {
      /* leave anyway */
    }
    queryClient.clear();
    window.location.replace("/login");
  }

  return (
    <PendingButton type="button" variant={variant} className={className} pending={pending} onClick={signOut}>
      {pending ? null : <LogOut className="size-4" aria-hidden />}
      Sign out
    </PendingButton>
  );
}
