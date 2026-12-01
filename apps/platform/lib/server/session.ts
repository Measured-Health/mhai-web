import { sealSync, unsealSync } from "@mhai/api-client/server/seal";
import { cookies } from "next/headers";
import { refresher, resolveCurrent } from "./refresher";
import type { ApiLoginOk, ApiUser } from "../api/auth-contract";
import { api } from "./http";
import { apiRolesOf, toPlatformRoles, type PlatformRole } from "./roles";

export const SESSION_COOKIE = "mhai_platform_session";
export const MFA_COOKIE = "mhai_platform_mfa";
export const MFA_TTL_S = 300;
/**
 * A session unused for longer than this is over: 60 minutes (owner, 1 Dec
 * 2026; core ends a platform session after the same 60 idle minutes).
 */
export const IDLE_LIMIT_MS = 3_600_000;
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

export type FirstStep = "password" | "terms" | "mfa";

export interface PlatformUser {
  id: string;
  email: string;
  name: string;
  roles: PlatformRole[];
  mfaEnabled: boolean;
  /** Unused backup codes, or null when unknown. */
  backupCodesLeft: number | null;
}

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
  lastSeenAt: number;
  user: PlatformUser;
  steps: FirstStep[];
}

interface MfaPending {
  mfaToken: string;
  expiresAt: number;
}

function secret(): string {
  const s = process.env.PLATFORM_SESSION_SECRET;
  if (!s || s.length < 32)
    throw new Error(
      "PLATFORM_SESSION_SECRET must be set to at least 32 characters",
    );
  return s;
}

const seal = (value: unknown): string => sealSync(value, secret());
const unseal = <T>(sealed: string | undefined): T | null =>
  unsealSync<T>(sealed, secret());

/** Host-only (no domain), httpOnly, SameSite=Strict, Secure in production. */
export const cookieOptions = (maxAgeS: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge: Math.max(1, Math.floor(maxAgeS)),
});

/** The sealed session as stored, whether or not it has gone idle. */
async function rawSession(): Promise<ServerSession | null> {
  const s = unseal<ServerSession>((await cookies()).get(SESSION_COOKIE)?.value);
  if (
    !s ||
    typeof s.token !== "string" ||
    typeof s.expiresAt !== "number" ||
    typeof s.lastSeenAt !== "number" ||
    !s.user ||
    !Array.isArray(s.user.roles) ||
    !Array.isArray(s.steps)
  )
    return null;
  // Signed out here lately (a stale copy of the cookie): no session.
  if (s.refreshToken && refresher.isForgotten(s.refreshToken)) return null;
  // A cookie still holding a pair this process has rotated: use the newer
  // one (core denylists the old access token on refresh).
  return resolveCurrent(s);
}

/**
 * Used within the idle limit, with a token that is still valid or can be
 * renewed (a refresh token).
 */
const live = (s: ServerSession, now: number) =>
  now - s.lastSeenAt <= IDLE_LIMIT_MS &&
  (s.expiresAt > now || Boolean(s.refreshToken));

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

