"use client";
import { CheckCircle2, CircleAlert, Link2Off } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import {
  INTERACTIVE_LIMITS,
  interactiveField,
  loosensSignIn,
  needsStepUp,
  type HospitalSettingsOut,
  type InteractiveField,
  type SettingsEditable,
  type SettingsPatchIn,
  type SsoStatus,
} from "@/lib/api/admin-contract";
import {
  isMfaRequired,
  useHospitalSettings,
  useUpdateSettings,
} from "@/lib/admin-queries";
import { ApiError } from "@/lib/api/errors";
import { NOT_AVAILABLE, adminError, type AdminError } from "@/lib/admin/errors";
import { useOnline } from "@mhai/ui/hooks/use-online";
import { UnsavedGuard } from "../states/unsaved-guard";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { Chip } from "@mhai/ui/chip";
import { Skeleton } from "@mhai/ui/skeleton";
import { Switch } from "@mhai/ui/switch";
import { useToast } from "@mhai/ui/toast";
import { AdminFrame } from "./admin-frame";
import {
  IC_TITLE,
  InteractiveSection,
  hasInteractive,
} from "./interactive-settings";
import {
  hasNotesInput,
  NOTES_SETTINGS_TITLE,
  NotesInputSection,
} from "./notes-input-settings";
import { StepUpDialog } from "./step-up-fields";

type Changes = Partial<SettingsEditable> &
  Partial<Record<InteractiveField, number>>;
const KEYS: readonly (keyof SettingsEditable)[] = [
  "review_overdue_hours",
  "require_mfa_for_clinicians",
  "idle_timeout_minutes",
  "allow_trust_device",
];

/** Only values that differ from what's saved, with the version (R7). */
export function settingsPatch(
  data: HospitalSettingsOut,
  changes: Changes,
): SettingsPatchIn | null {
  const p: SettingsPatchIn = { version: data.version };
  for (const k of KEYS) {
    const v = changes[k];
    if (v !== undefined && v !== data[k]) Object.assign(p, { [k]: v });
  }
  // The interactive consultation limits (core 1.51.0), against the
  // hospital's saved choices.
  const ic = data.interactive;
  if (ic)
    for (const k of INTERACTIVE_LIMITS) {
      const f = interactiveField(k);
      const v = changes[f];
      if (v !== undefined && v !== ic.limits[k]) p[f] = v;
    }
  return Object.keys(p).length > 1 ? p : null;
}

const SSO: Record<
  SsoStatus,
  { label: string; tone: "ok" | "muted" | "warn"; Icon: typeof CheckCircle2 }
> = {
  connected: { label: "Connected", tone: "ok", Icon: CheckCircle2 },
  not_set_up: { label: "Not set up", tone: "muted", Icon: Link2Off },
  error: { label: "Needs attention", tone: "warn", Icon: CircleAlert },
};

const hours = (n: number) => (n === 1 ? "1 hour" : `${n} hours`);

