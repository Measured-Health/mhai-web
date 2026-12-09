import { describe, expect, it } from "vitest";
import {
  DEMO_EMAILS,
  MOCK_BACKUP_CODES,
  MOCK_CODE,
  MOCK_TOTP_SECRET,
} from "@/lib/auth/mock";
import { createMockAuthClient, createStepUp } from "@/lib/auth/mock";
import {
  clearNewBackupCode,
  pendingBackupCode,
} from "@mhai/api-client/new-backup-code";
import { createMockAdmin, MOCK_ANALYST_CAP } from "./mock-admin";
import { totp } from "@mhai/api-client/totp";
import { ADMIN_NOW, mockAdminAs, mockAdminWith } from "@/tests/admin";
import { ApiError } from "./errors";
import { recordAudit, resetAudit } from "./mock-audit";
import type { InviteIn, StepUpAuth, UsageAlertsOut } from "./admin-contract";
import {
  ACTIVITY_PAGE_SCHEMA,
  SETTINGS_SCHEMA,
  INVITE_OUT_SCHEMA,
  STAFF_LIST_SCHEMA,
  STAFF_SCHEMA,
  STAFF_WITH_LINK_SCHEMA,
  USAGE_SCHEMA,
} from "./admin-schema";
import { SMALL_GROUP_MIN } from "@mhai/ui/small-groups";

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return `${e.status} ${e.code}`;
    throw e;
  }
  return "ok";
};
const GOOD = { mfaCode: MOCK_CODE };
const WRONG = { mfaCode: "000000" };
const director = () => mockAdminAs(DEMO_EMAILS.director);
const row = async (a: ReturnType<typeof director>, id: string) =>
  (await a.listStaff()).find((s) => s.id === id)!;

describe("the sample hospital follows core's contract (1.24.0)", () => {
  it("lists 12 synthetic staff and marks who you are", async () => {
    const a = director();
    const staff = await a.listStaff();
    expect(staff).toHaveLength(12);
    expect(staff.filter((s) => s.is_you).map((s) => s.id)).toEqual(["s-obi"]);
    expect(
      (await mockAdminAs(DEMO_EMAILS.hospitalAdmin).listStaff()).find(
        (s) => s.is_you,
      )?.id,
    ).toBe("s-nwosu");
    expect((await mockAdminAs(null).listStaff()).some((s) => s.is_you)).toBe(
      false,
    );
  });

  it("sends exactly what core sends: nobody invited until an invite, reviewing derived", async () => {
    const a = director();
    const staff = await a.listStaff();
    expect(STAFF_LIST_SCHEMA.safeParse(staff).success).toBe(true);
    for (const s of staff) {
      expect(s.status).not.toBe("invited");
      expect(s.invited_at).toBeNull();
      expect(s.invite_expires_at).toBeNull();
      expect(s.review_specialties).toEqual([]);
      expect(s.can_review).toBe(
        s.status === "active" && s.roles.includes("clinician"),
      );
    }
    expect(SETTINGS_SCHEMA.safeParse(await a.getSettings()).success).toBe(true);
    for (const p of ["this_month", "last_month", "last_90_days"] as const)
      expect(USAGE_SCHEMA.safeParse(await a.getUsage(p)).success).toBe(true);
    expect(
      ACTIVITY_PAGE_SCHEMA.safeParse(await a.listActivity({})).success,
    ).toBe(true);
  });

  it("has the states the screens need", async () => {
    const staff = await director().listStaff();
    const by = (id: string) => staff.find((s) => s.id === id)!;
    expect(by("s-mensah").issues).toEqual(["mfa_not_set_up"]);
    expect(by("s-eze").status).toBe("deactivated");
    expect(by("s-eze").can_review).toBe(false);
    expect(by("s-nwosu").roles).toEqual(["hospital_admin"]);
    expect(by("s-obi").roles).toEqual(["clinician", "hospital_admin"]);
    expect(by("s-kemi").roles).toEqual(["clinician", "analyst"]);
  });

  it("returns copies, so a caller can't change the hospital by accident", async () => {
    const a = director();
    (await a.listStaff())[0]!.full_name = "changed";
    expect((await a.listStaff())[0]!.full_name).not.toBe("changed");
  });

  it("settings as core keeps them: no single sign-on, no reviewing by specialty", async () => {
    const s = await director().getSettings();
    expect(s.sso).toEqual({ status: "not_set_up", domain: null });
    expect(s.allowed_email_domains).toEqual([]);
    expect(s.reviewers_share_specialty).toBe(false);
  });
});

