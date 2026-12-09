import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get: (n: string) =>
      values.has(n) ? { name: n, value: values.get(n)! } : undefined,
    set: (n: string, v: string) => void values.set(n, v),
    delete: (n: string) => void values.delete(n),
  };
});
vi.mock("next/headers", () => ({ cookies: async () => jar }));

import {
  SESSION_COOKIE,
  readSession,
  writeSession,
} from "@/lib/server/session";
import { __resetRefreshCacheForTests } from "@/lib/server/refresh";
import type { Role, User } from "@/lib/auth/types";
import { TEST_USER } from "@/tests/auth-wrapper";
import { DELETE, GET, PATCH, POST, PUT } from "./[...path]/route";
import { drillKey } from "@/tests/drill";
import { MOCK_NOTES_EXAMPLE, readMockNotes } from "@/lib/api/mock-notes";

/** A drill key, and a list core 1.19.0 could send for it. */
const KEY = drillKey("sex-female");
const LIST = {
  level: "deidentified",
  count: 7,
  patients: [
    {
      pid: "P-7F3K2",
      age_band: "40-64",
      sex: "female",
      setting: null,
      conditions: [{ id: "e11", name: "Type 2 diabetes", icd10: "E11" }],
      findings: [{ name: "HbA1c", flag: "high", source_label: null }],
    },
  ],
};
const PATIENTS_Q = `?drill=${KEY}&level=deidentified&period=month&start=2026-09-01`;

// The suite runs on both transports (npm run test:nats). On NATS, Accept is
// HTTP-only (never sent) and the audience comes from the subject.
const onNats = process.env.BACKEND_TRANSPORT === "nats";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "s".repeat(40));
  vi.stubEnv("MHAI_API_URL", "http://api.test");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  jar.values.clear();
  __resetRefreshCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A question as the app sends it (core's `QueryCreateIn`). */
const ASK = {
  patient_data: { age: 54, sex: "male", symptoms: ["Chest pain"] },
  clinical_question: "Synthetic question: chest pain, what to rule out?",
  urgency: "urgent",
};

const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) });
const get = (url = "http://demo.test/api/v1/queries/q1") =>
  new Request(url, { headers: { host: "demo.test", cookie: "other=1" } });
const post = (
  body: string,
  origin = "http://demo.test",
  extra: Record<string, string> = {},
) =>
  new Request("http://demo.test/api/v1/queries", {
    method: "POST",
    headers: {
      host: "demo.test",
      origin,
      "content-type": "application/json",
      ...extra,
    },
    body,
  });
const session = (expiresInMs = 10 * 60_000) =>
  writeSession({
    token: "tok",
    refreshToken: "rtok",
    expiresAt: Date.now() + expiresInMs,
    user: TEST_USER,
    steps: [],
  });

describe("clinical API proxy", () => {
  describe("the idle clock (reads are never activity)", () => {
    const aged = async () => {
      const now = Date.now();
      await writeSession({
        token: "tok",
        refreshToken: "rtok",
        expiresAt: now + 10 * 60_000,
        issuedAt: now - 6 * 60_000,
        lastSeenAt: now - 6 * 60_000,
        user: TEST_USER,
        steps: [],
      });
      return now - 6 * 60_000;
    };
    const refreshes = () =>
      fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/auth/refresh"))
        .length;

    it("a read (a poll) leaves the idle clock alone and doesn't renew the token", async () => {
      const seen = await aged();
      fetchMock.mockResolvedValueOnce(Response.json({ status: "processing" }));
      expect((await GET(get(), ctx("queries", "q1"))).status).toBe(200);
      expect(refreshes()).toBe(0);
      expect((await readSession())?.lastSeenAt).toBe(seen);
    });

    it("a write moves the idle clock and renews a token over five minutes old", async () => {
      const seen = await aged();
      fetchMock
        .mockResolvedValueOnce(
          Response.json({
            access_token: "tok2",
            refresh_token: "rtok2",
            expires_in: 900,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ query_id: "q2" }, { status: 202 }),
        );
      expect(
        (await POST(post(JSON.stringify(ASK)), ctx("queries"))).status,
      ).toBe(202);
      expect(refreshes()).toBe(1);
      const s = await readSession();
      expect(s?.lastSeenAt).toBeGreaterThan(seen);
      expect(s?.token).toBe("tok2");
    });

    it("a write whose renewal core refuses ends the session before upstream", async () => {
      await aged();
      fetchMock.mockResolvedValueOnce(
        Response.json({ code: "unauthenticated" }, { status: 401 }),
      );
      const res = await POST(post(JSON.stringify(ASK)), ctx("queries"));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "session_expired" });
      expect(jar.values.get(SESSION_COOKIE)).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("forwards with the bearer token only, and never caches", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json({ status: "processing" }));
    const res = await GET(
      get("http://demo.test/api/v1/queries/q1?x=1"),
      ctx("queries", "q1"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/queries/q1?x=1");
    expect(init.headers).toEqual(
      onNats
        ? { Authorization: "Bearer tok", "X-MHAI-Audience": "clinical" }
        : { Accept: "application/json", Authorization: "Bearer tok" },
    );
  });

  it("posts the body through", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json({ query_id: "q2" }, { status: 202 }),
    );
    const res = await POST(post(JSON.stringify(ASK)), ctx("queries"));
    expect(res.status).toBe(202);
    expect(
      JSON.parse(
        String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
      ),
    ).toEqual(ASK);
  });

  describe("a question's linked patient (core 1.22.0)", () => {
    const PID = "6f1c2a01-5e1d-4c3b-9a7e-000000000001";
    const sent = () =>
      JSON.parse(
        String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
      ) as Record<string, unknown>;

    it("passes a lower-case uuid through", async () => {
      await session();
      fetchMock.mockResolvedValueOnce(
        Response.json({ query_id: "q2" }, { status: 202 }),
      );
      const res = await POST(
        post(JSON.stringify({ ...ASK, patient_id: PID })),
        ctx("queries"),
      );
      expect(res.status).toBe(202);
      expect(sent().patient_id).toBe(PID);
    });

    it.each([
      ["upper case", PID.toUpperCase()],
      ["the nil uuid", "00000000-0000-0000-0000-000000000000"],
      ["no dashes", PID.replace(/-/g, "")],
      ["braces", `{${PID}}`],
      ["an MRN", "204817"],
      ["a number", 204817],
      ["null", null],
      ["an empty string", ""],
      ["a path", "../hospital/staff"],
      ["a list", [PID]],
    ])("refuses %s before upstream, 422", async (_, patient_id) => {
      await session();
      const res = await POST(
        post(JSON.stringify({ ...ASK, patient_id })),
        ctx("queries"),
      );
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ code: "validation_failed" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("refuses a body core wouldn't take: an extra key, a patient name, bad JSON", async () => {
      await session();
      for (const body of [
        JSON.stringify({ ...ASK, mrn: "204817" }),
        JSON.stringify({ ...ASK, patient: { id: PID } }),
        JSON.stringify({
          ...ASK,
          patient_data: { ...ASK.patient_data, full_name: "Maryam Abdullahi" },
        }),
        JSON.stringify({ ...ASK, urgency: "now" }),
        "{}",
        "not json",
        "",
      ]) {
        const res = await POST(post(body), ctx("queries"));
        expect(res.status).toBe(422);
        expect(await res.json()).toEqual({ code: "validation_failed" });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps core's 404 to its code: the same answer for every patient", async () => {
      await session();
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { code: "not_found", detail: `patient ${PID} is excluded` },
          { status: 404 },
        ),
      );
      const res = await POST(
        post(JSON.stringify({ ...ASK, patient_id: PID })),
        ctx("queries"),
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code: "not_found" });
    });
  });

  it("forwards a valid Idempotency-Key and drops a bad one", async () => {
    await session();
    fetchMock.mockResolvedValue(Response.json({}, { status: 202 }));
    await POST(
      post(JSON.stringify(ASK), "http://demo.test", {
        "Idempotency-Key": "k-1",
      }),
      ctx("queries"),
    );
    expect(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers,
    ).toMatchObject({ "Idempotency-Key": "k-1" });
    await POST(
      post(JSON.stringify(ASK), "http://demo.test", {
        "Idempotency-Key": "bad key!",
      }),
      ctx("queries"),
    );
    expect(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers,
    ).not.toHaveProperty("Idempotency-Key");
  });

  it.each([
    [["admin", "users"]],
    [["queries", "..", "admin", "users"]],
    [["queries", ""]],
    [["auth", "login"]],
    [["queries", "../admin/users"]],
    [["queries", "a\\b"]],
    [["queries", "%2e"]],
  ])("refuses %j", async (path) => {
    await session();
    const res = await GET(get(), ctx(...path));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the session ended when there isn't one", async () => {
    const res = await GET(get(), ctx("queries", "q1"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: "session_expired" });
  });

  it("refuses anyone but a clinician, without calling the API", async () => {
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles: ["admin"] },
      steps: [],
    });
    for (const res of [
      await GET(get(), ctx("queries", "q1")),
      await POST(post("{}"), ctx("queries")),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ code: "forbidden" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a clinician who hasn't finished first sign-in", async () => {
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: TEST_USER,
      steps: ["terms"],
    });
    const res = await GET(get(), ctx("queries", "q1"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: "forbidden" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears the session when the API rejects the token", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "token_expired" }, { status: 401 }),
    );
    const res = await GET(get(), ctx("queries", "q1"));
    expect(await res.json()).toEqual({ code: "session_expired" });
    expect(jar.values.get(SESSION_COOKIE)).toBeUndefined();
  });

  it("keeps the session on 409 hospital_not_active (core 1.47.0), passing only the code", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          code: "hospital_not_active",
          title: "Hospital not active",
          detail: "upstream words never echoed",
        },
        { status: 409 },
      ),
    );
    const res = await POST(post(JSON.stringify(ASK)), ctx("queries"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "hospital_not_active" });
    expect(jar.values.get(SESSION_COOKIE)).toBeDefined();
  });

  it("refreshes a token close to expiry with core's refresh token, and rotates it", async () => {
    await session(60_000);
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          access_token: "tok2",
          refresh_token: "rtok2",
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(Response.json({}));
    await GET(get(), ctx("queries", "q1"));
    const [rurl, rinit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(rurl).toBe("http://api.test/api/v1/auth/refresh");
    expect(JSON.parse(String(rinit.body))).toEqual({ refresh_token: "rtok" });
    expect(new Headers(rinit.headers).get("Authorization")).toBeNull();
    expect((await readSession())?.refreshToken).toBe("rtok2");
    expect(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers,
    ).toMatchObject({
      Authorization: "Bearer tok2",
    });
    expect((await readSession())?.token).toBe("tok2");
  });

  it("guards writes and their size", async () => {
    await session();
    expect(
      (await POST(post("{}", "https://evil.test"), ctx("queries"))).status,
    ).toBe(403);
    expect(
      (await POST(post("x".repeat(64 * 1024 + 1)), ctx("queries"))).status,
    ).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the API being down", async () => {
    await session();
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await GET(get(), ctx("queries", "q1"));
    expect(res.status).toBe(503);
  });

  it("forwards a normal nested path", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json({}));
    const res = await GET(get(), ctx("queries", "q-1", "result"));
    expect(res.status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://api.test/api/v1/queries/q-1/result",
    );
  });

  it("never echoes upstream error text", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: "validation_failed", detail: "secret detail" },
        { status: 422 },
      ),
    );
    const res = await GET(get(), ctx("queries", "q1"));
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ code: "validation_failed" });
    expect(text).not.toContain("secret detail");
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    fetchMock.mockResolvedValueOnce(
      new Response("<html>boom</html>", {
        status: 500,
        headers: { "Content-Type": "text/html" },
      }),
    );
    const bad = await GET(get(), ctx("queries", "q1"));
    expect(bad.status).toBe(500);
    expect(await bad.json()).toEqual({ code: "error" });
  });

  it("keeps the old token when the refresh fails", async () => {
    await session(60_000);
    fetchMock
      .mockResolvedValueOnce(Response.json({}, { status: 500 }))
      .mockResolvedValueOnce(Response.json({}));
    await GET(get(), ctx("queries", "q1"));
    expect(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers,
    ).toMatchObject({ Authorization: "Bearer tok" });
    // The same token pair is kept (the cookie is rewritten only to move the
    // idle clock).
    expect(await readSession()).toMatchObject({
      token: "tok",
      refreshToken: "rtok",
    });
  });

  it("ignores a malformed refresh reply", async () => {
    await session(60_000);
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ access_token: "t2", expires_in: 900 }), // no refresh_token
      )
      .mockResolvedValueOnce(Response.json({}));
    await GET(get(), ctx("queries", "q1"));
    expect(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers,
    ).toMatchObject({ Authorization: "Bearer tok" });
    // The same token pair is kept (the cookie is rewritten only to move the
    // idle clock).
    expect(await readSession()).toMatchObject({
      token: "tok",
      refreshToken: "rtok",
    });
  });

  it("409 (rotated elsewhere): keeps the current token and session", async () => {
    await session(60_000);
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ code: "conflict" }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json({}));
    const res = await GET(get(), ctx("queries", "q1"));
    expect(res.status).toBe(200);
    expect(
      (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers,
    ).toMatchObject({ Authorization: "Bearer tok" });
    // The same token pair is kept (the cookie is rewritten only to move the
    // idle clock).
    expect(await readSession()).toMatchObject({
      token: "tok",
      refreshToken: "rtok",
    });
  });

  it("a session sealed before refresh tokens never calls refresh", async () => {
    await writeSession({
      token: "tok",
      refreshToken: null,
      expiresAt: Date.now() + 60_000,
      user: TEST_USER,
      steps: [],
    });
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await GET(get(), ctx("queries", "q1"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("SESSION_REFRESH_WITHIN_S widens the refresh window", async () => {
    vi.stubEnv("SESSION_REFRESH_WITHIN_S", "540");
    await session(8 * 60_000);
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          access_token: "t3",
          refresh_token: "r3",
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(Response.json({}));
    await GET(get(), ctx("queries", "q1"));
    expect((fetchMock.mock.calls[0] as [string])[0]).toMatch(
      /\/auth\/refresh$/,
    );
  });

  it("refreshes once for concurrent requests", async () => {
    await session(60_000);
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/auth/refresh")
        ? Response.json({
            access_token: "t2",
            refresh_token: "r2",
            expires_in: 900,
          })
        : Response.json({}),
    );
    await Promise.all([
      GET(get(), ctx("queries", "q1")),
      GET(get(), ctx("queries", "q2")),
    ]);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.filter(([u]) => u.endsWith("/auth/refresh"))).toHaveLength(1);
    const fwd = calls.filter(([u]) => !u.endsWith("/auth/refresh"));
    expect(fwd).toHaveLength(2);
    for (const [, init] of fwd)
      expect(init.headers).toMatchObject({ Authorization: "Bearer t2" });
  });
});