function Setting({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3.5 first:border-t-0">
      <div className="min-w-0 flex-1 basis-[240px]">
        <div className="text-[14px] font-semibold">{title}</div>
        <p className="text-[12.5px] text-ink-3">{sub}</p>
      </div>
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="card-v3 px-[22px] py-4">
      <h3
        id={id}
        className="mb-1 text-[11px] font-semibold uppercase tracking-[.1em] text-mint"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

const select =
  "min-h-11 rounded-xl border border-lilac-2 bg-white px-3 text-[14px] focus-visible:outline-2 focus-visible:outline-mint-deep";

/** Whether a patch changes only the interactive consultation limits. */
const onlyInteractive = (p: SettingsPatchIn) =>
  Object.keys(p).every((k) => k === "version" || k.startsWith("interactive_"));

/** A refusal of a limit above Measured Health's (lowered meanwhile). */
const ABOVE_LIMIT: [string, string] = [
  "A limit is above what Measured Health allows",
  "Measured Health may have lowered it just now. We've loaded the latest limits; check them and save again.",
];

/** Hospital settings (hospital-admin.html tab 4). */
export function SettingsView() {
  const q = useHospitalSettings();
  const save = useUpdateSettings();
  const toast = useToast();
  const online = useOnline();
  const overdueId = useId();
  const idleId = useId();
  const offlineId = useId();
  const [changes, setChanges] = useState<Changes>({});
  const [error, setError] = useState<AdminError | null>(null);
  const [confirming, setConfirming] = useState(false);

  const failed = q.isError ? adminError(q.error) : null;
  const retry = failed && (
    <div className="mb-4">
      <Banner tone="bad" title={failed.title}>
        {failed.body}
        <span className="mt-2 block">
          <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
            Try again
          </Button>
        </span>
      </Banner>
    </div>
  );

  if (!q.data)
    return (
      <AdminFrame title="Hospital settings">
        {retry}
        {q.isPending && !q.isError && q.fetchStatus === "paused" ? (
          <div
            role="status"
            className="card-v3 p-6 text-center text-[14px] text-ink-2"
          >
            You&apos;re offline. Settings will load when you reconnect.
          </div>
        ) : q.isError ? null : (
          <Skeleton className="h-96 rounded-2xl" />
        )}
      </AdminFrame>
    );

  const data = q.data;
  const value = <K extends keyof SettingsEditable>(k: K): SettingsEditable[K] =>
    (changes[k] ?? data[k]) as SettingsEditable[K];
  const icValue = (f: InteractiveField): number => {
    const k = INTERACTIVE_LIMITS.find((l) => interactiveField(l) === f)!;
    return changes[f] ?? data.interactive?.limits[k] ?? 0;
  };
  const setIc = (f: InteractiveField, v: number) => {
    setError(null);
    setChanges((c) => ({ ...c, [f]: v }));
  };
  const set = <K extends keyof SettingsEditable>(
    k: K,
    v: SettingsEditable[K],
  ) => {
    setError(null);
    setChanges((c) => ({ ...c, [k]: v }));
  };
  const patch = settingsPatch(data, changes);
  const sso = SSO[data.sso.status];

  // Two-step for clinicians off, trusted devices on, a longer timeout or a
  // higher interactive limit: core asks for the admin's code (step-up).
  const loosens = patch !== null && needsStepUp(data, patch);
  const signIn = patch !== null && loosensSignIn(data, patch);
  const saved = () => {
    const icOnly = patch !== null && onlyInteractive(patch);
    setChanges({});
    toast.show({
      title: "Settings saved",
      body: icOnly
        ? "They apply from the next question."
        : "They apply at each person's next sign-in.",
      tone: "ok",
    });
  };
  /** A refusal in plain words: a limit above the ceiling says so. */
  const explain = (e: unknown): AdminError => {
    const base = adminError(e);
    return e instanceof ApiError &&
      e.code === "validation_failed" &&
      patch !== null &&
      INTERACTIVE_LIMITS.some((k) => interactiveField(k) in patch)
      ? { ...base, title: ABOVE_LIMIT[0], body: ABOVE_LIMIT[1] }
      : base;
  };
  const refused = (e: AdminError) =>
    // Their values load underneath; yours stay on top (R7).
    setError(
      e.stale
        ? {
            ...e,
            title: "Someone else saved the settings just now",
            body: "Another admin changed these settings. We've loaded their latest values; your changes are kept. Check them and save again.",
          }
        : e,
    );

  function submit() {
    if (!patch || !online) return;
    setError(null);
    if (loosens) return setConfirming(true);
    save.mutate(
      { p: patch, auth: null },
      {
        onSuccess: saved,
        onError: (e) => {
          // Core counts it as a loosening after all (a limit saved meanwhile
          // was lower): ask for the code, as for any raise.
          if (isMfaRequired(e)) {
            save.reset();
            return setConfirming(true);
          }
          refused(explain(e));
        },
      },
    );
  }

  return (
    <AdminFrame title="Hospital settings">
      <div className="flex max-w-[760px] flex-col gap-4">
        {retry}
        <Section title="Corrections review">
          <Setting
            title={<label htmlFor={overdueId}>Flag as overdue after</label>}
            sub="It shows red in the review queue"
          >
            <select
              id={overdueId}
              className={select}
              value={value("review_overdue_hours")}
              onChange={(e) =>
                set("review_overdue_hours", Number(e.target.value))
              }
            >
              {data.limits.review_overdue_hours.map((h) => (
                <option key={h} value={h}>
                  {hours(h)}
                </option>
              ))}
            </select>
          </Setting>
          <Setting
            title="Reviewers must share the specialty"
            sub="Off: any clinician except the person who suggested it can review. Reviewing by specialty isn't in MHAI yet."
          >
            <Chip tone="muted">{NOT_AVAILABLE}</Chip>
          </Setting>
        </Section>

        <Section title="Security">
          <Setting
            title="Require two-step verification for clinicians"
            sub="Hospital admins always need it. Turning it off needs your two-step code."
          >
            <Switch
              label="Require two-step verification for clinicians"
              checked={value("require_mfa_for_clinicians")}
              onChange={(v) => set("require_mfa_for_clinicians", v)}
            />
          </Setting>
          <Setting
            title={<label htmlFor={idleId}>Sign out after inactivity</label>}
            sub="Shared ward computers: keep this short. A longer time needs your two-step code."
          >
            <select
              id={idleId}
              className={select}
              value={value("idle_timeout_minutes")}
              onChange={(e) =>
                set("idle_timeout_minutes", Number(e.target.value))
              }
            >
              {data.limits.idle_timeout_minutes.map((m) => (
                <option key={m} value={m}>
                  {m >= 60 && m % 60 === 0
                    ? `${m / 60} hour${m === 60 ? "" : "s"}`
                    : `${m} min`}
                </option>
              ))}
            </select>
          </Setting>
          <Setting
            title='Allow "trust this device"'
            sub="Skips two-step for 30 days on a personal device. Turning it on needs your two-step code."
          >
            <Switch
              label='Allow "trust this device"'
              checked={value("allow_trust_device")}
              onChange={(v) => set("allow_trust_device", v)}
            />
          </Setting>
        </Section>

        {hasInteractive(data) && (
          <Section title={IC_TITLE}>
            <InteractiveSection
              data={data}
              value={icValue}
              set={setIc}
              online={online}
            />
          </Section>
        )}

        {hasNotesInput(data) && (
          <Section title={NOTES_SETTINGS_TITLE}>
            <NotesInputSection data={data} online={online} />
          </Section>
        )}

        <Section title="Sign-in">
          <Setting
            title="Hospital single sign-on"
            sub={
              data.sso.domain
                ? data.sso.status === "connected"
                  ? `Connected to ${data.sso.domain} · managed by Measured Health`
                  : `Domain: ${data.sso.domain} · managed by Measured Health`
                : "Managed by Measured Health"
            }
          >
            <Chip tone={sso.tone}>
              <sso.Icon aria-hidden className="size-3.5" />
              {sso.label}
            </Chip>
          </Setting>
          {data.allowed_email_domains.length > 0 && (
            <Setting title="Allowed email domains" sub="For staff accounts">
              <span className="flex flex-wrap gap-1.5 font-mono text-[12.5px] [overflow-wrap:anywhere]">
                {data.allowed_email_domains.map((d) => (
                  <span key={d} className="rounded-lg bg-bg px-2 py-1">
                    {d}
                  </span>
                ))}
              </span>
            </Setting>
          )}
          <p className="pt-1 text-[12px] text-ink-3">
            Measured Health sets these up. Contact them to change how people
            sign in.
          </p>
        </Section>

        {error && (
          <Banner tone="bad" title={error.title}>
            {error.body}
          </Banner>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!patch || !online || save.isPending}
            aria-describedby={online ? undefined : offlineId}
            onClick={submit}
          >
            {save.isPending && !confirming ? "Saving…" : "Save changes"}
          </Button>
          {patch && (
            <Button
              variant="ghost"
              onClick={() => {
                setChanges({});
                setError(null);
              }}
            >
              Undo changes
            </Button>
          )}
          <span
            id={online ? undefined : offlineId}
            className="text-[12.5px] text-ink-3"
          >
            {online
              ? "Changes are logged and apply at each person's next sign-in."
              : "You're offline. Saving needs a connection."}
          </span>
        </div>
      </div>
      {confirming && patch && (
        <StepUpDialog
          title={
            signIn
              ? "Save settings that loosen sign-in?"
              : "Save higher limits?"
          }
          keepLabel="Cancel"
          confirmLabel="Save changes"
          confirmVariant="primary"
          blockedTitle="Turn on two-step verification in Profile & security to change these settings."
          offline={!online}
          send={(auth) => save.mutateAsync({ p: patch, auth })}
          explain={explain}
          reset={save.reset}
          onKeep={() => setConfirming(false)}
          onDone={() => {
            setConfirming(false);
            saved();
          }}
          onStale={(e) => {
            setConfirming(false);
            refused(e);
          }}
        >
          {signIn ? (
            <p>
              These changes make signing in easier, so they need your two-step
              code. They apply at each person&apos;s next sign-in.
            </p>
          ) : (
            <p>
              Raising a limit on follow-up questions needs your two-step code.
              It applies from the next question.
            </p>
          )}
        </StepUpDialog>
      )}
      <UnsavedGuard
        dirty={patch !== null}
        onDiscard={() => setChanges({})}
        title="Leave without saving?"
        body="Your changes to the hospital settings will be lost."
      />
    </AdminFrame>
  );
}