describe("staff writes need a step-up code", () => {
  it("changes roles and specialty with a code, and refuses a wrong one", async () => {
    const a = director();
    const bello = await row(a, "s-bello");
    expect(
      await code(
        a.updateStaff(
          "s-bello",
          { version: bello.version, specialty: "Surgery" },
          WRONG,
        ),
      ),
    ).toBe("403 mfa_invalid");
    const next = await a.updateStaff(
      "s-bello",
      { version: bello.version, specialty: "Surgery" },
      GOOD,
    );
    expect(next).toMatchObject({
      specialty: "Surgery",
      version: bello.version + 1,
    });
    expect(STAFF_SCHEMA.safeParse(next).success).toBe(true);
    expect((await a.listActivity({})).events[0]).toMatchObject({
      kind: "specialty_changed",
      specialty: "Surgery",
    });
  });

  it("an edit that changes nothing answers the person without spending a code", async () => {
    const a = director();
    const bello = await row(a, "s-bello");
    expect(
      await code(
        a.updateStaff(
          "s-bello",
          { version: bello.version, specialty: bello.specialty },
          WRONG,
        ),
      ),
    ).toBe("ok");
  });

  it("refuses any role you add to yourself, Clinician included (403 self_change)", async () => {
    const a = mockAdminAs(DEMO_EMAILS.hospitalAdmin);
    const me = await row(a, "s-nwosu");
    expect(
      await code(
        a.updateStaff(
          "s-nwosu",
          { version: me.version, roles: ["clinician", "hospital_admin"] },
          GOOD,
        ),
      ),
    ).toBe("403 self_change");
    expect((await row(a, "s-nwosu")).roles).toEqual(["hospital_admin"]);
    // Nothing is flagged: core refuses, so no self change is ever logged.
    expect((await a.listActivity({ flagged: true })).events).toEqual([]);
  });

  it("lets you remove your own Clinician role, never your own admin role", async () => {
    const a = director();
    const me = await row(a, "s-obi");
    expect(
      await code(
        a.updateStaff(
          "s-obi",
          { version: me.version, roles: ["clinician"] },
          GOOD,
        ),
      ),
    ).toBe("403 self_change");
    const next = await a.updateStaff(
      "s-obi",
      { version: me.version, roles: ["hospital_admin"] },
      GOOD,
    );
    expect(next.roles).toEqual(["hospital_admin"]);
    expect(next.can_review).toBe(false);
  });

  it("checks refusals that need no code first, so they never spend one", async () => {
    const backup = { backupCode: MOCK_BACKUP_CODES[0] };
    const a = director();
    const me = await row(a, "s-obi");
    expect(
      await code(
        a.updateStaff(
          "s-obi",
          { version: me.version, roles: ["clinician"] },
          backup,
        ),
      ),
    ).toBe("403 self_change");
    expect(await code(a.staffAction("s-obi", "deactivate", backup))).toBe(
      "403 self_change",
    );
    // The code is still good.
    expect(await code(a.staffAction("s-bello", "deactivate", backup))).toBe(
      "ok",
    );
  });

  it("keeps at least one active hospital admin with two-step (409 last_admin)", async () => {
    // An admin who isn't on the list, so "yourself" never applies here.
    const a = mockAdminAs(null);
    await a.staffAction("s-nwosu", "deactivate", GOOD);
    // Dr. Obi is now the only active hospital admin.
    expect(await code(a.staffAction("s-obi", "deactivate", GOOD))).toBe(
      "409 last_admin",
    );
    const obi = await row(a, "s-obi");
    expect(
      await code(
        a.updateStaff(
          "s-obi",
          { version: obi.version, roles: ["clinician"] },
          GOOD,
        ),
      ),
    ).toBe("409 last_admin");
    expect(await code(a.staffAction("s-nwosu", "reactivate", GOOD))).toBe("ok");
    expect(await code(a.staffAction("s-obi", "deactivate", GOOD))).toBe("ok");
  });

  it("a stale version is refused (409 conflict), and an unknown id is 404", async () => {
    const a = director();
    const before = await row(a, "s-bello");
    await a.updateStaff(
      "s-bello",
      { version: before.version, specialty: "Cardiology" },
      GOOD,
    );
    expect(
      await code(
        a.updateStaff(
          "s-bello",
          { version: before.version, specialty: "Surgery" },
          GOOD,
        ),
      ),
    ).toBe("409 conflict");
    expect(await code(a.staffAction("nobody", "deactivate", GOOD))).toBe(
      "404 not_found",
    );
  });

  it("deactivates and reactivates with a code, each recorded in the log", async () => {
    const a = director();
    expect(await code(a.staffAction("s-bello", "deactivate", WRONG))).toBe(
      "403 mfa_invalid",
    );
    expect((await a.staffAction("s-bello", "deactivate", GOOD)).status).toBe(
      "deactivated",
    );
    expect(await code(a.staffAction("s-bello", "deactivate", GOOD))).toBe(
      "409 conflict",
    );
    const back = await a.staffAction("s-bello", "reactivate", GOOD);
    expect(back).toMatchObject({ status: "active", can_review: true });
    const log = (await a.listActivity({ type: "admin" })).events.map(
      (e) => e.kind,
    );
    expect(log.slice(0, 2)).toEqual(["reactivated", "deactivated"]);
  });

  it("deactivating ends Analyst: reactivating needs a fresh grant", async () => {
    const a = director();
    await a.staffAction("s-kemi", "deactivate", GOOD);
    const back = await a.staffAction("s-kemi", "reactivate", GOOD);
    expect(back.roles).toEqual(["clinician"]);
  });

  it("needs two-step turned on (403 mfa_required)", async () => {
    const a = mockAdminAs(DEMO_EMAILS.newAdmin);
    expect(await code(a.staffAction("s-bello", "deactivate", GOOD))).toBe(
      "403 mfa_required",
    );
  });

  it("accepts the demo code, a real authenticator code and a backup code once", async () => {
    const deact = (a: ReturnType<typeof director>, id: string, c: StepUpAuth) =>
      code(a.staffAction(id, "deactivate", c));
    expect(await deact(director(), "s-bello", GOOD)).toBe("ok");
    const real = await totp(MOCK_TOTP_SECRET, ADMIN_NOW);
    expect(await deact(director(), "s-bello", { mfaCode: real })).toBe("ok");
    const c = director();
    const backup = MOCK_BACKUP_CODES[0]!;
    expect(await deact(c, "s-bello", { backupCode: backup })).toBe("ok");
    expect(
      await deact(c, "s-okafor", { backupCode: backup.toLowerCase() }),
    ).toBe("403 mfa_invalid"); // already used
    expect(
      await deact(c, "s-okafor", { backupCode: MOCK_BACKUP_CODES[1]! }),
    ).toBe("ok");
  });

  it("locks after five wrong codes, per admin, for a while (429 mfa_locked)", async () => {
    let t = ADMIN_NOW;
    const stepUp = createStepUp(() => t);
    const as = (email: string) =>
      createMockAdmin({
        now: () => t,
        me: async () => email,
        delayMs: 0,
        stepUp,
      });
    const d = as(DEMO_EMAILS.director);
    for (let i = 0; i < 5; i++)
      expect(await code(d.staffAction("s-bello", "deactivate", WRONG))).toBe(
        "403 mfa_invalid",
      );
    expect(await code(d.staffAction("s-bello", "deactivate", GOOD))).toBe(
      "429 mfa_locked",
    );
    expect(
      await code(
        as(DEMO_EMAILS.hospitalAdmin).staffAction(
          "s-bello",
          "deactivate",
          GOOD,
        ),
      ),
    ).toBe("ok");
    t += 16 * 60_000;
    expect(await code(d.staffAction("s-okafor", "deactivate", GOOD))).toBe(
      "ok",
    );
  });

  it("shares the backup code with sign-in: a step-up spends it and offers the next", async () => {
    clearNewBackupCode();
    const stepUp = createStepUp(() => ADMIN_NOW);
    const auth = createMockAuthClient({ now: () => ADMIN_NOW, stepUp });
    await auth.signIn(DEMO_EMAILS.director, "anything");
    const mk = () =>
      createMockAdmin({
        now: () => ADMIN_NOW,
        me: async () => DEMO_EMAILS.director,
        delayMs: 0,
        stepUp,
      });
    await mk().staffAction("s-bello", "deactivate", {
      backupCode: MOCK_BACKUP_CODES[0],
    });
    // Core's new code comes with the reply: one is ready again.
    expect(pendingBackupCode()).toBe(MOCK_BACKUP_CODES[1]);
    expect((await auth.getSession())!.user.backupCodesLeft).toBe(1);
    clearNewBackupCode();
    expect(
      await code(
        mk().staffAction("s-okafor", "deactivate", {
          backupCode: MOCK_BACKUP_CODES[0],
        }),
      ),
    ).toBe("403 mfa_invalid");
    expect(pendingBackupCode()).toBeNull();
    // The new one works at sign-in.
    await auth.signOut();
    await auth.signIn("mfa@h.org", "pw");
    expect(
      await auth.verifyCode(MOCK_BACKUP_CODES[1], {
        backup: true,
        trustDevice: false,
      }),
    ).toMatchObject({ newBackupCode: MOCK_BACKUP_CODES[2] });
    // Sign-in hands its code back in the reply, never to the step-up slot.
    expect(pendingBackupCode()).toBeNull();
  });
});