describe("corrections and feedback routes", () => {
  it.each([
    ["GET", ["corrections"]],
    ["GET", ["corrections", "mine"]],
    ["GET", ["corrections", "reviewed"]],
    ["GET", ["feedback", "stats", "mine"]],
    ["POST", ["corrections", "c-1", "approve"]],
    ["POST", ["corrections", "c-1", "reject"]],
    ["POST", ["corrections", "c-1", "withdraw"]],
    ["POST", ["feedback"]],
  ])("forwards %s %j", async (method, path) => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json({}));
    const res =
      method === "GET"
        ? await GET(get(), ctx(...path))
        : await POST(post("{}"), ctx(...path));
    expect(res.status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      `http://api.test/api/v1/${path.join("/")}`,
    );
  });

  it.each([
    ["GET", ["corrections", "c-1"]],
    ["GET", ["corrections", "c-1", "approve"]],
    ["POST", ["corrections"]],
    ["POST", ["corrections", "c-1"]],
    ["POST", ["corrections", "c-1", "delete"]],
    ["POST", ["corrections", "c-1", "approve", "x"]],
    ["GET", ["feedback"]],
    ["GET", ["feedback", "stats", "all"]],
    ["POST", ["feedback", "stats", "mine"]],
    ["POST", ["corrections", "c.1", "approve"]],
  ])("refuses %s %j without calling the API", async (method, path) => {
    await session();
    const res =
      method === "GET"
        ? await GET(get(), ctx(...path))
        : await POST(post("{}"), ctx(...path));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the waiting filter through", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json([]));
    await GET(
      get("http://demo.test/api/v1/corrections?status=pending"),
      ctx("corrections"),
    );
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://api.test/api/v1/corrections?status=pending",
    );
  });

  it("forwards a decision's idempotency key and keeps only the refusal code", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: "self_approval", detail: "user 42 submitted it" },
        { status: 403 },
      ),
    );
    const res = await POST(
      post("{}", "http://demo.test", { "Idempotency-Key": "k-9" }),
      ctx("corrections", "c-1", "approve"),
    );
    expect(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers,
    ).toMatchObject({ "Idempotency-Key": "k-9" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: "self_approval" });
  });

  it("refuses a decision from another site", async () => {
    await session();
    const res = await POST(
      post("{}", "https://evil.test"),
      ctx("corrections", "c-1", "approve"),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("hospital admin routes", () => {
  const as = (roles: Role[], mfaEnabled = true) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles, mfaEnabled },
      steps: [],
    });
  const send = (
    method: string,
    body?: string,
    origin = "http://demo.test",
    extra: Record<string, string> = {},
  ) =>
    new Request("http://demo.test/api/v1/hospital", {
      method,
      headers: {
        host: "demo.test",
        origin,
        ...(body ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body,
    });
  const CODE = JSON.stringify({ mfa_code: "123456" });
  const run = (method: string, path: string[]) => {
    const c = ctx("hospital", ...path);
    if (method === "GET") return GET(get(), c);
    if (method === "POST") return POST(send("POST", "{}"), c);
    if (method === "PATCH") return PATCH(send("PATCH", "{}"), c);
    return DELETE(send("DELETE", CODE), c);
  };

  it.each([
    ["GET", ["staff"]],
    ["GET", ["settings"]],
    ["GET", ["usage"]],
    ["GET", ["activity"]],
    ["GET", ["review-oversight"]],
    ["GET", ["corrections", "c-1", "eligible-reviewers"]],
    ["POST", ["staff", "invites"]],
    ["POST", ["staff", "s-1", "deactivate"]],
    ["POST", ["staff", "s-1", "reactivate"]],
    ["POST", ["staff", "s-1", "password-reset"]],
    ["POST", ["staff", "s-1", "reset-mfa"]],
    ["POST", ["staff", "s-1", "remind"]],
    ["POST", ["staff", "s-1", "resend-invite"]],
    ["POST", ["corrections", "c-1", "remind"]],
    ["POST", ["corrections", "c-1", "assign"]],
    ["PATCH", ["staff", "s-1"]],
    ["PATCH", ["settings"]],
    ["POST", ["settings", "interactive", "off"]],
    ["POST", ["settings", "notes-input", "off"]],
    ["DELETE", ["staff", "s-1"]],
  ])("forwards %s %j for a hospital admin", async (method, path) => {
    await as(["hospital_admin"]);
    fetchMock.mockResolvedValueOnce(Response.json({}));
    const res = await run(method, path);
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://api.test/api/v1/hospital/${path.join("/")}`);
    expect(init.method).toBe(method);
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok" });
  });

  it.each([
    ["GET", []],
    ["GET", ["staff", "s-1"]],
    ["GET", ["staff", "invites"]],
    ["POST", ["staff"]],
    ["POST", ["staff", "s-1"]],
    ["POST", ["staff", "s-1", "delete"]],
    ["POST", ["staff", "invites", "deactivate"]],
    ["PATCH", ["staff"]],
    ["PATCH", ["staff", "invites"]],
    ["PATCH", ["staff", "s-1", "deactivate"]],
    ["DELETE", ["staff"]],
    ["DELETE", ["staff", "invites"]],
    ["DELETE", ["staff", "s-1", "deactivate"]],
    ["DELETE", ["settings"]],
    ["DELETE", ["corrections", "c-1", "assign"]],
    ["POST", ["settings"]],
    ["GET", ["settings", "x"]],
    // Only switching off: never on, never another verb or setting.
    ["GET", ["settings", "interactive", "off"]],
    ["PATCH", ["settings", "interactive", "off"]],
    ["DELETE", ["settings", "interactive", "off"]],
    ["POST", ["settings", "interactive", "on"]],
    ["POST", ["settings", "interactive"]],
    ["POST", ["settings", "x", "off"]],
    ["POST", ["alert-settings", "interactive", "off"]],
    ["POST", ["settings", "interactive", "off", "x"]],
    ["GET", ["settings", "notes-input", "off"]],
    ["POST", ["settings", "notes-input", "on"]],
    ["POST", ["settings", "notes-input"]],
    ["DELETE", ["settings", "notes-input", "off"]],
    ["POST", ["settings", "notes_input", "off"]],
    ["PATCH", ["usage"]],
    ["POST", ["activity"]],
    ["GET", ["usage", "x"]],
    ["GET", ["corrections"]],
    ["GET", ["corrections", "c-1"]],
    ["GET", ["corrections", "c-1", "assign"]],
    ["POST", ["corrections", "c-1", "eligible-reviewers"]],
    ["POST", ["corrections", "c-1", "approve"]],
    ["POST", ["staff", "s-1", "deactivate", "x"]],
    ["GET", ["users"]],
    ["POST", ["staff", "s.1", "deactivate"]],
    ["PATCH", ["staff", ".."]],
    ["DELETE", ["staff", "s%2F1"]],
    ["DELETE", ["staff", "s/1"]],
    ["DELETE", ["staff", ""]],
    ["GET", ["staff", "..", "..", "users"]],
  ])("refuses %s %j without calling the API", async (method, path) => {
    await as(["hospital_admin"]);
    const res = await run(method, path);
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a remove's DELETE with its code in the body, and core's 204", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res = await DELETE(
      send("DELETE", CODE),
      ctx("hospital", "staff", "s-1"),
    );
    expect(res.status).toBe(204);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(CODE);
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("forwards an assignment's body, and core's 204", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const body = JSON.stringify({ staff_id: null });
    const res = await POST(
      send("POST", body),
      ctx("hospital", "corrections", "c-1", "assign"),
    );
    expect(res.status).toBe(204);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/hospital/corrections/c-1/assign");
    expect(init.body).toBe(body);
  });

  it.each([
    [503, "no_delivery"],
    [424, "not_delivered"],
    [501, "not_implemented"],
    [429, "rate_limited"],
  ])("passes core's %i %s through as its code only", async (status, code) => {
    await as(["hospital_admin"]);
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code, detail: "smtp relay down at mail.internal" },
        { status },
      ),
    );
    const res = await POST(
      send("POST", CODE),
      ctx("hospital", "staff", "s-1", "password-reset"),
    );
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code });
  });

  it("refuses PATCH and DELETE on clinical routes", async () => {
    await session();
    for (const res of [
      await PATCH(send("PATCH", "{}"), ctx("queries", "q1")),
      await PATCH(send("PATCH", "{}"), ctx("feedback")),
      await DELETE(send("DELETE"), ctx("queries", "q1")),
      await DELETE(send("DELETE"), ctx("corrections", "c-1", "approve")),
    ])
      expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never lets HEAD or another method into a write", async () => {
    await as(["clinician", "hospital_admin"]);
    const head = (path: string[]) =>
      GET(
        new Request("http://demo.test/api/v1/x", {
          method: "HEAD",
          headers: { host: "demo.test", origin: "http://demo.test" },
        }),
        ctx(...path),
      );
    for (const res of [
      await head(["corrections", "c-1", "approve"]),
      await head(["feedback"]),
      await head(["queries"]),
      await head(["hospital", "staff", "s-1"]),
      await head(["hospital", "staff", "s-1", "deactivate"]),
      await head(["hospital", "staff"]),
      await POST(send("PUT", "{}"), ctx("hospital", "staff", "s-1")),
      await POST(send("PUT", "{}"), ctx("queries")),
    ])
      expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses clinical calls for an admin-only session, without calling the API", async () => {
    await as(["hospital_admin"]);
    for (const res of [
      await GET(get(), ctx("queries", "q1")),
      await GET(get(), ctx("corrections")),
      await GET(get(), ctx("readyz")),
      await POST(post("{}"), ctx("feedback")),
      await POST(post("{}"), ctx("corrections", "c-1", "approve")),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ code: "forbidden" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses hospital calls for a clinician or a platform account", async () => {
    for (const roles of [
      ["clinician"],
      ["admin"],
      ["auditor"],
      ["auditor", "hospital_admin"],
      ["admin", "clinician", "hospital_admin"],
      [],
    ] as Role[][]) {
      await as(roles);
      for (const res of [
        await GET(get(), ctx("hospital", "staff")),
        await DELETE(send("DELETE", CODE), ctx("hospital", "staff", "s-1")),
        // Switching follow-up questions off is a hospital admin's alone.
        await POST(
          send("POST", "{}"),
          ctx("hospital", "settings", "interactive", "off"),
        ),
        // So is turning "Paste your clinical notes" off.
        await POST(
          send("POST", "{}"),
          ctx("hospital", "settings", "notes-input", "off"),
        ),
      ]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ code: "forbidden" });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses admin calls for an admin without two-step, without calling the API", async () => {
    for (const roles of [
      ["hospital_admin"],
      ["clinician", "hospital_admin"],
    ] as Role[][]) {
      await as(roles, false);
      for (const res of [
        await GET(get(), ctx("hospital", "staff")),
        await PATCH(send("PATCH", "{}"), ctx("hospital", "settings")),
        await DELETE(send("DELETE", CODE), ctx("hospital", "staff", "s-1")),
      ]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ code: "mfa_required" });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a clinician without two-step as forbidden, not as needing two-step", async () => {
    await as(["clinician"], false);
    for (const res of [
      await GET(get(), ctx("hospital", "staff")),
      await DELETE(send("DELETE", CODE), ctx("hospital", "staff", "s-1")),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ code: "forbidden" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a query string only on reads", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 204 }),
    );
    const write = (method: string, body: string) =>
      new Request("http://demo.test/api/v1/hospital/staff/s-1?x=1&y=2", {
        method,
        headers: {
          host: "demo.test",
          origin: "http://demo.test",
          "content-type": "application/json",
        },
        body,
      });
    await DELETE(write("DELETE", CODE), ctx("hospital", "staff", "s-1"));
    await PATCH(write("PATCH", "{}"), ctx("hospital", "staff", "s-1"));
    await POST(
      write("POST", "{}"),
      ctx("hospital", "staff", "s-1", "deactivate"),
    );
    for (const [url] of fetchMock.mock.calls as [string][])
      expect(url).not.toContain("?");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refuses a platform account the same way whether or not two-step is on", async () => {
    await as(["admin", "hospital_admin"], false);
    const res = await GET(get(), ctx("hospital", "staff"));
    expect(await res.json()).toEqual({ code: "forbidden" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets a medical director use both sides", async () => {
    await as(["clinician", "hospital_admin"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    expect((await GET(get(), ctx("hospital", "staff"))).status).toBe(200);
    expect((await GET(get(), ctx("queries", "q1"))).status).toBe(200);
  });

  it("keeps clinical calls for a clinician without two-step", async () => {
    await as(["clinician"], false);
    fetchMock.mockImplementation(async () => Response.json({}));
    expect((await GET(get(), ctx("queries", "q1"))).status).toBe(200);
  });

  it("refuses an admin who owes first sign-in steps", async () => {
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles: ["hospital_admin"] },
      steps: ["mfa"],
    });
    expect((await GET(get(), ctx("hospital", "staff"))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the session ended when there isn't one", async () => {
    const res = await DELETE(
      send("DELETE", CODE),
      ctx("hospital", "staff", "s-1"),
    );
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("guards writes from other sites", async () => {
    await as(["hospital_admin"]);
    for (const res of [
      await DELETE(
        send("DELETE", CODE, "https://evil.test"),
        ctx("hospital", "staff", "s-1"),
      ),
      await PATCH(
        send("PATCH", "{}", "https://evil.test"),
        ctx("hospital", "settings"),
      ),
      await POST(
        send("POST", "{}", "https://evil.test"),
        ctx("hospital", "staff", "invites"),
      ),
      await PATCH(
        new Request("http://demo.test/api/v1/hospital", {
          method: "PATCH",
          headers: { host: "demo.test" },
          body: "{}",
        }),
        ctx("hospital", "settings"),
      ),
    ])
      expect(res.status).toBe(403);
    expect(
      (
        await PATCH(
          send("PATCH", "x".repeat(64 * 1024 + 1)),
          ctx("hospital", "settings"),
        )
      ).status,
    ).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the remove code body and the key, and passes the filters through", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 204 }),
    );
    const res = await DELETE(
      send("DELETE", JSON.stringify({ backup_code: "ABCD-1234" }), undefined, {
        "Idempotency-Key": "k-7",
      }),
      ctx("hospital", "staff", "s-1"),
    );
    expect(res.status).toBe(204);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ backup_code: "ABCD-1234" }));
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      "Idempotency-Key": "k-7",
    });
    fetchMock.mockImplementation(async () => Response.json({ events: [] }));
    await GET(
      get(
        "http://demo.test/api/v1/hospital/activity?type=security&flagged=true",
      ),
      ctx("hospital", "activity"),
    );
    const [url, getInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(
      "http://api.test/api/v1/hospital/activity?type=security&flagged=true",
    );
    expect(getInit.body).toBeUndefined();
  });

  it.each([
    [403, "mfa_required"],
    [403, "mfa_invalid"],
    [429, "mfa_locked"],
    [409, "last_admin"],
    [403, "self_change"],
  ])("keeps only the refusal code: %i %s", async (status, code) => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () =>
      Response.json(
        { code, detail: "user 7 is the only admin", attempts: 2 },
        { status },
      ),
    );
    const res = await run("DELETE", ["staff", "s-1"]);
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ code });
    expect(text).not.toContain("user 7");
  });
});

