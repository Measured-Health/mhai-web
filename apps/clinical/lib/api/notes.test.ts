import { beforeEach, describe, expect, it, vi } from "vitest";

const unauthorized = vi.hoisted(() => vi.fn());
vi.mock("../auth/events", () => ({ reportUnauthorized: unauthorized }));
import { RateLimitedError } from "@mhai/api-client/errors";
import { ApiError } from "./errors";
import { createLiveNotes } from "./live-notes";
import {
  createMockNotes,
  MOCK_NOTES_EXAMPLE,
  readMockNotes,
} from "./mock-notes";
import { NOTES_IN, NOTES_MAX, readNotes } from "./notes-schema";

// "Paste your clinical notes" (core 1.54.0). Synthetic notes only.
const REPLY = readMockNotes(MOCK_NOTES_EXAMPLE);
const fetchImpl = vi.fn<typeof fetch>();
beforeEach(() => fetchImpl.mockReset());

describe("the notes reader", () => {
  it("reads the demo's reply of the example notes", () => {
    expect(readNotes(REPLY)).toEqual(REPLY);
    expect(REPLY.fields.age).toMatchObject({ value: 33, unit: "year" });
    expect(REPLY.fields.sex?.value).toBe("female");
    expect(REPLY.fields.question?.text).toBe("?appendicitis vs ectopic");
  });

  it("fails closed: an extra key, an unknown vital sign, a span past the end or back to front", () => {
    expect(readNotes({ ...REPLY, extra: 1 })).toBeNull();
    expect(
      readNotes({
        ...REPLY,
        fields: { ...REPLY.fields, dob: "2000-01-01" },
      }),
    ).toBeNull();
    const vital = { value: 5, text: "5", raw: "5", spans: [[0, 1]] };
    expect(
      readNotes({
        ...REPLY,
        fields: { ...REPLY.fields, vitals: { pain_score: vital } },
      }),
    ).toBeNull();
    expect(
      readNotes({
        ...REPLY,
        fields: { ...REPLY.fields, vitals: { heart_rate: vital } },
      }),
    ).not.toBeNull();
    const at = (spans: number[][]) =>
      readNotes({
        ...REPLY,
        fields: {
          ...REPLY.fields,
          question: { text: "?x", spans, duration: null },
        },
      });
    const n = Array.from(REPLY.masked_notes).length;
    expect(at([[0, n]])).not.toBeNull();
    expect(at([[0, n + 1]])).toBeNull();
    expect(at([[4, 2]])).toBeNull();
    expect(at([[2, 2]])).toBeNull();
    expect(at([])).toBeNull();
  });

  it("counts spans in code points: an emoji before a span doesn't push it off the end", () => {
    const masked = "\u{1F912} 33F";
    // 5 code points, 6 UTF-16 units.
    const reply = {
      ...REPLY,
      masked_notes: masked,
      fields: {
        ...REPLY.fields,
        age: { value: 33, unit: "year", text: "33 years", spans: [[2, 5]] },
        sex: null,
        complaints: [],
        vitals: {},
        tests: [],
        negatives: [],
        question: null,
        unplaced: [],
      },
      abbreviations: { expanded: [], unread: [], ambiguous: [] },
    };
    expect(readNotes(reply)).not.toBeNull();
    expect(
      readNotes({
        ...reply,
        fields: {
          ...reply.fields,
          age: { ...reply.fields.age, spans: [[2, 6]] },
        },
      }),
    ).toBeNull();
  });

  it("takes {notes} only, 1 to 6,000 characters, not only white space", () => {
    expect(NOTES_IN.safeParse({ notes: "33F c/o fever" }).success).toBe(true);
    expect(
      NOTES_IN.safeParse({ notes: "\u{1F912}".repeat(NOTES_MAX) }).success,
    ).toBe(true);
    for (const bad of [
      {},
      { notes: "" },
      { notes: " \n " },
      { notes: "a".repeat(NOTES_MAX + 1) },
      { notes: "x", patient_id: "p1" },
      { notes: 1 },
    ])
      expect(NOTES_IN.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe("the live notes client", () => {
  it("posts the notes in the body, never the address, and reads the reply", async () => {
    fetchImpl.mockImplementation(async () => Response.json(REPLY));
    await expect(
      createLiveNotes({ fetchImpl }).extract(MOCK_NOTES_EXAMPLE),
    ).resolves.toEqual(REPLY);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/notes/extract");
    expect(init).toMatchObject({ method: "POST", cache: "no-store" });
    expect(JSON.parse(init.body as string)).toEqual({
      notes: MOCK_NOTES_EXAMPLE,
    });
  });

  it("fails closed on a reply that doesn't read (502)", async () => {
    fetchImpl.mockImplementation(async () =>
      Response.json({ ...REPLY, extra: true }),
    );
    await expect(createLiveNotes({ fetchImpl }).extract("33F")).rejects.toEqual(
      new ApiError(502, "bad_gateway"),
    );
  });

  it("keeps a refusal to its code, and a 429's time to try again", async () => {
    fetchImpl.mockImplementation(async () =>
      Response.json({ code: "rate_limited", retry_after: 30 }, { status: 429 }),
    );
    const e = await createLiveNotes({ fetchImpl })
      .extract("33F")
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RateLimitedError);
    expect((e as RateLimitedError).at).not.toBeNull();
  });
});

describe("the demo's notes", () => {
  it("refuses empty or too-long notes, and limits calls a minute", async () => {
    let t = 1_000_000;
    const c = createMockNotes({ now: () => t, delayMs: 0, perMinute: 2 });
    await expect(c.extract("  ")).rejects.toEqual(
      new ApiError(422, "validation_failed"),
    );
    await expect(c.extract("a".repeat(NOTES_MAX + 1))).rejects.toEqual(
      new ApiError(422, "validation_failed"),
    );
    await c.extract("33F");
    await c.extract("33F");
    await expect(c.extract("33F")).rejects.toBeInstanceOf(RateLimitedError);
    t += 60_000;
    await expect(c.extract("33F")).resolves.toBeTruthy();
  });

  it("hides long numbers before reading, as core's masker does", () => {
    const x = readMockNotes("45M, c/o cough. Phone 08012345678.");
    expect(x.masked_notes).not.toMatch(/08012345678/);
    expect(x.masked_notes).toMatch(/\[number hidden\]/);
    expect(readNotes(x)).not.toBeNull();
  });

  it("never places a negated finding as a complaint", () => {
    const x = readMockNotes("30M c/o cough x2/7. No fever.");
    expect(x.fields.complaints.map((c) => c.text)).toEqual(["Cough"]);
    expect(x.fields.negatives.map((n) => n.text)).toEqual(["Fever"]);
  });

  it("gives spans in code points around an emoji", () => {
    const x = readMockNotes("\u{1F912} 33F c/o fever x3/7");
    const [a, b] = x.fields.age!.spans[0]!;
    expect(Array.from(x.masked_notes).slice(a, b).join("")).toBe("33F");
    expect(readNotes(x)).not.toBeNull();
  });
});