describe("the Analyst role (migration 00030's rules)", () => {
  it("grants and removes Analyst with a code, logged as their own kinds", async () => {
    const a = director();
    const okafor = await row(a, "s-okafor");
    const granted = await a.updateStaff(
      "s-okafor",
      { version: okafor.version, roles: ["clinician", "analyst"] },
      GOOD,
    );
    expect((await a.listActivity({})).events[0]).toMatchObject({
      kind: "analyst_granted",
      target: { display_name: "Dr. Okafor" },
      flag: null,
    });
    await a.updateStaff(
      "s-okafor",
      { version: granted.version, roles: ["clinician"] },
      GOOD,
    );
    expect((await a.listActivity({})).events[0]).toMatchObject({
      kind: "analyst_removed",
    });
  });

  it("Analyst without Clinician is 422 not_eligible, before any code", async () => {
    const a = director();
    const okafor = await row(a, "s-okafor");
    expect(
      await code(
        a.updateStaff(
          "s-okafor",
          { version: okafor.version, roles: ["analyst"] },
          WRONG,
        ),
      ),
    ).toBe("422 not_eligible");
  });

  it("someone without two-step can't be an analyst (422 not_eligible)", async () => {
    const a = director();
    const mensah = await row(a, "s-mensah");
    expect(
      await code(
        a.updateStaff(
          "s-mensah",
          { version: mensah.version, roles: ["clinician", "analyst"] },
          GOOD,
        ),
      ),
    ).toBe("422 not_eligible");
  });

  it("refuses with Analysis off (409 analysis_off) and past the cap (409 analyst_cap)", async () => {
    const off = mockAdminAs(DEMO_EMAILS.director, { analysis: "off" });
    const o = await row(off, "s-okafor");
    expect(
      await code(
        off.updateStaff(
          "s-okafor",
          { version: o.version, roles: ["clinician", "analyst"] },
          GOOD,
        ),
      ),
    ).toBe("409 analysis_off");
    const cap = mockAdminAs(DEMO_EMAILS.director, { analystCap: 1 });
    const c = await row(cap, "s-okafor");
    expect(
      await code(
        cap.updateStaff(
          "s-okafor",
          { version: c.version, roles: ["clinician", "analyst"] },
          GOOD,
        ),
      ),
    ).toBe("409 analyst_cap");
    expect(MOCK_ANALYST_CAP).toBeGreaterThan(1);
  });

  it("removing Clinician removes Analyst", async () => {
    const a = director();
    const kemi = await row(a, "s-kemi");
    const next = await a.updateStaff(
      "s-kemi",
      { version: kemi.version, roles: ["clinician", "hospital_admin"] },
      GOOD,
    );
    expect(next.roles).toEqual(["clinician", "hospital_admin"]);
    const k2 = await a.updateStaff(
      "s-kemi",
      { version: next.version, roles: ["hospital_admin"] },
      GOOD,
    );
    expect(k2.roles).toEqual(["hospital_admin"]);
  });
});

