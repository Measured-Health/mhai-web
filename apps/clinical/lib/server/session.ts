import { sealSync, unsealSync } from "@mhai/api-client/server/seal";
import { cookies } from "next/headers";
import { api } from "./api";
import { refresher, resolveCurrent } from "./refresher";
import { idleMinutesOf } from "../auth/idle";
import type { FirstStep, Role, SignInResult, User } from "../auth/types";
import { stepsFor, toUser, type ApiLoginOk } from "./map-user";

export const SESSION_COOKIE = "mhai_session";
export const MFA_COOKIE = "mhai_mfa";
export const MFA_TTL_S = 300;
export const TRUST_COOKIE = "mhai_trusted";
export const TRUST_TTL_S = 30 * 86_400;
/**
 * Activity renews core's token once it is this old: a quarter of the idle
 * limit, at most 5 minutes (75 s for a 5-minute hospital). Core's idle
 * check runs at refresh against its last refresh, so it lags this clock by
 * at most this much; renewing less often than every minute keeps rotations
 * well inside the refresher's 5-minute successor window
 * (SUCCESSOR_KEEP_MS), so a lost reply never looks like token theft. Core's
 * access token lives 15 minutes; the session outlives it while it is used
 * within the idle limit, and an expired token is renewed on the next use.
 */
export const renewAfterMs = (idleLimitMs: number) =>
  Math.min(idleLimitMs / 4, 5 * 60_000);

export interface ServerSession {
  token: string;
  /**
   * Core's refresh token (rotated on every refresh). Sealed in this
   * httpOnly cookie, never readable by the page. Missing in sessions
   * sealed before it was kept: those aren't refreshed.
   */
  refreshToken?: string | null;
  expiresAt: number;
  /** When this access token was issued here (sealed before it: unknown). */
  issuedAt?: number;
  /**
   * When the person was last active (the BFF's idle clock). Sessions sealed
   * before it was kept live only as long as their token, as they did.
   */
  lastSeenAt?: number;
  user: User;
  steps: FirstStep[];
}
interface MfaPending {
  mfaToken: string;
  expiresAt: number;
}

function secret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("SESSION_SECRET must be set to at least 32 characters");
  return secret;
}

export const seal = (value: unknown): string => sealSync(value, secret());

export const unseal = <T>(sealed: string | undefined): T | null =>
  unsealSync<T>(sealed, secret());

export const cookieOptions = (maxAgeS: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge: Math.max(1, Math.floor(maxAgeS)),
});

/** The hospital's idle limit for this session, in milliseconds. */
const idleMs = (s: ServerSession) => idleMinutesOf(s.user.idleMinutes) * 60_000;

/**
 * Used within the idle limit, with a token that is still valid or can be
 * renewed (a refresh token). A session sealed before the idle clock lives
 * as long as its token.
 */
function live(s: ServerSession, now: number): boolean {
  if (typeof s.lastSeenAt !== "number") return s.expiresAt > now;
  return (
    now - s.lastSeenAt <= idleMs(s) &&
    (s.expiresAt > now || Boolean(s.refreshToken))
  );
}

/**
 * The session with a new token from core, written back (the idle clock
 * untouched), or null when core refuses or can't be reached.
 */
async function renew(
  s: ServerSession,
  now: number,
): Promise<ServerSession | null> {
  if (!s.refreshToken) return null;
  const r = await refresher.refreshOnce(s.refreshToken);
  if (!r) return null;
  const next = { ...s, ...r, issuedAt: now };
  await writeSession(next, now);
  return next;
}

/**
 * The session, or null when missing, unreadable or idle too long. An
 * expired token is renewed first (null when that fails), so a caller
 * always gets a usable token.
 */
export async function readSession(
  now = Date.now(),
): Promise<ServerSession | null> {
  const s = await rawSession();
  if (!s || !live(s, now)) return null;
  return s.expiresAt > now ? s : renew(s, now);
}

/** The sealed session as stored, whether or not it has gone idle. */
async function rawSession(): Promise<ServerSession | null> {
  const s = unseal<ServerSession & { user: { role?: Role } }>(
    (await cookies()).get(SESSION_COOKIE)?.value,
  );
  if (!s || typeof s.expiresAt !== "number" || !s.user) return null;
  // Sealed before roles combined (Plan 4): one `role`.
  if (!Array.isArray(s.user.roles))
    s.user = { ...s.user, roles: s.user.role ? [s.user.role] : [] };
  // Signed out here lately (a stale copy of the cookie): no session.
  if (s.refreshToken && refresher.isForgotten(s.refreshToken)) return null;
  // A cookie still holding a pair this process has rotated: use the newer
  // one (core denylists the old access token on refresh).
  return resolveCurrent(s);
}

export async function writeSession(s: ServerSession, now = Date.now()) {
  // Never the rotated-out pair: a route still holding the old cookie
  // writes the successor this process rotated it to.
  // Never a cookie for a session signed out here (a refresh or a step
  // that finished after the sign-out).
  if (s.refreshToken && refresher.isForgotten(s.refreshToken)) return;
  s = resolveCurrent(s);
  // The cookie never outlives the idle limit, nor the token when it can't
  // be renewed.
  const idleLeftMs =
    typeof s.lastSeenAt === "number"
      ? s.lastSeenAt + idleMs(s) - now
      : s.expiresAt - now;
  const maxAgeMs = s.refreshToken
    ? idleLeftMs
    : Math.min(s.expiresAt - now, idleLeftMs);
  (await cookies()).set(
    SESSION_COOKIE,
    seal(s),
    cookieOptions(maxAgeMs / 1000),
  );
}

