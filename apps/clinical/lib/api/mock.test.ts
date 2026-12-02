import { afterEach, describe, expect, it, vi } from "vitest";
import { toResultView } from "../result-view";
import { getClient } from "./client";
import { FIXTURES } from "./fixtures";
import { createMockClient, pickScenario } from "./mock";
import {
  createMockAlerts,
  MOCK_ACTIVE_PATIENT_IDS,
  MOCK_MERGED_PATIENT_ID,
} from "./mock-alerts";
import { isPatientId } from "../patient-link";
import { readThread } from "../thread/read";

const q = (text: string) => ({
  patient_data: { age: 54, sex: "male" as const, symptoms: ["x"] },
  clinical_question: text,
  urgency: "routine" as const,
});

describe("mock client", () => {
  it("picks scenarios from the question text", () => {
    expect(pickScenario(q("chest pain"))).toBe("high");
    expect(pickScenario(q("fever and rash, dengue?"))).toBe("caution");
    expect(pickScenario(q("low potassium"))).toBe("review");
    expect(pickScenario(q("please fail"))).toBe("failed");
  });

  it("matches whole words only, so everyday clinical wording stays high", () => {
    expect(pickScenario(q("heart failure, worsening oedema"))).toBe("high");
    expect(pickScenario(q("renal failure or failure to thrive?"))).toBe("high");
    expect(pickScenario(q("review his medications"))).toBe("high");
    expect(pickScenario(q("Please FAIL this request."))).toBe("failed");
    expect(pickScenario(q("Potassium 2.9 on routine bloods"))).toBe("review");
    expect(pickScenario(q("Fever for 3 days"))).toBe("caution");
  });

  it("follows core's rules for a linked patient: active only, 404 otherwise, 422 if malformed", async () => {
    const c = createMockClient();
    const active = [...MOCK_ACTIVE_PATIENT_IDS][0]!;
    await expect(
      c.createQuery({ ...q("chest pain"), patient_id: active }),
    ).resolves.toHaveProperty("query_id");
    for (const unknown of [
      MOCK_MERGED_PATIENT_ID,
      "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f",
    ])
      await expect(
        c.createQuery({ ...q("chest pain"), patient_id: unknown }),
      ).rejects.toMatchObject({ status: 404, code: "not_found" });
    for (const bad of [
      active.toUpperCase(),
      "00000000-0000-0000-0000-000000000000",
      "204817",
      "",
    ])
      await expect(
        c.createQuery({ ...q("chest pain"), patient_id: bad }),
      ).rejects.toMatchObject({ status: 422, code: "validation_failed" });
  });

  it("gives every sample alert's patient a well-formed id", async () => {
    const { alerts } = await createMockAlerts({
      delayMs: 0,
      arrivals: false,
      me: async () => "Dr. Test",
    }).listAlerts({ limit: 100 });
    expect(alerts.length).toBeGreaterThan(0);
    for (const a of alerts) expect(isPatientId(a.patient.id)).toBe(true);
    expect(MOCK_ACTIVE_PATIENT_IDS.has(MOCK_MERGED_PATIENT_ID)).toBe(false);
  });

  it("walks through stages, then completes with a result", async () => {
    let t = 0;
    const c = createMockClient({ stepMs: 10, now: () => t });
    const { query_id } = await c.createQuery(q("chest pain"));
    expect((await c.getStatus(query_id)).current_stage).toBe("pii_masking");
    t = 25;
    const mid = await c.getStatus(query_id);
    expect(mid.status).toBe("processing");
    expect(mid.current_stage).toBe("generation");
    // Core 1.50.0's live activity: names and counts only.
    expect(mid.activity).toEqual({ step: "writing", done: null, total: null });
    expect(mid.queue_ahead).toBeNull();
    t = 1000;
    expect((await c.getStatus(query_id)).status).toBe("completed");
    expect((await c.getResult(query_id)).decision).toBe("PASS");
  });

  it("ends failed for the failed scenario and has no result", async () => {
    let t = 0;
    const c = createMockClient({ stepMs: 10, now: () => t });
    const { query_id } = await c.createQuery(q("fail"));
    t = 35;
    const s = await c.getStatus(query_id);
    expect(s.status).toBe("failed");
    expect(s.error_code).toBe("pipeline_timeout");
    await expect(c.getResult(query_id)).rejects.toThrow("result_not_ready");
  });

  it("records feedback; corrections go to review", async () => {
    const c = createMockClient();
    expect(await c.sendFeedback({ query_id: "q", action: "validate" })).toEqual(
      { status: "recorded" },
    );
    expect(
      (
        await c.sendFeedback({
          query_id: "q",
          action: "correct",
          corrected_diagnosis: "abc",
          reason: "abc",
        })
      ).status,
    ).toBe("pending_review");
  });

  it("never writes to browser storage or cookies across a full flow", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(Document.prototype, "cookie", "set");
    let t = 0;
    const c = createMockClient({ stepMs: 10, now: () => t });
    const { query_id } = await c.createQuery(q("chest pain"));
    await c.getStatus(query_id);
    t = 1000;
    await c.getStatus(query_id);
    await c.getResult(query_id);
    await c.sendFeedback({
      query_id,
      action: "correct",
      corrected_diagnosis: "abc",
      reason: "abc",
    });
    await c.getReadiness();
    expect(setItem).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });

  it("returns an independent copy of the fixture with the query id", async () => {
    let t = 0;
    const c = createMockClient({ stepMs: 10, now: () => t });
    const { query_id } = await c.createQuery(q("chest pain"));
    t = 1000;
    const r = await c.getResult(query_id);
    expect(r.query_id).toBe(query_id);
    r.citations.pop();
    expect(FIXTURES.high.citations).toHaveLength(4);
    expect(FIXTURES.high.query_id).toBe("");
  });

  it("reports the mock backend as ready", async () => {
    expect(await createMockClient().getReadiness()).toEqual({
      ok: true,
      degraded_services: [],
    });
  });

  it("throws not_found for an unknown query", async () => {
    await expect(createMockClient().getStatus("nope")).rejects.toThrow(
      "not_found",
    );
  });
});