describe("hospital settings", () => {
  it("saves a tightening edit without a code, and refuses a stale save", async () => {
    const a = director();
    const s = await a.getSettings();
    const saved = await a.updateSettings(
      { version: s.version, allow_trust_device: false },
      null,
    );
    expect(saved).toMatchObject({
      allow_trust_device: false,
      version: s.version + 1,
    });
    expect(
      await code(
        a.updateSettings({ version: s.version, idle_timeout_minutes: 5 }, null),
      ),
    ).toBe("409 conflict");
    expect(
      await code(
        a.updateSettings(
          { version: saved.version, idle_timeout_minutes: 7 },
          null,
        ),
      ),
    ).toBe("422 validation_failed");
  });

  it("needs a code for an edit that loosens sign-in", async () => {
    const a = director();
    const s = await a.getSettings();
    for (const p of [
      { require_mfa_for_clinicians: false },
      { idle_timeout_minutes: 60 },
    ])
      expect(
        await code(a.updateSettings({ version: s.version, ...p }, null)),
      ).toBe("403 mfa_required");
    expect(
      await code(
        a.updateSettings(
          { version: s.version, idle_timeout_minutes: 60 },
          WRONG,
        ),
      ),
    ).toBe("403 mfa_invalid");
    const saved = await a.updateSettings(
      { version: s.version, idle_timeout_minutes: 60 },
      GOOD,
    );
    expect(saved.idle_timeout_minutes).toBe(60);
    // Trusted devices back on (after switching them off) loosens too.
    const off = await a.updateSettings(
      { version: saved.version, allow_trust_device: false },
      null,
    );
    expect(
      await code(
        a.updateSettings(
          { version: off.version, allow_trust_device: true },
          null,
        ),
      ),
    ).toBe("403 mfa_required");
  });

  it("interactive limits (core 1.51.0): lowering is immediate, raising needs a code, above the ceiling is 422", async () => {
    const a = director();
    const s = await a.getSettings();
    expect(s.interactive?.position).toBe("clarify_and_follow_ups");
    const lower = await a.updateSettings(
      { version: s.version, interactive_follow_ups: 3 },
      null,
    );
    expect(lower.interactive?.limits.follow_ups).toBe(3);
    expect(lower.interactive?.effective.follow_ups).toBe(3);
    expect(
      await code(
        a.updateSettings(
          { version: lower.version, interactive_follow_ups: 5 },
          null,
        ),
      ),
    ).toBe("403 mfa_required");
    // The sample's ceiling on follow-ups is 5: 10 is refused, code or not.
    expect(
      await code(
        a.updateSettings(
          { version: lower.version, interactive_follow_ups: 10 },
          GOOD,
        ),
      ),
    ).toBe("422 validation_failed");
    // Not one of core's choices.
    expect(
      await code(
        a.updateSettings(
          { version: lower.version, interactive_open_hours: 7 },
          null,
        ),
      ),
    ).toBe("422 validation_failed");
    const raised = await a.updateSettings(
      { version: lower.version, interactive_follow_ups: 5 },
      GOOD,
    );
    expect(raised.interactive?.limits.follow_ups).toBe(5);
    expect(SETTINGS_SCHEMA.safeParse(raised).success).toBe(true);
  });

  it("switches interactive consultations off at once, with no code", async () => {
    const a = director();
    const off = await a.switchOffInteractive();
    expect(off.interactive).toMatchObject({
      position: "off",
      effective_position: "off",
      available: false,
    });
    expect(SETTINGS_SCHEMA.safeParse(off).success).toBe(true);
    // Already off: the same answer, nothing new.
    expect((await a.switchOffInteractive()).interactive?.position).toBe("off");
  });

  it("refuses reviewers sharing the specialty: core has no reviewing by specialty", async () => {
    const a = director();
    const s = await a.getSettings();
    expect(
      await code(
        a.updateSettings(
          { version: s.version, reviewers_share_specialty: true } as never,
          null,
        ),
      ),
    ).toBe("422 validation_failed");
  });
});