describe("patient alert and notification settings routes", () => {
  const as = (roles: Role[]) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles },
      steps: [],
    });
  const write = (
    method: string,
    body?: string,
    origin = "http://demo.test",
    extra: Record<string, string> = {},
  ) =>
    new Request("http://demo.test/api/v1/alerts?x=1", {
      method,
      headers: {
        host: "demo.test",
        origin,
        ...(body ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      body,
    });
  const handlers = { GET, POST, PATCH, DELETE } as const;
  const send = (method: string, path: string[]) =>
    handlers[method as keyof typeof handlers](
      method === "GET"
        ? get()
        : write(method, method === "DELETE" ? undefined : "{}"),
      ctx(...path),
    );

  it.each([
    ["GET", ["alerts"]],
    ["GET", ["alerts", "unread-count"]],
    ["GET", ["me", "notification-settings"]],
    ["POST", ["alerts", "al-1", "acknowledge"]],
    ["POST", ["alerts", "al-1", "dismiss"]],
    ["PATCH", ["me", "notification-settings"]],
  ])("forwards %s %j for a clinician", async (method, path) => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json({}));
    const res = await send(method, path);
    expect(res.status).toBe(200);
    // Writes never forward a query string.
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      `http://api.test/api/v1/${path.join("/")}`,
    );
  });

  it.each([
    ["GET", ["alerts", "al-1"]],
    ["GET", ["alerts", "al-1", "acknowledge"]],
    ["POST", ["alerts"]],
    ["POST", ["alerts", "al-1"]],
    ["POST", ["alerts", "al-1", "delete"]],
    ["POST", ["alerts", "unread-count", "acknowledge"]],
    ["POST", ["alerts", "al-1", "dismiss", "x"]],
    ["POST", ["alerts", "al.1", "acknowledge"]],
    ["PATCH", ["alerts", "al-1"]],
    ["DELETE", ["alerts", "al-1"]],
    ["GET", ["me"]],
    ["GET", ["me", "profile"]],
    ["POST", ["me", "notification-settings"]],
    ["DELETE", ["me", "notification-settings"]],
  ])("refuses %s %j without calling the API", async (method, path) => {
    await session();
    const res = await send(method, path);
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an admin-only or platform session, without calling the API", async () => {
    for (const roles of [
      ["hospital_admin"],
      ["admin"],
      ["auditor"],
    ] as Role[][]) {
      await as(roles);
      for (const [method, path] of [
        ["GET", ["alerts"]],
        ["GET", ["alerts", "unread-count"]],
        ["POST", ["alerts", "al-1", "acknowledge"]],
        ["PATCH", ["me", "notification-settings"]],
      ] as [string, string[]][])
        expect((await send(method, path)).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets a medical director use them", async () => {
    await as(["clinician", "hospital_admin"]);
    fetchMock.mockResolvedValueOnce(Response.json({ count: 2 }));
    expect((await send("GET", ["alerts", "unread-count"])).status).toBe(200);
  });

  it("refuses a clinician who still owes first sign-in steps, without calling the API", async () => {
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: TEST_USER,
      steps: ["terms"],
    });
    for (const [method, path] of [
      ["GET", ["alerts"]],
      ["GET", ["me", "notification-settings"]],
      ["POST", ["alerts", "al-1", "dismiss"]],
      ["PATCH", ["me", "notification-settings"]],
    ] as [string, string[]][])
      expect((await send(method, path)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes an alert's body through untouched, record link included", async () => {
    await session();
    const page = {
      alerts: [{ id: "al-1", emr_link: "https://record.example/p/1" }],
      next_cursor: null,
      sources: [],
    };
    fetchMock.mockResolvedValueOnce(Response.json(page));
    const res = await send("GET", ["alerts"]);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(page);
  });

  it("guards the writes from other sites and forwards the idempotency key", async () => {
    await session();
    expect(
      (
        await POST(
          write("POST", "{}", "http://evil.test"),
          ctx("alerts", "al-1", "acknowledge"),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await PATCH(
          write("PATCH", "{}", "http://evil.test"),
          ctx("me", "notification-settings"),
        )
      ).status,
    ).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await POST(
      write("POST", "{}", "http://demo.test", { "idempotency-key": "k-1" }),
      ctx("alerts", "al-1", "acknowledge"),
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/alerts/al-1/acknowledge");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "k-1",
    );
  });

  it("passes the list filters through", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json({ alerts: [], next_cursor: null, sources: [] }),
    );
    await GET(
      get(
        "http://demo.test/api/v1/alerts?status=new&severity=critical&cursor=20",
      ),
      ctx("alerts"),
    );
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://api.test/api/v1/alerts?status=new&severity=critical&cursor=20",
    );
  });

  it("keeps only who and when from a 409 already_handled (Review Focus 1)", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          code: "already_handled",
          status: "dismissed",
          handled_by: {
            display_name: "Nurse Bello",
            id: "u-9",
            email: "nurse.bello@hospital.example",
          },
          handled_at: "2026-10-17T08:59:00.000Z",
          patient: { full_name: "Someone Else" },
          detail: "upstream text",
        },
        { status: 409 },
      ),
    );
    const res = await POST(
      write("POST", "{}"),
      ctx("alerts", "al-1", "dismiss"),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      code: "already_handled",
      status: "dismissed",
      handled_by: { display_name: "Nurse Bello" },
      handled_at: "2026-10-17T08:59:00.000Z",
    });
  });

  it("drops a malformed who-and-when, and keeps only the code for any other 409", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          code: "already_handled",
          status: "weird",
          handled_by: { display_name: 42 },
          handled_at: "not a date",
        },
        { status: 409 },
      ),
    );
    const odd = await POST(
      write("POST", "{}"),
      ctx("alerts", "al-1", "acknowledge"),
    );
    expect(await odd.json()).toEqual({
      code: "already_handled",
      status: "handled",
      handled_by: null,
      handled_at: null,
    });
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: "already_decided", handled_by: { display_name: "X" } },
        { status: 409 },
      ),
    );
    const other = await POST(post("{}"), ctx("corrections", "c-1", "approve"));
    expect(await other.json()).toEqual({ code: "already_decided" });
  });
});

