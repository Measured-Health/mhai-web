// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => {
  const values = new Map<string, string>();
  const options = new Map<string, Record<string, unknown>>();
  return {
    values,
    options,
    get: (n: string) =>
      values.has(n) ? { name: n, value: values.get(n)! } : undefined,
    set: (n: string, v: string, o: Record<string, unknown> = {}) => {
      values.set(n, v);
      options.set(n, o);
    },
    delete: (n: string) => void values.delete(n),
  };
});
vi.mock("next/headers", () => ({ cookies: async () => jar }));

import { unsealSync } from "@mhai/api-client/server/seal";
import { __resetRefreshCacheForTests } from "./refresh";
import type { ApiUser } from "@/lib/api/auth-contract";
import {
  IDLE_LIMIT_MS,
  MFA_COOKIE,
  SESSION_COOKIE,
  readMfa,
  readSession,
  stepsFor,
  touchSession,
  activeSession,
  writeMfa,
  writeSession,
  type ServerSession,
} from "./session";

// Distinctive, so "the cookie doesn't contain it" can't pass or fail by chance.
const TOKEN = "plain-token-marker-7f3c9a";
const T0 = Date.parse("2026-10-20T09:00:00Z");
const S: ServerSession = {
  token: TOKEN,
  expiresAt: T0 + 90 * 60_000,
  lastSeenAt: T0,
  user: {
    id: "u1",
    email: "ada@measured-health.example",
    name: "Ada",
    roles: ["platform_admin"],
    mfaEnabled: true,
    backupCodesLeft: 8,
  },
  steps: [],
};

beforeEach(() => {
  vi.stubEnv("PLATFORM_SESSION_SECRET", "p".repeat(40));
  jar.values.clear();
  jar.options.clear();
});
afterEach(() => vi.unstubAllEnvs());

describe("platform session past its token", () => {
  const fetchMock = vi.fn();
  const R: ServerSession = {
    ...S,
    refreshToken: "rtok-1",
    expiresAt: T0 + 15 * 60_000,
    issuedAt: T0,
  };
  const rotated = (n: number) =>
    Response.json({
      access_token: `tok-${n}`,
      refresh_token: `rtok-${n + 1}`,
      expires_in: 900,
    });
  beforeEach(() => {
    vi.stubEnv("MHAI_API_URL", "http://api.test");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    __resetRefreshCacheForTests();
  });
  afterEach(() => vi.unstubAllGlobals());
  const refreshes = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/auth/refresh"))
      .length;

  it("outlives the 15-minute token: an expired token is renewed while not idle", async () => {
    await writeSession(R, T0);
    // The cookie lasts the idle limit, not the token.
    expect(jar.options.get(SESSION_COOKIE)?.maxAge).toBe(3600);
    fetchMock.mockResolvedValueOnce(rotated(2));
    const now = T0 + 45 * 60_000;
    const s = await readSession(now);
    expect(s).toMatchObject({
      token: "tok-2",
      refreshToken: "rtok-3",
      issuedAt: now,
    });
    expect(refreshes()).toBe(1);
    // Renewing is not activity: the idle clock is unchanged.
    expect(s!.lastSeenAt).toBe(T0);
    expect(jar.options.get(SESSION_COOKIE)?.maxAge).toBe(15 * 60);
  });

  it("reads null when core refuses to renew an expired token", async () => {
    await writeSession(R, T0);
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "unauthenticated" }, { status: 401 }),
    );
    expect(await readSession(T0 + 20 * 60_000)).toBeNull();
  });

  it("never renews an idle session", async () => {
    await writeSession(R, T0);
    expect(await readSession(T0 + IDLE_LIMIT_MS + 1000)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("activity renews a token over five minutes old, so core's idle clock follows", async () => {
    await writeSession(R, T0);
    const fresh = await activeSession(R, T0 + 5 * 60_000 - 1000);
    expect(fresh?.token).toBe(TOKEN);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(rotated(2));
    const now = T0 + 5 * 60_000;
    const s = await activeSession(fresh!, now);
    expect(s).toMatchObject({ token: "tok-2", issuedAt: now, lastSeenAt: now });
    expect(refreshes()).toBe(1);
  });

  it("a renewal core refuses on activity ends the session", async () => {
    await writeSession(R, T0);
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "unauthenticated" }, { status: 401 }),
    );
    expect(await activeSession(R, T0 + 6 * 60_000)).toBeNull();
    expect(jar.values.has(SESSION_COOKIE)).toBe(false);
  });

  it("a failed renewal on activity keeps the current token", async () => {
    await writeSession(R, T0);
    fetchMock.mockRejectedValueOnce(new Error("network"));
    const s = await activeSession(R, T0 + 5 * 60_000);
    expect(s).toMatchObject({ token: TOKEN, lastSeenAt: T0 + 5 * 60_000 });
  });
});