describe("usage and activity", () => {
  it("gives usage as counts that add up", async () => {
    const u = await director().getUsage("this_month");
    const c = u.confidence;
    expect(c.high + c.caution + c.review + c.failed).toBe(u.consultations);
    expect(u.by_specialty.reduce((n, s) => n + s.consultations, 0)).toBe(
      u.consultations,
    );
  });

  it("pages the activity log and filters it; core sends no device, count or flag", async () => {
    const a = director();
    const first = await a.listActivity({});
    expect(first.events).toHaveLength(50);
    expect(first.next_cursor).not.toBeNull();
    const second = await a.listActivity({ cursor: first.next_cursor! });
    expect(second.events[0]!.id).not.toBe(first.events[0]!.id);
    for (const e of first.events)
      expect(e).toMatchObject({ device: null, count: null, flag: null });
    expect((await a.listActivity({ flagged: true })).events).toEqual([]);
    const okafor = (await a.listActivity({ person: "okafor" })).events;
    expect(okafor.length).toBeGreaterThan(0);
    expect(
      okafor.every((e) =>
        `${e.actor?.display_name} ${e.target?.display_name}`.includes("Okafor"),
      ),
    ).toBe(true);
  });

  it("audit events appear in Activity, in time order", async () => {
    resetAudit();
    recordAudit({
      at: new Date(ADMIN_NOW - 60_000).toISOString(),
      type: "security",
      kind: "analysis_patients_viewed",
      actor: { display_name: "Dr. Kemi Adeyemi" },
      target: null,
      specialty: null,
      confidence: null,
      device: null,
      count: null,
      flag: null,
    });
    const { events } = await director().listActivity({});
    expect(events.some((e) => e.kind === "analysis_patients_viewed")).toBe(
      true,
    );
    const times = events.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    resetAudit();
  });

  it("lists the three alert settings changes in sample Activity", async () => {
    const { events } = await mockAdminAs(
      DEMO_EMAILS.hospitalAdmin,
    ).listActivity({
      type: "admin",
    });
    const kinds = events.map((e) => e.kind);
    for (const k of [
      "alert_units_changed",
      "alert_rules_changed",
      "alert_recipients_changed",
    ])
      expect(kinds).toContain(k);
  });

  it("oversees waiting corrections without clinical content; none assigned or reminded yet", async () => {
    const a = director();
    const o = await a.getOversight();
    expect(o.items.map((i) => i.ref)).toEqual(["C-118", "C-117", "C-116"]);
    for (const i of o.items) {
      expect(i.assigned_to).toBeNull();
      expect(i.reminded_at).toBeNull();
    }
    // Every active clinician but the suggester.
    expect(o.items[0]!.eligible_reviewers).toBe(9);
    expect(JSON.stringify(o)).not.toMatch(
      /question|diagnosis|response|symptom/i,
    );
    const reviewers = await a.listEligibleReviewers("c-118");
    expect(reviewers.map((r) => r.display_name)).not.toContain("Dr. Reyes");
    expect(await code(a.listEligibleReviewers("c-999"))).toBe("404 not_found");
  });
});