describe("patient matches and exclusions (core 1.21.0)", () => {
  const as = (roles: Role[], mfaEnabled = true) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles, mfaEnabled },
      steps: [],
    });
  const post = (path: string, body: string) =>
    new Request(`http://demo.test/api/v1/hospital/${path}`, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin: "http://demo.test",
        "content-type": "application/json",
        "Idempotency-Key": "k-1",
      },
      body,
    });
  const CONFIRM = JSON.stringify({ keep: "a", mfa_code: "123456" });
  const EXCLUDE = JSON.stringify({
    mrn: "SYN-1",
    reason: "objection",
    backup_code: "aaaa-bbbb",
  });

  it("forwards the list, a decision and an exclusion for a hospital admin, code in the body", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    const results = [
      await GET(get(), ctx("hospital", "patient-matches")),
      await POST(
        post("patient-matches/m-1/confirm", CONFIRM),
        ctx("hospital", "patient-matches", "m-1", "confirm"),
      ),
      await POST(
        post("patient-matches/m-1/reject", CONFIRM),
        ctx("hospital", "patient-matches", "m-1", "reject"),
      ),
      await POST(
        post("patient-exclusions", EXCLUDE),
        ctx("hospital", "patient-exclusions"),
      ),
    ];
    for (const r of results) expect(r.status).toBe(200);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([u, i]) => [i.method, u])).toEqual([
      ["GET", "http://api.test/api/v1/hospital/patient-matches"],
      ["POST", "http://api.test/api/v1/hospital/patient-matches/m-1/confirm"],
      ["POST", "http://api.test/api/v1/hospital/patient-matches/m-1/reject"],
      ["POST", "http://api.test/api/v1/hospital/patient-exclusions"],
    ]);
    expect(calls[1]![1].body).toBe(CONFIRM);
    expect(calls[3]![1].body).toBe(EXCLUDE);
    expect(calls[3]![1].headers).toMatchObject({
      Authorization: "Bearer tok",
      "Idempotency-Key": "k-1",
    });
  });

  it("refuses a clinician, a platform account and an admin without two-step", async () => {
    for (const [roles, mfa, code] of [
      [["clinician"], true, "forbidden"],
      [["auditor"], true, "forbidden"],
      [["hospital_admin"], false, "mfa_required"],
    ] as [Role[], boolean, string][]) {
      await as(roles, mfa);
      for (const res of [
        await GET(get(), ctx("hospital", "patient-matches")),
        await POST(
          post("patient-exclusions", EXCLUDE),
          ctx("hospital", "patient-exclusions"),
        ),
      ]) {
        expect(res.status, roles.join()).toBe(403);
        expect(await res.json()).toEqual({ code });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", ["patient-matches"]],
    ["GET", ["patient-matches", "m-1"]],
    ["GET", ["patient-matches", "m-1", "confirm"]],
    ["POST", ["patient-matches", "m-1"]],
    ["POST", ["patient-matches", "m-1", "merge"]],
    ["POST", ["patient-matches", "m-1", "confirm", "x"]],
    ["DELETE", ["patient-matches", "m-1"]],
    ["PATCH", ["patient-matches", "m-1", "confirm"]],
    ["GET", ["patient-exclusions"]],
    ["POST", ["patient-exclusions", "p-1"]],
    ["DELETE", ["patient-exclusions"]],
  ])(
    "refuses %s %j with 404, without calling the API",
    async (method, path) => {
      await as(["hospital_admin"]);
      const c = ctx("hospital", ...path);
      const req = post(path.join("/"), "{}");
      const res =
        method === "GET"
          ? await GET(get(), c)
          : method === "DELETE"
            ? await DELETE(new Request(req, { method: "DELETE" }), c)
            : method === "PATCH"
              ? await PATCH(new Request(req, { method: "PATCH" }), c)
              : await POST(req, c);
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("alert settings and the alerts sent_to filter (Plan 13)", () => {
  const as = (roles: Role[], mfaEnabled = true) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles, mfaEnabled },
      steps: [],
    });
  const write = (method: string, body?: string) =>
    new Request("http://demo.test/api/v1/hospital/alert-settings", {
      method,
      headers: {
        host: "demo.test",
        origin: "http://demo.test",
        "content-type": "application/json",
        "Idempotency-Key": "k-1",
      },
      body,
    });
  const PATCH_BODY = JSON.stringify({ version: 2, units: { covered: [] } });

  it("passes GET and PATCH hospital/alert-settings for a hospital admin with two-step", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () => Response.json({ version: 2 }));
    const read = await GET(get(), ctx("hospital", "alert-settings"));
    expect(read.status).toBe(200);
    const saved = await PATCH(
      write("PATCH", PATCH_BODY),
      ctx("hospital", "alert-settings"),
    );
    expect(saved.status).toBe(200);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([u, i]) => [i.method, u])).toEqual([
      ["GET", "http://api.test/api/v1/hospital/alert-settings"],
      ["PATCH", "http://api.test/api/v1/hospital/alert-settings"],
    ]);
    expect(calls[1]![1].body).toBe(PATCH_BODY);
    expect(calls[1]![1].headers).toMatchObject({
      Authorization: "Bearer tok",
      "Idempotency-Key": "k-1",
    });
    // No two-step code is asked for (D8): the body passes as it is.
    expect(JSON.parse(calls[1]![1].body as string)).not.toHaveProperty(
      "mfa_code",
    );
  });

  it("lets a medical director with two-step save them too", async () => {
    await as(["clinician", "hospital_admin"]);
    fetchMock.mockResolvedValueOnce(Response.json({}));
    const res = await PATCH(
      write("PATCH", PATCH_BODY),
      ctx("hospital", "alert-settings"),
    );
    expect(res.status).toBe(200);
  });

  it("refuses a clinician, a platform account and an admin without two-step", async () => {
    for (const [roles, mfa, code] of [
      [["clinician"], true, "forbidden"],
      [["admin"], true, "forbidden"],
      [["auditor"], true, "forbidden"],
      [["hospital_admin"], false, "mfa_required"],
    ] as [Role[], boolean, string][]) {
      await as(roles, mfa);
      for (const res of [
        await GET(get(), ctx("hospital", "alert-settings")),
        await PATCH(
          write("PATCH", PATCH_BODY),
          ctx("hospital", "alert-settings"),
        ),
      ]) {
        expect(res.status, roles.join()).toBe(403);
        expect(await res.json()).toEqual({ code });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses any other shape with 404, without calling the API", async () => {
    await as(["hospital_admin"]);
    for (const res of [
      await GET(get(), ctx("hospital", "alert-settings", "x")),
      await PATCH(
        write("PATCH", PATCH_BODY),
        ctx("hospital", "alert-settings", "x"),
      ),
      await POST(write("PUT", PATCH_BODY), ctx("hospital", "alert-settings")),
      await POST(write("POST", PATCH_BODY), ctx("hospital", "alert-settings")),
      await DELETE(write("DELETE"), ctx("hospital", "alert-settings")),
    ])
      expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes sent_to=you and sent_to=queue on the alerts list", async () => {
    await session();
    fetchMock.mockImplementation(async () =>
      Response.json({ alerts: [], next_cursor: null, sources: [] }),
    );
    for (const v of ["you", "queue"]) {
      const res = await GET(
        get(`http://demo.test/api/v1/alerts?status=new&sent_to=${v}`),
        ctx("alerts"),
      );
      expect(res.status).toBe(200);
    }
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      "http://api.test/api/v1/alerts?status=new&sent_to=you",
      "http://api.test/api/v1/alerts?status=new&sent_to=queue",
    ]);
  });

  it("refuses any other sent_to with 400 invalid, without calling the API", async () => {
    await session();
    for (const q of [
      "sent_to=other",
      "sent_to=",
      "sent_to=YOU",
      "sent_to=you&sent_to=queue",
    ]) {
      const res = await GET(
        get(`http://demo.test/api/v1/alerts?${q}`),
        ctx("alerts"),
      );
      expect(res.status, q).toBe(400);
      expect(await res.json()).toEqual({ code: "invalid" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("analysis routes", () => {
  const as = (roles: Role[], mfaEnabled = true) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles, mfaEnabled, features: { analysis: true } },
      steps: [],
    });
  const URL = "http://demo.test/api/v1/analysis";
  beforeEach(() => vi.stubEnv("ANALYSIS_SIGNED_OFF", "true"));

  it("the seven analysis shapes are accepted", async () => {
    await as(["clinician", "analyst"]);
    fetchMock.mockImplementation(async (url: unknown) =>
      Response.json(String(url).includes("/patients") ? LIST : {}),
    );
    const shapes = [
      ["filters"],
      ["prevalence"],
      ["affected"],
      ["co-occurring"],
      ["findings"],
      ["quality"],
      ["patients"],
    ];
    for (const rest of shapes) {
      const res = await GET(
        get(
          rest[0] === "patients"
            ? `${URL}/patients${PATIENTS_Q}`
            : `${URL}/${rest[0]}?period=month&start=2026-09-01`,
        ),
        ctx("analysis", ...rest),
      );
      expect([rest[0], res.status]).toEqual([rest[0], 200]);
    }
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(
      "http://api.test/api/v1/analysis/prevalence?period=month&start=2026-09-01",
    );
  });

  it("forwards one finished period and up to two filters (core 1.17.0)", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    for (const q of [
      "",
      "?period=week&start=2026-10-22",
      "?period=quarter&start=2026-07-01",
    ])
      expect(
        (await GET(get(`${URL}/filters${q}`), ctx("analysis", "filters")))
          .status,
      ).toBe(200);
    for (const q of [
      "?period=week&start=2026-10-15",
      "?period=month&start=2026-09-01&condition=e11&sex=female",
      "?period=quarter&start=2026-07-01&location=ward4&specialty=general_medicine",
      "?period=month&start=2026-09-01&age_band=80%2B&setting=admitted",
    ])
      expect(
        (await GET(get(`${URL}/affected${q}`), ctx("analysis", "affected")))
          .status,
      ).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it.each([
    // Not one finished calendar period: never a range (R41a).
    ["affected", "", "invalid_range"],
    ["affected", "?from=2026-09-01&to=2026-09-30", "invalid_range"],
    ["affected", "?period=month&start=2026-09-02", "invalid_range"],
    ["affected", "?period=week&start=2026-10-02", "invalid_range"],
    ["affected", "?period=quarter&start=2026-08-01", "invalid_range"],
    ["affected", "?period=month", "invalid_range"],
    ["filters", "?period=month", "invalid_range"],
    ["filters", "?start=2026-09-01", "invalid_range"],
    ["filters", "?period=month&start=2026-09-15", "invalid_range"],
    // Unknown keys, repeats and bad values.
    ["affected", "?period=year&start=2026-01-01", "validation_failed"],
    [
      "filters",
      "?period=month&start=2026-09-01&condition=e11",
      "validation_failed",
    ],
    ["affected", "?period=month&start=2026-09-01&ward=4", "validation_failed"],
    [
      "affected",
      "?period=month&start=2026-09-01&sex=female&sex=male",
      "validation_failed",
    ],
    [
      "affected",
      "?period=month&start=2026-09-01&condition=e%2F11",
      "validation_failed",
    ],
    [
      "affected",
      "?period=month&start=2026-09-01&specialty=General+medicine",
      "validation_failed",
    ],
    // At most two filters, and never a ward or clinic with a location type.
    [
      "affected",
      "?period=month&start=2026-09-01&sex=female&age_band=80%2B&condition=e11",
      "too_many_filters",
    ],
    [
      "affected",
      "?period=month&start=2026-09-01&location=ward4&setting=admitted",
      "validation_failed",
    ],
  ])("GET analysis/%s%s is 422 %s, before upstream", async (view, q, code) => {
    await as(["hospital_admin"]);
    const res = await GET(get(`${URL}/${view}${q}`), ctx("analysis", view));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [404, "not_found"],
    [503, "not_ready"],
    [429, "rate_limited"],
    [422, "too_many_filters"],
    [422, "invalid_range"],
  ])("core's %i %s comes back as its code only", async (status, code) => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () =>
      Response.json(
        { code, detail: "Fixed text", request_id: "r1" },
        { status },
      ),
    );
    const res = await GET(
      get(`${URL}/prevalence?period=month&start=2026-09-01`),
      ctx("analysis", "prevalence"),
    );
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code });
  });

  it("a view's reply is never cached", async () => {
    await as(["hospital_admin"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    const res = await GET(
      get(`${URL}/prevalence?period=month&start=2026-09-01`),
      ctx("analysis", "prevalence"),
    );
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("POST, `analysis/x` and `analysis/patients/1` are 404", async () => {
    await as(["clinician", "analyst"]);
    expect((await POST(post("{}"), ctx("analysis", "prevalence"))).status).toBe(
      404,
    );
    expect((await GET(get(`${URL}/x`), ctx("analysis", "x"))).status).toBe(404);
    expect(
      (await GET(get(`${URL}/patients/1`), ctx("analysis", "patients", "1")))
        .status,
    ).toBe(404);
    expect((await GET(get(URL), ctx("analysis"))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ANALYSIS_SIGNED_OFF unset gives 404 before upstream, even when the session says on (Review Focus 5)", async () => {
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "");
    await as(["clinician", "analyst"]);
    const res = await GET(get(`${URL}/filters`), ctx("analysis", "filters"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "not_found" });
    // Not even a missing session is reported first.
    jar.values.clear();
    expect(
      (await GET(get(`${URL}/filters`), ctx("analysis", "filters"))).status,
    ).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a clinician without analyst gets 403", async () => {
    await as(["clinician"]);
    const res = await GET(get(`${URL}/filters`), ctx("analysis", "filters"));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an analyst without two-step gets mfa_required", async () => {
    await as(["clinician", "analyst"], false);
    const res = await GET(get(`${URL}/filters`), ctx("analysis", "filters"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: "mfa_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("the de-identified list (core 1.19.0)", () => {
    const list = (search: string) =>
      GET(get(`${URL}/patients${search}`), ctx("analysis", "patients"));
    const base = {
      drill: KEY,
      level: "deidentified",
      period: "month",
      start: "2026-09-01",
    };
    const q = (over: Record<string, string | null> = {}) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries({ ...base, ...over }))
        if (v !== null) p.set(k, v);
      return `?${p}`;
    };

    it("forwards a valid query and sends back exactly the list, never cached", async () => {
      await as(["clinician", "analyst"]);
      fetchMock.mockResolvedValueOnce(Response.json(LIST));
      const res = await list(q({ condition: "e11", sex: "female" }));
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(await res.json()).toEqual(LIST);
      expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
        `http://api.test/api/v1/analysis/patients${q({ condition: "e11", sex: "female" })}`,
      );
    });

    it("checks the query before upstream, with core's codes", async () => {
      await as(["clinician", "analyst"]);
      const cases: [string, string][] = [
        [q({ level: null }), "level_not_supported"],
        [q({ drill: null }), "too_small"],
        [q({ drill: "short" }), "too_small"],
        [q({ drill: `${KEY}x` }), "too_small"],
        [q({ location: "ward_4" }), "too_small"],
        [q({ specialty: "cardiology" }), "too_small"],
        [q({ source: "main" }), "too_small"],
        [q({ period: null }), "invalid_range"],
        [q({ start: "2026-09-02" }), "invalid_range"],
        [`${q()}&from=2026-09-01`, "invalid_range"],
        [q({ sex: "unknown" }), "validation_failed"],
        [q({ extra: "1" }), "validation_failed"],
        [`${q()}&sex=female&sex=male`, "validation_failed"],
        [
          q({ condition: "e11", sex: "female", age_band: "40-64" }),
          "too_many_filters",
        ],
      ];
      for (const [search, code] of cases) {
        const res = await list(search);
        expect([search, res.status, await res.json()]).toEqual([
          search,
          422,
          { code },
        ]);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("a reply that isn't exactly the list is 502, with nothing of it", async () => {
      await as(["clinician", "analyst"]);
      const row = LIST.patients[0]!;
      for (const body of [
        { ...LIST, patients: [{ ...row, name: "Jo Patient" }] },
        { ...LIST, patients: [{ ...row, mrn: "MRN-1" }] },
        {
          ...LIST,
          patients: [
            { ...row, findings: [{ ...row.findings[0], source_label: "Lab" }] },
          ],
        },
        { ...LIST, patients: [{ ...row, pid: "12345" }] },
        { ...LIST, count: 3 },
        { ...LIST, level: "named" },
        { ...LIST, extra: 1 },
        { ...LIST, patients: Array.from({ length: 201 }, () => row) },
      ]) {
        fetchMock.mockResolvedValueOnce(Response.json(body));
        const res = await list(q());
        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ code: "bad_gateway" });
      }
    });

    it("core's refusals pass with their code only", async () => {
      await as(["clinician", "analyst"]);
      for (const [status, code] of [
        [429, "rate_limited"],
        [422, "too_small"],
        [404, "not_found"],
      ] as const) {
        fetchMock.mockResolvedValueOnce(
          Response.json({ code, detail: "P-7F3K2" }, { status }),
        );
        const res = await list(q());
        expect(res.status).toBe(status);
        expect(await res.json()).toEqual({ code });
      }
    });
  });
});

describe("clearance routes (Plan 11)", () => {
  const as = (roles: Role[] = ["hospital_admin"]) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: {
        ...TEST_USER,
        roles,
        mfaEnabled: true,
        features: { analysis: true, named: true },
      },
      steps: [],
    });
  const BASE = "http://demo.test/api/v1";
  const BOUNDARY = "----mhaiTestBoundary7MA4YWxk";
  const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;
  /** A multipart body of about `size` bytes, built by hand so its bytes are known. */
  const multipart = (size: number) => {
    const head = new TextEncoder().encode(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="letter.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${BOUNDARY}--\r\n`);
    const out = new Uint8Array(head.length + size + tail.length);
    out.set(head, 0);
    out.fill(0x25, head.length, head.length + size);
    out.set(tail, head.length + size);
    return out;
  };
  const upload = (
    body: BodyInit | null,
    type: string | null = MULTIPART,
    extra: Record<string, string> = {},
  ) =>
    new Request(`${BASE}/hospital/clearances`, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin: "http://demo.test",
        ...(type ? { "content-type": type } : {}),
        ...extra,
      },
      body,
    });
  const write = (path: string[], body = "{}") =>
    new Request(`${BASE}/${path.join("/")}`, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin: "http://demo.test",
        "content-type": "application/json",
      },
      body,
    });
  const png = () =>
    new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      headers: { "Content-Type": "image/png" },
    });
  const SHAPES: [string, string[]][] = [
    ["GET", ["hospital", "clearances"]],
    ["POST", ["hospital", "clearances"]],
    ["GET", ["hospital", "clearances", "cl_act"]],
    ["GET", ["hospital", "clearances", "cl_act", "pages", "1"]],
    ["POST", ["hospital", "clearances", "cl_act", "revoke"]],
    ["POST", ["hospital", "clearances", "cl_act", "narrow"]],
    ["GET", ["analysis", "named-access"]],
    ["GET", ["analysis", "clearance", "me"]],
    ["POST", ["analysis", "patients", "named"]],
  ];
  const run = (method: string, path: string[]) => {
    const c = ctx(...path);
    if (method === "GET") return GET(get(`${BASE}/${path.join("/")}`), c);
    if (path.length === 2) return POST(upload(multipart(16)), c);
    const req = write(path);
    // The named list needs its key (it records a view).
    if (path[0] === "analysis") req.headers.set("Idempotency-Key", "k-shape");
    return POST(req, c);
  };
  beforeEach(() => {
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "true");
  });

  it("the nine clearance shapes are accepted", async () => {
    await as();
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/pages/") ? png() : Response.json({}),
    );
    for (const [method, path] of SHAPES) {
      const res = await run(method, path);
      expect([method, path, res.status]).toEqual([method, path, 200]);
    }
    expect(fetchMock).toHaveBeenCalledTimes(9);
    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        (init as RequestInit).method,
        url,
      ]),
    ).toEqual(
      SHAPES.map(([m, p]) => [m, `http://api.test/api/v1/${p.join("/")}`]),
    );
  });

  it("hospital/clearances/x/download and analysis/clearance/other are 404", async () => {
    await as();
    const refused: [string, string[]][] = [
      ["GET", ["hospital", "clearances", "x", "download"]],
      ["GET", ["analysis", "clearance", "other"]],
      ["GET", ["analysis", "clearance"]],
      ["GET", ["analysis", "clearances"]],
      ["GET", ["analysis", "named-access", "x"]],
      ["POST", ["analysis", "named-access"]],
      ["POST", ["analysis", "clearance", "me"]],
      ["GET", ["analysis", "patients", "named"]],
      ["POST", ["analysis", "patients"]],
      ["POST", ["analysis", "patients", "named", "x"]],
      ["POST", ["analysis", "patients", "other"]],
      ["GET", ["hospital", "clearances", "x", "pages"]],
      ["GET", ["hospital", "clearances", "x", "pages", "one"]],
      ["GET", ["hospital", "clearances", "x", "pages", "0"]],
      ["GET", ["hospital", "clearances", "x", "pages", "1", "y"]],
      ["GET", ["hospital", "clearances", "x", "revoke"]],
      ["POST", ["hospital", "clearances", "x"]],
      ["POST", ["hospital", "clearances", "x", "verify"]],
      ["POST", ["hospital", "clearances", "x", "pages", "1"]],
    ];
    for (const [method, path] of refused) {
      const res = await run(method, path);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    for (const fn of [PATCH, DELETE]) {
      const req = new Request(`${BASE}/hospital/clearances/x`, {
        method: fn === PATCH ? "PATCH" : "DELETE",
        headers: {
          host: "demo.test",
          origin: "http://demo.test",
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect((await fn(req, ctx("hospital", "clearances", "x"))).status).toBe(
        404,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the key off gives 404 before upstream for every clearance shape", async () => {
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "");
    await as();
    for (const [method, path] of SHAPES) {
      const res = await run(method, path);
      expect([method, path, res.status]).toEqual([method, path, 404]);
      expect(await res.json()).toEqual({ code: "not_found" });
    }
    // Before the session: no session reads as 404 too, not 401.
    jar.values.clear();
    for (const [method, path] of SHAPES)
      expect((await run(method, path)).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    // The rest of Analysis is unaffected.
    await as();
    fetchMock.mockResolvedValueOnce(Response.json({}));
    expect(
      (await GET(get(`${BASE}/analysis/filters`), ctx("analysis", "filters")))
        .status,
    ).toBe(200);
  });

  it("level=named with the key off is 403 named_access_off before upstream", async () => {
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "false");
    await as(["clinician", "analyst"]);
    const patients = (search: string) =>
      GET(
        get(`${BASE}/analysis/patients${search}`),
        ctx("analysis", "patients"),
      );
    for (const search of [
      "?level=named",
      "?level=NAMED",
      "?level=",
      "?level=deidentified&level=named",
      "?from=2026-01&level=named",
    ]) {
      const res = await patients(search);
      expect([search, res.status]).toEqual([search, 403]);
      expect(await res.json()).toEqual({ code: "named_access_off" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => Response.json(LIST));
    expect((await patients(PATIENTS_Q)).status).toBe(200);
    expect((await patients(`${PATIENTS_Q}&sex=female`)).status).toBe(200);
    // With the key on, names are still never a GET.
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "true");
    expect((await patients("?level=named")).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a GET with level=named is still refused with the key on and named access", async () => {
    await as(["clinician", "analyst"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    for (const search of [
      "?level=named",
      "?drill=cond-e11&level=named&purpose=audit&note=x",
      "?level=deidentified&level=named",
    ]) {
      const res = await GET(
        get(`${BASE}/analysis/patients${search}`),
        ctx("analysis", "patients"),
      );
      expect([search, res.status]).toEqual([search, 403]);
      expect(await res.json()).toEqual({ code: "named_access_off" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the named list is a POST: its body and key go upstream, no query string", async () => {
    await as(["clinician", "analyst"]);
    fetchMock.mockImplementation(async () => Response.json({}));
    const body = JSON.stringify({
      drill: "cond-e11",
      purpose: "other",
      note: "Ward 4 recall",
      filters: { from: "2026-01-01", to: "2026-03-31" },
    });
    const req = new Request(`${BASE}/analysis/patients/named?note=leak`, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin: "http://demo.test",
        "content-type": "application/json",
        "Idempotency-Key": "k-named",
      },
      body,
    });
    const res = await POST(req, ctx("analysis", "patients", "named"));
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/analysis/patients/named");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(body);
    expect(init.headers).toMatchObject({ "Idempotency-Key": "k-named" });
    // With no key, or a bad one, it never goes upstream.
    for (const k of [null, "", "bad key!", "x".repeat(65)]) {
      const r = new Request(`${BASE}/analysis/patients/named`, {
        method: "POST",
        headers: {
          host: "demo.test",
          origin: "http://demo.test",
          "content-type": "application/json",
          ...(k === null ? {} : { "Idempotency-Key": k }),
        },
        body,
      });
      const out = await POST(r, ctx("analysis", "patients", "named"));
      expect([k, out.status]).toEqual([k, 422]);
      expect(await out.json()).toEqual({ code: "invalid" });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // From another origin it is refused, as every write is.
    const cross = new Request(`${BASE}/analysis/patients/named`, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin: "http://evil.test",
        "content-type": "application/json",
      },
      body,
    });
    expect(
      (await POST(cross, ctx("analysis", "patients", "named"))).status,
    ).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("an upload that isn't multipart is 415", async () => {
    await as();
    const c = ctx("hospital", "clearances");
    for (const type of [
      "application/json",
      "application/pdf",
      "text/plain",
      "multipart/form-data",
      "multipart/form-data; boundary=",
      "multipart/mixed; boundary=abc",
      null,
    ]) {
      const res = await POST(upload(multipart(16), type), c);
      expect([type, res.status]).toEqual([type, 415]);
      expect(await res.json()).toEqual({ code: "file_type" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an 11 MB upload is 413 before upstream", async () => {
    await as();
    const c = ctx("hospital", "clearances");
    const res = await POST(upload(multipart(11 * 1024 * 1024)), c);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "file_too_large" });
    // Just over the limit, by its length while reading.
    const over = await POST(upload(multipart(10 * 1024 * 1024 + 64 * 1024)), c);
    expect(over.status).toBe(413);
    // A declared length over the limit is refused without reading.
    const said = await POST(
      upload(multipart(16), MULTIPART, {
        "content-length": String(11 * 1024 * 1024),
      }),
      c,
    );
    expect(said.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    // A JSON write elsewhere keeps its 64 KB limit.
    const big = await POST(
      write(
        ["hospital", "clearances", "x", "narrow"],
        "x".repeat(64 * 1024 + 1),
      ),
      ctx("hospital", "clearances", "x", "narrow"),
    );
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ code: "too_large" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.runIf(onNats)(
    "on NATS, an upload over 64 KB is refused before core (Decision 7)",
    async () => {
      await as();
      const res = await POST(
        upload(multipart(2 * 1024 * 1024), MULTIPART, {
          "Idempotency-Key": "k-1",
        }),
        ctx("hospital", "clearances"),
      );
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ code: "payload_too_large" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.runIf(!onNats)(
    "a 2 MB upload is forwarded with its boundary",
    async () => {
      await as();
      fetchMock.mockResolvedValueOnce(
        Response.json({ id: "cl_new" }, { status: 201 }),
      );
      const bytes = multipart(2 * 1024 * 1024);
      const res = await POST(
        upload(bytes, MULTIPART, { "Idempotency-Key": "k-1" }),
        ctx("hospital", "clearances"),
      );
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ id: "cl_new" });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://api.test/api/v1/hospital/clearances");
      expect(init.headers).toEqual({
        Accept: "application/json",
        Authorization: "Bearer tok",
        "Content-Type": MULTIPART,
        "Idempotency-Key": "k-1",
      });
      expect(new Uint8Array(init.body as Uint8Array)).toEqual(bytes);
    },
  );

  it("an upload from another site is refused", async () => {
    await as();
    const res = await POST(
      upload(multipart(16), MULTIPART, { origin: "https://evil.test" }),
      ctx("hospital", "clearances"),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a page reply of text/html is 502 bad_gateway", async () => {
    await as();
    const path = ["hospital", "clearances", "cl_act", "pages", "2"];
    for (const type of [
      "text/html",
      "image/svg+xml",
      "application/octet-stream",
      "application/json",
      null,
    ]) {
      fetchMock.mockResolvedValueOnce(
        new Response("<script>alert(1)</script>", {
          headers: type ? { "Content-Type": type } : {},
        }),
      );
      const res = await GET(get(`${BASE}/${path.join("/")}`), ctx(...path));
      expect([type, res.status]).toEqual([type, 502]);
      expect(await res.json()).toEqual({ code: "bad_gateway" });
    }
  });

  it("a PNG page passes with no-store and nosniff", async () => {
    await as();
    const path = ["hospital", "clearances", "cl_act", "pages", "1"];
    fetchMock.mockResolvedValueOnce(png());
    const res = await GET(get(`${BASE}/${path.join("/")}`), ctx(...path));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Disposition")).toBe("inline");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://api.test/api/v1/${path.join("/")}`);
    expect(init.headers).toEqual(
      onNats
        ? { Authorization: "Bearer tok", "X-MHAI-Audience": "clinical" }
        : { Accept: "image/png, image/jpeg", Authorization: "Bearer tok" },
    );
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([0xff, 0xd8]), {
        headers: { "Content-Type": "Image/JPEG; foo=bar" },
      }),
    );
    const jpeg = await GET(get(`${BASE}/${path.join("/")}`), ctx(...path));
    expect(jpeg.status).toBe(200);
    expect(jpeg.headers.get("Content-Type")).toBe("image/jpeg");
  });

  it("a 422 refusal keeps only checked ids or emails (Ruling 12)", async () => {
    await as();
    const refuse = async (body: object) => {
      fetchMock.mockResolvedValueOnce(Response.json(body, { status: 422 }));
      const res = await POST(
        upload(multipart(16)),
        ctx("hospital", "clearances"),
      );
      expect(res.status).toBe(422);
      return res.json();
    };
    expect(
      await refuse({ code: "not_eligible", ids: ["s-1", "s_2"], detail: "x" }),
    ).toEqual({ code: "not_eligible", ids: ["s-1", "s_2"] });
    expect(
      await refuse({
        code: "not_eligible_platform",
        emails: ["a.b@measured-health.example"],
        ids: ["s-1"],
      }),
    ).toEqual({
      code: "not_eligible_platform",
      emails: ["a.b@measured-health.example"],
    });
    // Anything malformed reads as the code alone.
    for (const body of [
      { code: "not_eligible", ids: ["../x"] },
      { code: "not_eligible", ids: "s-1" },
      { code: "not_eligible", ids: [] },
      {
        code: "not_eligible",
        ids: Array.from({ length: 21 }, (_, i) => `s${i}`),
      },
      { code: "not_eligible", emails: ["a@b.org"] },
      { code: "not_eligible_platform", emails: ["not an email"] },
      { code: "not_eligible_platform", emails: ["<a@b.org>"] },
      { code: "file_type", ids: ["s-1"] },
    ])
      expect(await refuse(body)).toEqual({ code: body.code });
    // Elsewhere, ids never pass.
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "not_eligible", ids: ["s-1"] }, { status: 422 }),
    );
    const other = await POST(
      write(["hospital", "staff", "invites"]),
      ctx("hospital", "staff", "invites"),
    );
    expect(await other.json()).toEqual({ code: "not_eligible" });
  });

  it("the hospital admin rules apply to clearances", async () => {
    for (const roles of [["clinician", "analyst"], ["clinician"]] as Role[][]) {
      await as(roles);
      const res = await GET(
        get(`${BASE}/hospital/clearances`),
        ctx("hospital", "clearances"),
      );
      expect(res.status).toBe(403);
    }
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: {
        ...TEST_USER,
        roles: ["hospital_admin"],
        mfaEnabled: false,
        features: { analysis: true, named: true },
      },
      steps: [],
    });
    const res = await POST(
      upload(multipart(16)),
      ctx("hospital", "clearances"),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: "mfa_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the person's named gate is checked too, before upstream", async () => {
    const user = (roles: Role[], features?: User["features"]) =>
      writeSession({
        token: "tok",
        expiresAt: Date.now() + 10 * 60_000,
        user: { ...TEST_USER, roles, mfaEnabled: true, features },
        steps: [],
      });
    const named = (search = "?level=named") =>
      GET(
        get(`${BASE}/analysis/patients${search}`),
        ctx("analysis", "patients"),
      );
    // Named off for this person (the API's flag off): 403 named_access_off on
    // every clearance shape and on a named list, for an admin or an analyst.
    for (const roles of [
      ["hospital_admin"],
      ["clinician", "hospital_admin"],
    ] as Role[][]) {
      await user(roles, { analysis: true });
      for (const [method, path] of SHAPES) {
        const res = await run(method, path);
        expect([method, path, res.status]).toEqual([method, path, 403]);
        expect(await res.json()).toEqual({ code: "named_access_off" });
      }
      const res = await named();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ code: "named_access_off" });
    }
    await user(["clinician", "analyst"], { analysis: true });
    for (const path of [
      ["analysis", "named-access"],
      ["analysis", "clearance", "me"],
    ]) {
      const res = await GET(get(`${BASE}/${path.join("/")}`), ctx(...path));
      expect(await res.json()).toEqual({ code: "named_access_off" });
    }
    expect((await named()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    // A de-identified list still passes without named access.
    fetchMock.mockImplementation(async () => Response.json(LIST));
    expect((await named(PATIENTS_Q)).status).toBe(200);
    expect((await named(`${PATIENTS_Q}&setting=admitted`)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("an analyst reaches their own clearance but no letters; a platform account reaches nothing", async () => {
    const both = { analysis: true, named: true };
    await writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: {
        ...TEST_USER,
        roles: ["clinician", "analyst"],
        mfaEnabled: true,
        features: both,
      },
      steps: [],
    });
    fetchMock.mockImplementation(async () => Response.json({}));
    for (const [method, path] of SHAPES) {
      const res = await run(method, path);
      expect([method, path, res.status]).toEqual([
        method,
        path,
        path[0] === "analysis" ? 200 : 403,
      ]);
    }
    // The position, their clearance and the named list.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockClear();
    for (const roles of [
      ["admin", "hospital_admin"],
      ["auditor", "clinician", "analyst"],
    ] as Role[][]) {
      await writeSession({
        token: "tok",
        expiresAt: Date.now() + 10 * 60_000,
        user: { ...TEST_USER, roles, mfaEnabled: true, features: both },
        steps: [],
      });
      for (const [method, path] of SHAPES) {
        const res = await run(method, path);
        expect([roles, method, path, res.status]).toEqual([
          roles,
          method,
          path,
          403,
        ]);
        expect(await res.json()).toEqual({ code: "forbidden" });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a clinician's patient lookup by MRN (core 1.29.0)", () => {
  const FOUND = {
    id: "6f1c2a01-5e1d-4c3b-9a7e-000000000001",
    full_name: "Maryam Abdullahi",
    mrn: "SYN-204817",
    age: 67,
    sex: "female",
  };
  const as = (roles: Role[] = ["clinician"], mfaEnabled = true) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles, mfaEnabled },
      steps: [],
    });
  const lookup = (
    body: string,
    {
      url = "http://demo.test/api/v1/patients/lookup",
      origin = "http://demo.test",
    } = {},
  ) =>
    new Request(url, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin,
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.9",
      },
      body,
    });
  const at = ctx("patients", "lookup");
  const MRN = JSON.stringify({ mrn: " SYN-204817 " });

  it("forwards only the trimmed {mrn}, in the body, and reads the one patient", async () => {
    await as();
    fetchMock.mockResolvedValueOnce(
      Response.json(FOUND, { headers: { "Cache-Control": "no-store" } }),
    );
    const res = await POST(lookup(MRN), at);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(FOUND);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/patients/lookup");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ mrn: "SYN-204817" });
    // Only the headers the BFF builds.
    expect(Object.keys(init.headers as object).sort()).toEqual(
      onNats
        ? ["Authorization", "Content-Type", "X-MHAI-Audience"]
        : ["Accept", "Authorization", "Content-Type"],
    );
  });

  it.each([
    ["no MRN", "{}"],
    ["an empty MRN", JSON.stringify({ mrn: "   " })],
    ["a long MRN", JSON.stringify({ mrn: "1".repeat(65) })],
    ["a wildcard", JSON.stringify({ mrn: "2048%" })],
    ["a control character", JSON.stringify({ mrn: "20\u000748" })],
    ["a number", JSON.stringify({ mrn: 204817 })],
    ["a list", JSON.stringify({ mrn: ["SYN-1"] })],
    ["an extra key", JSON.stringify({ mrn: "SYN-1", name: "Maryam" })],
    ["a name search", JSON.stringify({ full_name: "Maryam" })],
    ["bad JSON", "not json"],
    ["no body", ""],
  ])("refuses %s before upstream, 422", async (_, body) => {
    await as();
    const res = await POST(lookup(body), at);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: "validation_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an MRN in the address (a query string), 422", async () => {
    await as();
    const res = await POST(
      lookup(MRN, {
        url: "http://demo.test/api/v1/patients/lookup?mrn=SYN-204817",
      }),
      at,
    );
    expect(res.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves no other shape under patients", async () => {
    await as();
    for (const [method, path] of [
      ["GET", ["patients", "lookup"]],
      ["POST", ["patients"]],
      ["POST", ["patients", "search"]],
      ["POST", ["patients", "lookup", "x"]],
      ["GET", ["patients", "SYN-204817"]],
      ["PATCH", ["patients", "lookup"]],
    ] as const) {
      const req = new Request(`http://demo.test/api/v1/${path.join("/")}`, {
        method,
        headers: { host: "demo.test", origin: "http://demo.test" },
        ...(method === "GET" ? {} : { body: MRN }),
      });
      const handler = { GET, POST, PATCH, DELETE }[method];
      const res = await handler(req, ctx(...path));
      expect(res.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is a clinician's, on two-step, from this app's own pages", async () => {
    await as(["hospital_admin"]);
    expect((await POST(lookup(MRN), at)).status).toBe(403);
    await as(["clinician"], false);
    const noMfa = await POST(lookup(MRN), at);
    expect(noMfa.status).toBe(403);
    expect(await noMfa.json()).toEqual({ code: "mfa_required" });
    await as(["admin"]);
    expect((await POST(lookup(MRN), at)).status).toBe(403);
    await as();
    expect(
      (await POST(lookup(MRN, { origin: "http://evil.test" }), at)).status,
    ).toBe(403);
    jar.values.clear();
    expect((await POST(lookup(MRN), at)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [404, "not_found"],
    [409, "conflict"],
    [429, "rate_limited"],
    [503, "not_ready"],
    [422, "validation_failed"],
  ])("keeps core's %i to its code, never its text", async (status, code) => {
    await as();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code, detail: "MRN SYN-204817 matched Maryam Abdullahi" },
        { status, headers: { "Retry-After": "60" } },
      ),
    );
    const res = await POST(lookup(MRN), at);
    expect(res.status).toBe(status);
    expect(await res.text()).toBe(JSON.stringify({ code }));
  });

  it.each([
    ["an extra key", { ...FOUND, dob: "1959-01-01" }],
    ["another MRN", { ...FOUND, mrn: "SYN-999" }],
    ["a list", [FOUND, FOUND]],
    ["an upper-case id", { ...FOUND, id: FOUND.id.toUpperCase() }],
    ["not JSON", "<html>"],
  ])("fails closed on %s (502)", async (_, reply) => {
    await as();
    fetchMock.mockResolvedValueOnce(
      typeof reply === "string"
        ? new Response(reply, { status: 200 })
        : Response.json(reply),
    );
    const res = await POST(lookup(MRN), at);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "bad_gateway" });
  });
});

describe("a new backup code in the reply", () => {
  const H = "X-MHAI-New-Backup-Code";
  const admin = () =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles: ["hospital_admin"], mfaEnabled: true },
      steps: [],
    });
  const remove = () =>
    DELETE(
      new Request("http://demo.test/api/v1/hospital/staff/s-1", {
        method: "DELETE",
        headers: {
          host: "demo.test",
          origin: "http://demo.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ backup_code: "ppppp-qqqqq" }),
      }),
      ctx("hospital", "staff", "s-1"),
    );
  const reply = (status: number, code: string) =>
    Response.json(status < 300 ? { ok: true } : { code: "mfa_invalid" }, {
      status,
      headers: {
        [H]: code,
        "Set-Cookie": "a=1",
        Location: "http://evil.test/",
        "X-Debug": "secret",
      },
    });

  it("is passed on a success, in its exact shape, and nothing else is", async () => {
    await admin();
    fetchMock.mockResolvedValueOnce(reply(200, "rrrrr-sssss"));
    const res = await remove();
    expect(res.status).toBe(200);
    expect(res.headers.get(H)).toBe("rrrrr-sssss");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(res.headers.get("Location")).toBeNull();
    expect(res.headers.get("X-Debug")).toBeNull();
  });

  it("is dropped when it isn't a backup code", async () => {
    await admin();
    for (const bad of ["RRRRR-SSSSS", "rrrrrsssss", "<b>x</b>", "a=1; b"]) {
      fetchMock.mockResolvedValueOnce(reply(200, bad));
      const res = await remove();
      expect(res.status).toBe(200);
      expect(res.headers.get(H)).toBeNull();
    }
  });

  it("is passed on a refusal too (core spent the code first), still checked", async () => {
    await admin();
    fetchMock.mockResolvedValueOnce(reply(409, "rrrrr-sssss"));
    const res = await remove();
    expect(res.status).toBe(409);
    expect(res.headers.get(H)).toBe("rrrrr-sssss");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(await res.text()).not.toContain("rrrrr-sssss");
    fetchMock.mockResolvedValueOnce(reply(409, "<b>x</b>"));
    expect((await remove()).headers.get(H)).toBeNull();
  });
});

describe("the unsent consultation, kept across a sign-out (core 1.49.0)", () => {
  const FIELDS = {
    age: "54",
    sex: "female",
    urgency: "urgent",
    symptoms: ["Synthetic cough"],
    question: "Synthetic draft question",
    specialty: "",
    history: "",
  };
  const DRAFT = {
    draft: {
      fields: FIELDS,
      patient_id: null,
      saved_at: "2026-12-01T10:00:00Z",
      expires_at: "2026-12-02T10:00:00Z",
    },
  };
  const at = ctx("me", "draft");
  const req = (
    method: string,
    body?: string,
    {
      url = "http://demo.test/api/v1/me/draft",
      origin = "http://demo.test",
    } = {},
  ) =>
    new Request(url, {
      method,
      headers: {
        host: "demo.test",
        origin,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body,
    });
  const as = (roles: Role[] = ["clinician"]) =>
    writeSession({
      token: "tok",
      refreshToken: "rtok",
      expiresAt: Date.now() + 10 * 60_000,
      user: { ...TEST_USER, roles },
      steps: [],
    });

  it("reads the draft strictly, no-store", async () => {
    await as();
    fetchMock.mockResolvedValueOnce(Response.json(DRAFT));
    const res = await GET(req("GET"), at);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(DRAFT);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://api.test/api/v1/me/draft",
    );
  });

  it.each([
    ["an extra key", { ...DRAFT, user: "u" }],
    ["a bad patient id", { draft: { ...DRAFT.draft, patient_id: "x" } }],
    [
      "a patient's name",
      {
        draft: {
          ...DRAFT.draft,
          patient: { full_name: "Synthetic Name", mrn: "SYN-1" },
        },
      },
    ],
    ["not JSON", "<html>"],
  ])("a reply with %s is 502 and never reaches the page", async (_, body) => {
    await as();
    fetchMock.mockResolvedValueOnce(
      typeof body === "string"
        ? new Response(body, { status: 200 })
        : Response.json(body),
    );
    const res = await GET(req("GET"), at);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "bad_gateway" });
  });

  it("forwards only the checked {fields, patient_id}, and a save isn't activity", async () => {
    const seen = Date.now() - 60_000;
    await writeSession({
      token: "tok",
      refreshToken: "rtok",
      expiresAt: Date.now() + 10 * 60_000,
      issuedAt: seen,
      lastSeenAt: seen,
      user: TEST_USER,
      steps: [],
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        saved_at: "2026-12-01T10:00:00Z",
        expires_at: "2026-12-02T10:00:00Z",
      }),
    );
    const body = {
      fields: FIELDS,
      patient_id: "6f1c2b01-5e1d-4c3b-9a7e-000000000101",
    };
    const res = await PUT(req("PUT", JSON.stringify(body)), at);
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/me/draft");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual(body);
    // No renewal, and the idle clock didn't move.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await readSession())?.lastSeenAt).toBe(seen);
  });

  it.each([
    [
      "an empty form",
      {
        fields: {
          ...FIELDS,
          age: "",
          sex: "",
          urgency: "",
          symptoms: [],
          question: "",
        },
      },
    ],
    ["a user id", { fields: FIELDS, user_id: "someone-else" }],
    ["an extra field", { fields: { ...FIELDS, name: "x" } }],
    ["a bad patient id", { fields: FIELDS, patient_id: "1" }],
    ["a long question", { fields: { ...FIELDS, question: "a".repeat(4001) } }],
  ])("refuses %s before upstream, 422", async (_, body) => {
    await as();
    const res = await PUT(req("PUT", JSON.stringify(body)), at);
    expect(res.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an oversize body, 413", async () => {
    await as();
    const res = await PUT(
      req(
        "PUT",
        JSON.stringify({ fields: { ...FIELDS, history: "a".repeat(20_000) } }),
      ),
      at,
    );
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin save or delete, and a query string", async () => {
    await as();
    const body = JSON.stringify({ fields: FIELDS });
    expect(
      (await PUT(req("PUT", body, { origin: "http://evil.test" }), at)).status,
    ).toBe(403);
    expect(
      (
        await DELETE(
          req("DELETE", undefined, { origin: "http://evil.test" }),
          at,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await GET(
          req("GET", undefined, {
            url: "http://demo.test/api/v1/me/draft?user=x",
          }),
          at,
        )
      ).status,
    ).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes: 204 passed on", async () => {
    await as();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res = await DELETE(req("DELETE"), at);
    expect(res.status).toBe(204);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe("DELETE");
  });

  it("serves no other PUT, and no other me/* shape", async () => {
    await as();
    const body = JSON.stringify({ fields: FIELDS });
    for (const [method, path] of [
      ["PUT", ["queries"]],
      ["PUT", ["me", "notification-settings"]],
      ["PUT", ["me", "draft", "x"]],
      ["POST", ["me", "draft"]],
      ["PATCH", ["me", "draft"]],
      ["GET", ["me", "drafts"]],
      ["PUT", ["hospital", "staff", "x"]],
    ] as const) {
      const r = new Request(`http://demo.test/api/v1/${path.join("/")}`, {
        method,
        headers: {
          host: "demo.test",
          origin: "http://demo.test",
          "content-type": "application/json",
        },
        body: method === "GET" ? undefined : body,
      });
      const h = { GET, PUT, POST, PATCH }[method];
      expect((await h(r, ctx(...path))).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a hospital admin who isn't a clinician is refused before upstream", async () => {
    await as(["hospital_admin"]);
    expect((await GET(req("GET"), at)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("interactive consultations (core 1.51.0): exact shapes, checked bodies", () => {
  const CLAR_ID = "0f0f0f0f-0f0f-4f0f-8f0f-000000000001";
  const keyed = (body: unknown, key: string | null = "k-turn-1") =>
    post(
      JSON.stringify(body),
      "http://demo.test",
      key ? { "idempotency-key": key } : {},
    );

  it("forwards the thread read", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(Response.json({ thread_id: "q1" }));
    const res = await GET(get(), ctx("queries", "q1", "thread"));
    expect(res.status).toBe(200);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://api.test/api/v1/queries/q1/thread",
    );
  });

  it("forwards a follow-up and a clarification turn as checked, with the key", async () => {
    await session();
    const accepted = () =>
      Response.json(
        { query_id: "t1", thread_id: "q1", turn_no: 1, status: "queued" },
        { status: 202 },
      );
    fetchMock
      .mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(accepted());
    const follow = { kind: "follow_up", question: "What if she is pregnant?" };
    expect(
      (await POST(keyed(follow), ctx("queries", "q1", "turns"))).status,
    ).toBe(202);
    const clar = {
      kind: "clarification",
      clarification_id: CLAR_ID,
      answers: {
        weight_kg: 12,
        pregnancy_status: { value: "pregnant", gestation_weeks: 20 },
      },
      unavailable: ["danger_signs_child"],
    };
    expect(
      (await POST(keyed(clar), ctx("queries", "q1", "turns"))).status,
    ).toBe(202);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]![1].body))).toEqual(follow);
    expect(JSON.parse(String(calls[1]![1].body))).toEqual(clar);
    expect(calls[0]![1].headers).toMatchObject({
      "Idempotency-Key": "k-turn-1",
    });
  });

  it.each([
    ["no kind", { question: "What if she is pregnant?" }],
    ["an unknown kind", { kind: "chat", question: "hello there" }],
    ["a follow-up too short", { kind: "follow_up", question: "ok" }],
    ["a follow-up too long", { kind: "follow_up", question: "x".repeat(1001) }],
    [
      "an extra key",
      { kind: "follow_up", question: "fine question", patient_id: "x" },
    ],
    [
      "a clarification id that isn't a uuid",
      {
        kind: "clarification",
        clarification_id: "c1",
        answers: { weight_kg: 1 },
      },
    ],
    [
      "no codes at all",
      {
        kind: "clarification",
        clarification_id: CLAR_ID,
        answers: {},
        unavailable: [],
      },
    ],
    [
      "a code twice",
      {
        kind: "clarification",
        clarification_id: CLAR_ID,
        answers: { weight_kg: 1 },
        unavailable: ["weight_kg"],
      },
    ],
    [
      "four codes",
      {
        kind: "clarification",
        clarification_id: CLAR_ID,
        unavailable: ["a1", "b1", "c1", "d1"],
      },
    ],
    [
      "a value as free text",
      {
        kind: "clarification",
        clarification_id: CLAR_ID,
        answers: { weight_kg: "twelve kilos" },
      },
    ],
    [
      "a code that isn't one",
      {
        kind: "clarification",
        clarification_id: CLAR_ID,
        answers: { "Weight KG": 1 },
      },
    ],
  ])("refuses %s before upstream", async (_n, body) => {
    await session();
    const res = await POST(keyed(body), ctx("queries", "q1", "turns"));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: "validation_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends a turn without a valid idempotency key", async () => {
    await session();
    const body = { kind: "follow_up", question: "What if she is pregnant?" };
    for (const key of [null, "bad key!"])
      expect(
        (await POST(keyed(body, key), ctx("queries", "q1", "turns"))).status,
      ).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["1200", { code: "rate_limited", retry_after: 1200 }],
    ["1", { code: "rate_limited", retry_after: 1 }],
    // Anything but whole seconds of 1 to 3600 is dropped: the code only.
    ["0", { code: "rate_limited" }],
    ["3601", { code: "rate_limited" }],
    ["12.5", { code: "rate_limited" }],
    ["Wed, 21 Oct 2026 07:28:00 GMT", { code: "rate_limited" }],
    [null, { code: "rate_limited" }],
  ])(
    "a follow-up past the hourly limit (Retry-After %s) keeps only when to try again",
    async (header, want) => {
      await session();
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { code: "rate_limited", detail: "Fixed text", request_id: "r1" },
          {
            status: 429,
            headers: header === null ? {} : { "Retry-After": header },
          },
        ),
      );
      const body = { kind: "follow_up", question: "What if she is pregnant?" };
      const res = await POST(keyed(body), ctx("queries", "q1", "turns"));
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual(want);
    },
  );

  it("forwards a rating, and refuses anything but needed or not_needed", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json({ clarification_id: CLAR_ID, rating: "needed" }),
    );
    expect(
      (
        await POST(
          keyed({ rating: "needed" }),
          ctx("clarifications", CLAR_ID, "rating"),
        )
      ).status,
    ).toBe(200);
    for (const body of [
      { rating: "meh" },
      { rating: "needed", note: "free text" },
      {},
    ])
      expect(
        (await POST(keyed(body), ctx("clarifications", CLAR_ID, "rating")))
          .status,
      ).toBe(422);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers,
    ).toMatchObject({ "Idempotency-Key": "k-turn-1" });
  });

  it("never sends a rating without a valid idempotency key", async () => {
    await session();
    for (const key of [null, "bad key!", "x".repeat(65)]) {
      const res = await POST(
        keyed({ rating: "needed" }, key),
        ctx("clarifications", CLAR_ID, "rating"),
      );
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ code: "invalid" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the problem code only on a refused turn", async () => {
    await session();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: "thread_busy", detail: "turn 3 of thread q1 is running" },
        { status: 409 },
      ),
    );
    const res = await POST(
      keyed({ kind: "follow_up", question: "What if she is pregnant?" }),
      ctx("queries", "q1", "turns"),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "thread_busy" });
  });

  it.each([
    ["GET", ["queries"]],
    ["GET", ["queries", "q1", "turns"]],
    ["POST", ["queries", "q1", "thread"]],
    ["POST", ["queries", "q1", "result"]],
    ["GET", ["queries", "q1", "thread", "x"]],
    ["POST", ["queries", "q1", "turns", "x"]],
    ["GET", ["queries", "q1", "anything"]],
    ["GET", ["clarifications", "c1", "rating"]],
    ["POST", ["clarifications", "c1"]],
    ["POST", ["clarifications", "c1", "answer"]],
    ["POST", ["clarifications"]],
  ])("refuses %s %j: not a shape the app uses", async (method, path) => {
    await session();
    const res =
      method === "GET"
        ? await GET(get(), ctx(...path))
        : await POST(keyed({ rating: "needed" }), ctx(...path));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("paste your clinical notes (core 1.54.0)", () => {
  // Synthetic notes only. The reply is the demo's reading of them, which
  // core's NotesExtractOut shape matches.
  const NOTES = JSON.stringify({ notes: MOCK_NOTES_EXAMPLE });
  const REPLY = readMockNotes(MOCK_NOTES_EXAMPLE);
  const as = (
    roles: Role[] = ["clinician"],
    { mfaEnabled = true, notes = true } = {},
  ) =>
    writeSession({
      token: "tok",
      expiresAt: Date.now() + 10 * 60_000,
      user: {
        ...TEST_USER,
        roles,
        mfaEnabled,
        ...(notes ? { features: { analysis: false, notes: true } } : {}),
      },
      steps: [],
    });
  const extract = (
    body: string,
    {
      url = "http://demo.test/api/v1/notes/extract",
      origin = "http://demo.test",
    } = {},
  ) =>
    new Request(url, {
      method: "POST",
      headers: {
        host: "demo.test",
        origin,
        "content-type": "application/json",
      },
      body,
    });
  const at = ctx("notes", "extract");

  it("forwards only {notes}, in the body, and reads the reply strictly", async () => {
    await as();
    fetchMock.mockResolvedValueOnce(
      Response.json(REPLY, { headers: { "Cache-Control": "no-store" } }),
    );
    const res = await POST(extract(NOTES), at);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(REPLY);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://api.test/api/v1/notes/extract");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      notes: MOCK_NOTES_EXAMPLE,
    });
    expect(Object.keys(init.headers as object).sort()).toEqual(
      onNats
        ? ["Authorization", "Content-Type", "X-MHAI-Audience"]
        : ["Accept", "Authorization", "Content-Type"],
    );
  });

  it("takes 6,000 characters counted as code points, not UTF-16 units", async () => {
    await as();
    fetchMock.mockResolvedValueOnce(Response.json(REPLY));
    // 6,000 emoji: 12,000 UTF-16 units, 24,000 bytes, within the 32 KiB cap.
    const res = await POST(
      extract(JSON.stringify({ notes: "\u{1F912}".repeat(6000) })),
      at,
    );
    expect(res.status).toBe(200);
  });

  it.each([
    ["no notes", "{}"],
    ["empty notes", JSON.stringify({ notes: "" })],
    ["only white space", JSON.stringify({ notes: "  \n\t " })],
    ["6,001 characters", JSON.stringify({ notes: "a".repeat(6001) })],
    ["a number", JSON.stringify({ notes: 33 })],
    ["a list", JSON.stringify({ notes: ["33F"] })],
    [
      "a hospital id",
      JSON.stringify({ notes: "33F c/o fever", hospital_id: "h2" }),
    ],
    [
      "a patient id",
      JSON.stringify({ notes: "33F c/o fever", patient_id: "p1" }),
    ],
    ["bad JSON", "not json"],
    ["no body", ""],
  ])("refuses %s before upstream, 422", async (_, body) => {
    await as();
    const res = await POST(extract(body), at);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: "validation_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a body over 32 KiB (413) and notes in the address (422)", async () => {
    await as();
    const big = await POST(
      extract(JSON.stringify({ notes: "\u0007".repeat(6000) })),
      at,
    );
    expect(big.status).toBe(413);
    const query = await POST(
      extract(NOTES, {
        url: "http://demo.test/api/v1/notes/extract?notes=33F",
      }),
      at,
    );
    expect(query.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves no other shape under notes", async () => {
    await as();
    for (const [method, path] of [
      ["GET", ["notes", "extract"]],
      ["POST", ["notes"]],
      ["POST", ["notes", "x"]],
      ["POST", ["notes", "extract", "x"]],
      ["PATCH", ["notes", "extract"]],
      ["DELETE", ["notes", "extract"]],
    ] as const) {
      const req = new Request(`http://demo.test/api/v1/${path.join("/")}`, {
        method,
        headers: { host: "demo.test", origin: "http://demo.test" },
        ...(method === "GET" || method === "DELETE" ? {} : { body: NOTES }),
      });
      const handler = { GET, POST, PATCH, DELETE }[method];
      const res = await handler(req, ctx(...path));
      expect(res.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is off (404) unless sign-in said so; a clinician's, on two-step, from this app's own pages", async () => {
    await as(["clinician"], { notes: false });
    const off = await POST(extract(NOTES), at);
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ code: "not_found" });
    await as(["hospital_admin"]);
    expect((await POST(extract(NOTES), at)).status).toBe(403);
    await as(["admin"]);
    expect((await POST(extract(NOTES), at)).status).toBe(403);
    await as(["clinician"], { mfaEnabled: false });
    const noMfa = await POST(extract(NOTES), at);
    expect(noMfa.status).toBe(403);
    expect(await noMfa.json()).toEqual({ code: "mfa_required" });
    await as();
    expect(
      (await POST(extract(NOTES, { origin: "http://evil.test" }), at)).status,
    ).toBe(403);
    jar.values.clear();
    expect((await POST(extract(NOTES), at)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [404, "not_found"],
    [403, "forbidden"],
    [403, "mfa_required"],
    [422, "validation_failed"],
    [503, "unavailable"],
    [503, "not_ready"],
    [500, "internal_error"],
  ])("keeps core's %i to its code, never its text", async (status, code) => {
    await as();
    fetchMock.mockResolvedValueOnce(
      Response.json({ code, detail: "notes: 33F c/o fever x3/7" }, { status }),
    );
    const res = await POST(extract(NOTES), at);
    expect(res.status).toBe(status);
    expect(await res.text()).toBe(JSON.stringify({ code }));
  });

  it("passes on when to try again after 429, as checked seconds only", async () => {
    await as();
    for (const [header, body] of [
      ["42", { code: "rate_limited", retry_after: 42 }],
      ["0", { code: "rate_limited" }],
      ["soon", { code: "rate_limited" }],
    ] as const) {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { code: "rate_limited", detail: "20 a minute" },
          { status: 429, headers: { "Retry-After": header } },
        ),
      );
      const res = await POST(extract(NOTES), at);
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual(body);
    }
  });

  it.each([
    ["an extra key", { ...REPLY, notes: MOCK_NOTES_EXAMPLE }],
    [
      "a span past the end",
      {
        ...REPLY,
        fields: {
          ...REPLY.fields,
          question: { text: "?x", spans: [[0, 99_000]], duration: null },
        },
      },
    ],
    [
      "an unknown vital sign",
      {
        ...REPLY,
        fields: {
          ...REPLY.fields,
          vitals: {
            pain_score: { value: 5, text: "5", raw: "5", spans: [[0, 1]] },
          },
        },
      },
    ],
    ["a list", [REPLY]],
    ["not JSON", "<html>"],
  ])("fails closed on %s (502)", async (_, reply) => {
    await as();
    fetchMock.mockResolvedValueOnce(
      typeof reply === "string"
        ? new Response(reply, { status: 200 })
        : Response.json(reply),
    );
    const res = await POST(extract(NOTES), at);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "bad_gateway" });
  });
});