export async function writeSession(s: ServerSession, now = Date.now()) {
  // Never the rotated-out pair: a route still holding the old cookie (a
  // keep-alive, say) writes the successor this process rotated it to.
  // Never a cookie for a session signed out here (a refresh or a step
  // that finished after the sign-out).
  if (s.refreshToken && refresher.isForgotten(s.refreshToken)) return;
  s = resolveCurrent(s);
  // The cookie never outlives the idle limit, nor the token when it can't
  // be renewed.
  const idleLeftMs = s.lastSeenAt + IDLE_LIMIT_MS - now;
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
  if (
    s.issuedAt !== undefined &&
    now - s.issuedAt >= renewAfterMs(IDLE_LIMIT_MS)
  ) {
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

/** Ends the session and any two-step in progress. */
export async function clearSession() {
  const jar = await cookies();
  // The session has ended: no stale copy of its cookie may resolve to a
  // successor any more (its next refresh goes to core, which refuses it).
  const ended = unseal<ServerSession>(jar.get(SESSION_COOKIE)?.value);
  if (ended?.refreshToken) refresher.forget(ended.refreshToken);
  jar.delete(SESSION_COOKIE);
  jar.delete(MFA_COOKIE);
}

/**
 * Revokes the stored token upstream (best effort, even when idle: the idle
 * token is only ever used to sign itself out), then clears the cookies.
 */
export async function endSession(now = Date.now()) {
  const s = await rawSession().catch(() => null);
  if (s && s.expiresAt > now) await revoke(s.token);
  else if (s?.refreshToken) {
    // Its token has expired: renew it only to revoke it (core refuses
    // the renewal of a session that has gone idle on its side).
    const r = await refresher.refreshOnce(s.refreshToken).catch(() => null);
    if (r) await revoke(r.token);
  }
  await clearSession();
}

export const revoke = (token: string) =>
  api("/auth/logout", { method: "POST", token }).then(
    () => undefined,
    () => undefined,
  );

export async function readMfa(now = Date.now()): Promise<MfaPending | null> {
  const m = unseal<MfaPending>((await cookies()).get(MFA_COOKIE)?.value);
  return m && typeof m.mfaToken === "string" && m.expiresAt > now ? m : null;
}

export async function writeMfa(mfaToken: string, now = Date.now()) {
  (await cookies()).set(
    MFA_COOKIE,
    seal({ mfaToken, expiresAt: now + MFA_TTL_S * 1000 }),
    cookieOptions(MFA_TTL_S),
  );
}

/** Core's stable id (or the older username); never empty, else no session. */
function stableId(u: ApiUser): string {
  for (const k of [u.id, u.username])
    if (typeof k === "string" && k.trim() !== "") return k;
  throw new Error("user without a stable id");
}

export function toPlatformUser(u: ApiUser): PlatformUser {
  const id = stableId(u);
  return {
    id,
    email: u.email || u.username || "",
    name: u.display_name || u.full_name || u.email || u.username || "",
    roles: toPlatformRoles(apiRolesOf(u)),
    mfaEnabled: u.mfa_enabled === true,
    backupCodesLeft: u.recovery_codes_left ?? null,
  };
}

/**
 * First sign-in steps, in core's order: a new password if required, then
 * two-step (an enrolment-only session reaches only those), then the terms,
 * which need a full session. Two-step is owed whenever the API doesn't say
 * it's on, so it can never be skipped.
 */
export function stepsFor(u: ApiUser): FirstStep[] {
  const steps: FirstStep[] = [];
  if (u.must_change_password) steps.push("password");
  if (u.mfa_enabled !== true) steps.push("mfa");
  if (u.must_change_password || u.terms_accepted_at === null)
    steps.push("terms");
  return steps;
}

export type SignInOutcome =
  | {
      status: 200;
      body: { status: "signed_in"; user: PlatformUser; steps: FirstStep[] };
    }
  | { status: 403; body: { code: "not_platform" } };

/**
 * Seals a fresh token into the session cookie and drops any two-step token.
 * An account with no platform role is signed out upstream at once and gets
 * no session.
 */
export async function startSession(
  r: ApiLoginOk,
  now = Date.now(),
): Promise<SignInOutcome> {
  if (
    typeof r?.access_token !== "string" ||
    !r.access_token ||
    typeof r.expires_in !== "number" ||
    !Number.isFinite(r.expires_in) ||
    r.expires_in <= 0 ||
    !r.user
  )
    throw new Error("Malformed sign-in response");
  const user = toPlatformUser(r.user);
  // A sign-in replaces any earlier platform session in this browser: revoke
  // its token upstream so it can't outlive the cookie that held it.
  const prev = await rawSession().catch(() => null);
  if (prev && prev.token !== r.access_token && prev.expiresAt > now)
    await revoke(prev.token);
  if (user.roles.length === 0) {
    await revoke(r.access_token);
    await clearSession();
    return { status: 403, body: { code: "not_platform" } };
  }
  const s: ServerSession = {
    token: r.access_token,
    refreshToken:
      typeof r.refresh_token === "string" && r.refresh_token
        ? r.refresh_token
        : null,
    expiresAt: now + r.expires_in * 1000,
    issuedAt: now,
    lastSeenAt: now,
    user,
    steps: stepsFor(r.user),
  };
  await writeSession(s, now);
  (await cookies()).delete(MFA_COOKIE);
  return {
    status: 200,
    body: { status: "signed_in", user: s.user, steps: s.steps },
  };
}