describe("usage alerts: core's block (sample, at 16 Oct)", () => {
  const alertsOf = async (p: "this_month" | "last_month" | "last_90_days") =>
    (await director().getUsage(p)).alerts as UsageAlertsOut;

  it("splits the total by severity, category and handling, guarded", async () => {
    for (const p of ["this_month", "last_month", "last_90_days"] as const) {
      const a = await alertsOf(p);
      for (const set of [a.by_severity, a.by_category, a.by_handling]) {
        const parts = Object.values(set);
        const shownSum = parts.reduce((n, g) => n + (g.value ?? 0), 0);
        const hiddenParts = parts.filter((g) => g.suppressed).length;
        expect(
          hiddenParts === 0 ? shownSum : shownSum <= a.total.value!,
          p,
        ).toBe(hiddenParts === 0 ? a.total.value : true);
        // Never exactly one hidden part: it could be worked out.
        expect(hiddenParts, p).not.toBe(1);
      }
    }
  });

  it("never sends a small number: hidden groups come as null", async () => {
    for (const p of ["this_month", "last_month", "last_90_days"] as const) {
      const a = await alertsOf(p);
      const all = [
        a.total,
        ...Object.values(a.by_severity),
        ...Object.values(a.by_category),
        ...Object.values(a.by_route),
        ...Object.values(a.by_handling),
      ];
      for (const g of all) {
        if (g.suppressed) expect(g.value).toBeNull();
        else expect(g.value === 0 || g.value! >= SMALL_GROUP_MIN, p).toBe(true);
      }
    }
  });

  it("can have no record source, fail, or hide a set, for tests", async () => {
    expect(
      (await mockAdminWith("off").getUsage("this_month")).alerts,
    ).toBeNull();
    expect(
      (await mockAdminWith("unavailable").getUsage("this_month")).alerts,
    ).toEqual({
      unavailable: true,
    });
    const edge = (await mockAdminWith("edge").getUsage("this_month"))
      .alerts as UsageAlertsOut;
    expect(edge.by_severity.critical).toEqual({
      value: null,
      suppressed: true,
    });
    expect(edge.by_severity.urgent).toEqual({ value: null, suppressed: true });
    expect(edge.by_route.named).toEqual({ value: null, suppressed: true });
  });
});