describe("fixtures", () => {
  it("map to their intended result kinds", () => {
    expect(toResultView(FIXTURES.high).kind).toBe("high");
    expect(toResultView(FIXTURES.caution).kind).toBe("caution");
    expect(toResultView(FIXTURES.review).kind).toBe("review");
  });

  it("are interchangeable and overridable in typed code", () => {
    const pick = (r: (typeof FIXTURES)["high"] = FIXTURES.high) => r;
    expect(pick(FIXTURES.caution).decision).toBe("REGENERATE");
    expect({ ...FIXTURES.high, icd10_code: null }.icd10_code).toBeNull();
  });
});

describe("getClient", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns a shared mock client in mock mode", () => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCK", "true");
    expect(getClient()).toBe(getClient());
  });

  it("uses the live client outside mock mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCK", "false");
    vi.resetModules();
    const { getClient: fresh } = await import("./client");
    const c = fresh();
    for (const m of [
      "createQuery",
      "getStatus",
      "getResult",
      "sendFeedback",
      "getReadiness",
    ])
      expect(typeof (c as unknown as Record<string, unknown>)[m]).toBe(
        "function",
      );
    vi.unstubAllEnvs();
  });

  it("walks a consultation thread: a request for details, the answer, a follow-up", async () => {
    let t = 0;
    const c = createMockClient({ stepMs: 10, now: () => t });
    const { query_id: root } = await c.createQuery(
      q("amoxicillin dose for a child?"),
    );
    t = 15;
    expect(await c.getStatus(root)).toMatchObject({
      status: "completed",
      outcome: "needs_info",
    });
    await expect(c.getResult(root)).rejects.toMatchObject({ status: 404 });
    const th = readThread(await c.getThread(root))!;
    expect(th.state).toBe("open");
    const clar = th.turns[0]!.clarification!;
    expect(clar.items!.map((i) => i.code)).toEqual([
      "weight_kg",
      "danger_signs_child",
    ]);
    await expect(
      c.createTurn(root, {
        kind: "clarification",
        clarification_id: clar.id,
        answers: { weight_kg: 12 },
        unavailable: [],
      }),
    ).rejects.toMatchObject({ status: 422, code: "clarification_mismatch" });
    const turn = await c.createTurn(root, {
      kind: "clarification",
      clarification_id: clar.id,
      answers: { weight_kg: 12, danger_signs_child: ["none"] },
      unavailable: [],
    });
    expect(turn.turn_no).toBe(1);
    await expect(
      c.createTurn(root, { kind: "follow_up", question: "And for 14 kg?" }),
    ).rejects.toMatchObject({ status: 409, code: "thread_busy" });
    t = 200;
    const after = readThread(await c.getThread(root))!;
    expect(after.turns[1]!.added.map((a) => a.text)).toEqual([
      "12 kg",
      "None of these",
    ]);
    expect(after.turns[1]!.outcome).toBe("answer");
    expect(after.followUpsLeft).toBe(5);
    await c.createTurn(root, {
      kind: "follow_up",
      question: "Is that safe with low potassium?",
    });
    t = 400;
    const last = readThread(await c.getThread(root))!;
    expect(last.turns[2]!.decision).toBe("ESCALATE");
    expect(last.followUpsLeft).toBe(4);
    await c.rateClarification(clar.id, "needed");
    expect(
      readThread(await c.getThread(root))!.turns[0]!.clarification!.rating,
    ).toBe("needed");
  });
});