/** Marks the session as used now, and returns it. */
export async function touchSession(
  s: ServerSession,
  now = Date.now(),
): Promise<ServerSession> {
  const next: ServerSession = { ...s, lastSeenAt: now };
  await writeSession(next, now);
  return next;
}

/**
 * The person is active (a proxied write or the keep-alive): touches the
 * session and renews a token older than renewAfterMs, so core's idle clock
 * (its last refresh) follows this one. A renewal core refuses (401: the
 * session was revoked, the account deactivated, the password reset, or
 * signed out everywhere) ends the session here too: the cookie is cleared
 * and the result is null. Any other failure keeps the current token, which
 * is still valid (readSession renewed any expired one). A token of unknown
 * age (sealed before issuedAt was kept) is renewed near its expiry by the
 * proxy, as before.
 */
export async function activeSession(
  s: ServerSession,
  now = Date.now(),
): Promise<ServerSession | null> {
  let next: ServerSession = { ...s, lastSeenAt: now };
  if (s.issuedAt !== undefined && now - s.issuedAt >= renewAfterMs(idleMs(s))) {
    const renewed = await renew(next, now);
    if (!renewed && s.refreshToken && refresher.isForgotten(s.refreshToken)) {
      await clearSession();
      return null;
    }
    next = renewed ?? next;
  }
  await writeSession(next, now);
  return next;
}

/**
 * Signs the stored session out upstream (best effort, even when idle: an
 * idle session is only ever used to sign itself out), then clears the
 * cookies. An expired token is renewed only to revoke it (core refuses the
 * renewal of a session that has gone idle on its side, and ends it).
 *
 * `forgetDraft` (a manual sign-out): the person's kept draft (core
 * 1.49.0, `DELETE /me/draft`) is deleted first, while the session still
 * works, so a save another tab sent earlier doesn't outlive the sign-out
 * (security review W2). The delete and the sign-out are two calls: a save
 * from another tab of the same person that lands between them can survive,
 * to be offered (with Discard) at that person's next sign-in, at most 24
 * hours (review W2b; core's design note, residual risk). After the
 * sign-out core refuses any save from this session.
 */
export async function endSession(
  now = Date.now(),
  { forgetDraft = false }: { forgetDraft?: boolean } = {},
) {
  const s = await rawSession().catch(() => null);
  let token = s && s.expiresAt > now ? s.token : null;
  if (!token && s?.refreshToken) {
    const r = await refresher.refreshOnce(s.refreshToken).catch(() => null);
    token = r?.token ?? null;
  }
  if (token && forgetDraft)
    await api("/me/draft", { method: "DELETE", token }).catch(() => {});
  if (token)
    await api("/auth/logout", { method: "POST", token }).catch(() => {});
  await clearSession();
}

/** Ends the session and any MFA step. The trusted-device cookie stays. */
export async function clearSession() {
  const jar = await cookies();
  // The session has ended: no stale copy of its cookie may resolve to a
  // successor any more (its next refresh goes to core, which refuses it).
  const ended = unseal<ServerSession>(jar.get(SESSION_COOKIE)?.value);
  if (ended?.refreshToken) refresher.forget(ended.refreshToken);
  jar.delete(SESSION_COOKIE);
  jar.delete(MFA_COOKIE);
}

export async function readMfa(now = Date.now()): Promise<MfaPending | null> {
  const m = unseal<MfaPending>((await cookies()).get(MFA_COOKIE)?.value);
  return m && m.expiresAt > now ? m : null;
}

export async function writeMfa(mfaToken: string, now = Date.now()) {
  (await cookies()).set(
    MFA_COOKIE,
    seal({ mfaToken, expiresAt: now + MFA_TTL_S * 1000 }),
    cookieOptions(MFA_TTL_S),
  );
}

export async function readTrust(): Promise<string | null> {
  const t = unseal<{ deviceToken?: unknown }>(
    (await cookies()).get(TRUST_COOKIE)?.value,
  );
  return typeof t?.deviceToken === "string" ? t.deviceToken : null;
}

export async function writeTrust(deviceToken: string) {
  (await cookies()).set(
    TRUST_COOKIE,
    seal({ deviceToken }),
    cookieOptions(TRUST_TTL_S),
  );
}

/** Drops this browser's remembered-device token (core revoked it). */
export async function forgetTrust() {
  (await cookies()).delete(TRUST_COOKIE);
}

/** Seals a fresh API token into the session cookie and drops any MFA step. */
export async function startSession(
  r: ApiLoginOk,
  now = Date.now(),
): Promise<Extract<SignInResult, { status: "signed_in" }>> {
  const s: ServerSession = {
    token: r.access_token,
    refreshToken:
      typeof r.refresh_token === "string" && r.refresh_token
        ? r.refresh_token
        : null,
    expiresAt: now + r.expires_in * 1000,
    issuedAt: now,
    lastSeenAt: now,
    user: toUser(r.user),
    steps: stepsFor(r.user),
  };
  await writeSession(s, now);
  (await cookies()).delete(MFA_COOKIE);
  return { status: "signed_in", user: s.user, steps: s.steps };
}