describe("invites, resets, removal and reminders (core 1.33.0)", () => {
  const D = 86_400_000;

  it("invites in core's order: roles, then the code, then each address", async () => {
    const a = director();
    const ok: InviteIn = {
      emails: ["n.ade@pilot-hospital.example"],
      roles: ["clinician"],
    };
    const analyst = ["clinician", "analyst"] as unknown as InviteIn["roles"];
    expect(await code(a.inviteStaff({ ...ok, roles: analyst }, WRONG))).toBe(
      "422 not_eligible",
    );
    expect(await code(a.inviteStaff({ ...ok, roles: [] }, GOOD))).toBe(
      "422 validation_failed",
    );
    expect(await code(a.inviteStaff({ ...ok, emails: [] }, GOOD))).toBe(
      "422 validation_failed",
    );
    expect(await code(a.inviteStaff(ok, WRONG))).toBe("403 mfa_invalid");
    const r = await a.inviteStaff(
      {
        emails: [
          "N.Ade@pilot-hospital.example",
          "n.ade@pilot-hospital.example",
          "k.mensah@pilot-hospital.example",
          DEMO_EMAILS.platformAdmin,
          "oops",
        ],
        roles: ["clinician", "hospital_admin"],
        specialty: "Paediatrics",
      },
      GOOD,
    );
    expect(r.skipped).toEqual([
      { email: "n.ade@pilot-hospital.example", reason: "duplicate" },
      { email: "k.mensah@pilot-hospital.example", reason: "already_staff" },
      // In use outside this hospital: never says where.
      { email: DEMO_EMAILS.platformAdmin, reason: "not_available" },
      { email: "oops", reason: "invalid_email" },
    ]);
    expect(r.invited).toHaveLength(1);
    const { staff: row, link } = r.invited[0]!;
    // Core's own shape, link and all.
    expect(
      INVITE_OUT_SCHEMA.safeParse({
        invited: r.invited.map((i) => ({ ...i.staff, link: i.link })),
        skipped: r.skipped,
      }).success,
    ).toBe(true);
    expect(row).toMatchObject({
      email: "n.ade@pilot-hospital.example",
      // Core marks an invite only by invited_at.
      status: "active",
      issues: [],
      roles: ["clinician", "hospital_admin"],
      specialty: "Paediatrics",
      can_review: false,
      sign_in: null,
      invited_at: new Date(ADMIN_NOW).toISOString(),
      invite_expires_at: new Date(ADMIN_NOW + 3 * D).toISOString(),
    });
    expect(link?.url).toBe("/reset-password?token=demo");
    expect((await a.listStaff()).map((s) => s.id)).toContain(row.id);
  });

  it("an invite expires after 3 days and a new one starts again", async () => {
    let t = ADMIN_NOW;
    const a = createMockAdmin({
      now: () => t,
      me: async () => DEMO_EMAILS.director,
      delayMs: 0,
    });
    const r = await a.inviteStaff(
      { emails: ["n.ade@pilot-hospital.example"], roles: ["clinician"] },
      GOOD,
    );
    const id = r.invited[0]!.staff.id;
    t += 8 * D;
    // Expired: the expiry is in the past; still no issue or status.
    const expired = await row(a, id);
    expect(expired.status).toBe("active");
    expect(expired.issues).toEqual([]);
    expect(Date.parse(expired.invite_expires_at!)).toBeLessThan(t);
    // Not active people's actions: no password reset, reminder or two-step reset.
    expect(await code(a.sendLink(id, "password-reset", GOOD))).toBe(
      "409 conflict",
    );
    expect(await code(a.staffAction(id, "reset-mfa", GOOD))).toBe(
      "409 conflict",
    );
    expect(await code(a.sendLink("s-bello", "resend-invite", GOOD))).toBe(
      "409 conflict",
    );
    const again = await a.sendLink(id, "resend-invite", GOOD);
    expect(
      STAFF_WITH_LINK_SCHEMA.safeParse({ ...again.staff, link: again.link })
        .success,
    ).toBe(true);
    expect(again.staff.invite_expires_at).toBe(
      new Date(t + 3 * D).toISOString(),
    );
    // Removing an invited person cancels the invite.
    await a.removeStaff(id, GOOD);
    expect((await a.listStaff()).some((s) => s.id === id)).toBe(false);
  });

  it("a password reset: never your own, only an active person, with a 30-minute link", async () => {
    const a = director();
    expect(await code(a.sendLink("s-obi", "password-reset", GOOD))).toBe(
      "403 self_change",
    );
    expect(await code(a.sendLink("s-eze", "password-reset", GOOD))).toBe(
      "409 conflict",
    );
    expect(await code(a.sendLink("s-bello", "password-reset", WRONG))).toBe(
      "403 mfa_invalid",
    );
    const r = await a.sendLink("s-bello", "password-reset", GOOD);
    expect(r.staff.id).toBe("s-bello");
    expect(r.link?.expires_at).toBe(
      new Date(ADMIN_NOW + 30 * 60_000).toISOString(),
    );
  });

  it("resets two-step only where it is set up; they then need to set it up", async () => {
    const a = director();
    expect(await code(a.staffAction("s-mensah", "reset-mfa", GOOD))).toBe(
      "409 conflict",
    );
    expect(await code(a.staffAction("s-okafor", "reset-mfa", GOOD))).toBe(
      "409 conflict",
    );
    expect(await code(a.staffAction("s-obi", "reset-mfa", GOOD))).toBe(
      "403 self_change",
    );
    const r = await a.staffAction("s-bello", "reset-mfa", GOOD);
    expect(r.issues).toContain("mfa_not_set_up");
    expect(STAFF_SCHEMA.safeParse(r).success).toBe(true);
  });

  it("reminds about two-step once a day, only someone who needs it", async () => {
    let t = ADMIN_NOW;
    const a = createMockAdmin({
      now: () => t,
      me: async () => DEMO_EMAILS.director,
      delayMs: 0,
    });
    expect(await code(a.remindStaff("s-bello"))).toBe("409 conflict");
    expect((await a.remindStaff("s-mensah")).id).toBe("s-mensah");
    expect(await code(a.remindStaff("s-mensah"))).toBe("429 rate_limited");
    t += D;
    expect(await code(a.remindStaff("s-mensah"))).toBe("ok");
  });

  it("removes for good: never yourself or the last admin, with the code", async () => {
    const a = director();
    expect(await code(a.removeStaff("s-obi", GOOD))).toBe("403 self_change");
    expect(await code(a.removeStaff("s-bello", WRONG))).toBe("403 mfa_invalid");
    expect((await a.listStaff()).some((s) => s.id === "s-bello")).toBe(true);
    await a.removeStaff("s-bello", GOOD);
    expect((await a.listStaff()).some((s) => s.id === "s-bello")).toBe(false);
    expect(await code(a.removeStaff("s-bello", GOOD))).toBe("404 not_found");
  });

  it("reminds and assigns reviewers as core does", async () => {
    let t = ADMIN_NOW;
    const a = createMockAdmin({
      now: () => t,
      me: async () => DEMO_EMAILS.director,
      delayMs: 0,
    });
    await a.remindReviewers("c-117");
    expect(await code(a.remindReviewers("c-117"))).toBe("429 rate_limited");
    t += 60 * 60_000;
    expect(await code(a.remindReviewers("c-117"))).toBe("ok");
    expect(await code(a.remindReviewers("c-999"))).toBe("404 not_found");
    // The suggester can't review it.
    expect(await code(a.assignReviewer("c-118", "s-reyes"))).toBe(
      "422 not_eligible",
    );
    await a.assignReviewer("c-118", "s-udo");
    let o = await a.getOversight();
    const item = (ref: string) => o.items.find((i) => i.ref === ref)!;
    expect(item("C-118").assigned_to).toEqual({ display_name: "Dr. Udo" });
    expect(item("C-117").reminded_at).toBe(new Date(t).toISOString());
    await a.assignReviewer("c-118", null);
    o = await a.getOversight();
    expect(item("C-118").assigned_to).toBeNull();
  });
});

describe("Paste your clinical notes (core 1.54.0)", () => {
  it("is on in the demo and turns off at once, with no code", async () => {
    const a = mockAdminAs(DEMO_EMAILS.director);
    expect((await a.getSettings()).notes_input).toEqual({ enabled: true });
    const off = await a.switchOffNotesInput();
    expect(off.notes_input).toEqual({ enabled: false });
    expect(SETTINGS_SCHEMA.safeParse(off).success).toBe(true);
    // Already off: the same answer.
    expect((await a.switchOffNotesInput()).notes_input).toEqual({
      enabled: false,
    });
  });
});
