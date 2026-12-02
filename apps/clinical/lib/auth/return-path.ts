/**
 * The pages a person may be taken back to after signing in again: this
 * app's own pages, by exact path, never a query string or fragment (a
 * prefill token, a filter), never an absolute or protocol-relative address,
 * never the sign-in, sign-out, welcome or print pages. AuthGate still checks
 * the person's roles on arrival.
 */
const PAGES = new Set([
  "/",
  "/help",
  "/my-feedback",
  "/notifications",
  "/notifications/corrections",
  "/review",
  "/account",
  "/analysis",
  "/admin",
  "/admin/activity",
  "/admin/activity/oversight",
  "/admin/alerts",
  "/admin/named-access",
  "/admin/patient-exclusions",
  "/admin/patient-matches",
  "/admin/settings",
  "/admin/staff",
  "/admin/usage",
]);
/** A consultation: `/c/{id}`, one opaque id. */
const CONSULTATION = /^\/c\/[A-Za-z0-9_-]{1,64}$/;

/** `pathname` if it is a page to return to, else null. */
export function returnPath(pathname: unknown): string | null {
  if (typeof pathname !== "string" || pathname.length > 80) return null;
  return PAGES.has(pathname) || CONSULTATION.test(pathname) ? pathname : null;
}