describe("platform session", () => {
  it("is idle after 60 minutes", () => {
    expect(IDLE_LIMIT_MS).toBe(3_600_000);
  });

  it("a session idle for 60 minutes and 1 second reads as null", async () => {
    await writeSession(S, T0);
    expect(await readSession(T0 + 60 * 60_000)).not.toBeNull();
    expect(await readSession(T0 + 60 * 60_000 + 1000)).toBeNull();
  });

  it("a session idle for 59 minutes reads and touch moves lastSeenAt", async () => {
    await writeSession({ ...S, expiresAt: T0 + 3 * 60 * 60_000 }, T0);
    const now = T0 + 59 * 60_000;
    const s = await readSession(now);
    expect(s).toMatchObject({ token: TOKEN, lastSeenAt: T0 });
    await touchSession(s!, now);
    expect((await readSession(now))?.lastSeenAt).toBe(now);
    // Another 59 minutes from the touch is still fine.
    expect(await readSession(now + 59 * 60_000)).not.toBeNull();
  });

  it("reads null when expired, unsealable, missing or without lastSeenAt", async () => {
    expect(await readSession(T0)).toBeNull();
    await writeSession(S, T0);
    expect(await readSession(S.expiresAt)).toBeNull();
    jar.values.set(SESSION_COOKIE, "garbage");
    expect(await readSession(T0)).toBeNull();
    const { lastSeenAt: _drop, ...old } = S;
    void _drop;
    await writeSession(old as ServerSession, T0);
    expect(await readSession(T0)).toBeNull();
  });

  it("the cookie is host-only, httpOnly, strict", async () => {
    await writeSession(S, T0);
    await writeMfa("m", T0);
    for (const name of [SESSION_COOKIE, MFA_COOKIE]) {
      const o = jar.options.get(name)!;
      expect(o).toMatchObject({
        httpOnly: true,
        secure: false,
        sameSite: "strict",
        path: "/",
      });
      expect(o).not.toHaveProperty("domain");
    }
    expect(SESSION_COOKIE).toBe("mhai_platform_session");
    expect(MFA_COOKIE).toBe("mhai_platform_mfa");
    expect(jar.options.get(MFA_COOKIE)?.maxAge).toBe(300);
    // The session cookie never outlives the idle limit.
    expect(jar.options.get(SESSION_COOKIE)?.maxAge).toBe(3600);
    // The token is sealed, never readable, and another secret can't open it.
    const raw = jar.values.get(SESSION_COOKIE)!;
    expect(raw).not.toContain(TOKEN);
    expect(unsealSync(raw, "x".repeat(32))).toBeNull();
    vi.stubEnv("NODE_ENV", "production");
    await writeSession(S, T0);
    expect(jar.options.get(SESSION_COOKIE)?.secure).toBe(true);
  });

  it("holds the two-step token for 300 seconds", async () => {
    await writeMfa("m", T0);
    expect(await readMfa(T0 + 299_000)).toMatchObject({ mfaToken: "m" });
    expect(await readMfa(T0 + 300_000)).toBeNull();
  });

  it("refuses a short or missing secret", async () => {
    vi.stubEnv("PLATFORM_SESSION_SECRET", "short");
    await expect(writeSession(S, T0)).rejects.toThrow(
      /PLATFORM_SESSION_SECRET/,
    );
    vi.stubEnv("PLATFORM_SESSION_SECRET", undefined);
    await expect(writeSession(S, T0)).rejects.toThrow(
      /PLATFORM_SESSION_SECRET/,
    );
    await expect(readSession(T0)).rejects.toThrow(/PLATFORM_SESSION_SECRET/);
  });

  it("stepsFor always owes mfa without two-step", () => {
    const u: ApiUser = { username: "a", role: "admin" };
    expect(stepsFor({ ...u, mfa_enabled: true })).toEqual([]);
    expect(stepsFor({ ...u, mfa_enabled: false })).toEqual(["mfa"]);
    expect(stepsFor(u)).toEqual(["mfa"]);
    expect(
      stepsFor({
        ...u,
        must_change_password: true,
        terms_accepted_at: null,
      }),
    ).toEqual(["password", "mfa", "terms"]);
    expect(
      stepsFor({ ...u, mfa_enabled: true, terms_accepted_at: null }),
    ).toEqual(["terms"]);
  });
});
