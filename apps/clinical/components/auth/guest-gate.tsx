"use client";
import type { ReactNode } from "react";
import { afterSignIn, useAuth } from "@/lib/auth/auth-context";
import { useRedirect } from "@/lib/auth/use-redirect";

/** Pages for signed-out people; anyone signed in goes where they belong. */
export function GuestGate({ children }: { children: ReactNode }) {
  const { status, user, steps, landing } = useAuth();
  // Signed in: the page they were on before an idle sign-out, or home.
  const target =
    status === "signed_in" ? afterSignIn({ user, steps, landing }) : null;
  useRedirect(target);
  if (status === "loading" || target) return null;
  return children;
}
