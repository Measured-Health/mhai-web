import type { MfaReplace, StepUpCode } from "@mhai/api-client/mfa-replace";

export type Role =
  | "clinician"
  | "hospital_admin"
  | "admin"
  | "auditor"
  | "researcher"
  | "analyst";

/** The signed-in person, as the UI shows them. Fields the API doesn't have yet are null. */
export interface User {
  username: string;
  email: string | null;
  /** Short name for the sidebar and greetings, e.g. "Dr. Reyes". */
  displayName: string;
  fullName: string | null;
  /** Every role the person holds. Clinician and hospital admin combine (R1). */
  roles: Role[];
  /** Job title from hospital records, e.g. "Attending physician". */
  roleTitle: string | null;
  specialty: string | null;
  hospital: string | null;
  mfaEnabled: boolean;
  /** Backup codes ready to use (one; 0 when it needs remaking), or null when unknown. */
  backupCodesLeft: number | null;
  /**
   * The hospital's idle sign-out, in minutes (lib/auth/idle.ts). Absent in
   * sessions sealed before it was kept: the default then.
   */
  idleMinutes?: number;
  /**
   * Switches the API turned on for this person. Absent means off. `named`
   * (Plan 11) is present only when on: the API's `named_access` is true,
   * Analysis is on and the named sign-off key is set. `notes` ("Paste your
   * clinical notes", core 1.54.0) is present only when the API's
   * `notes_input` is true: a clinician with two-step on, at a hospital
   * Measured Health switched it on for.
   */
  features?: { analysis: boolean; named?: boolean; notes?: boolean };
}

/** First sign-in steps still to do, in this order. */
export type FirstStep = "terms" | "password" | "mfa";

export type SignInResult =
  | {
      status: "signed_in";
      user: User;
      steps: FirstStep[];
      /** Core's new backup code, when a backup code signed in: shown once. */
      newBackupCode?: string;
    }
  | { status: "mfa_required" };

/** What the current backend supports. The UI hides anything that's false. */
export interface Capabilities {
  /** "Continue with hospital account" (single sign-on). */
  sso: boolean;
  /** Sign in with a work email (otherwise a username). */
  emailLogin: boolean;
  passwordReset: boolean;
  /** Active devices, sign out one, sign out everywhere. */
  devices: boolean;
  trustDevice: boolean;
}

export const AUTH_ERROR_CODES = [
  "invalid_credentials",
  "locked",
  "mfa_invalid",
  "mfa_expired",
  "rate_limited",
  "weak_password",
  "wrong_password",
  "link_expired",
  "session_expired",
  "sso_failed",
  "unavailable",
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    /** Only when the backend says so; never guessed. */
    readonly attemptsLeft?: number,
    /**
     * A backup code was spent before the refusal: core's new one, to show
     * once (memory only, never logged; the message is only the code).
     */
    readonly newBackupCode?: string,
  ) {
    super(code);
    this.name = "AuthError";
  }
}

export interface Device {
  id: string;
  /** e.g. "Chrome on Windows · Ward 4 PC" */
  label: string;
  place: string | null;
  /** Null when the API's time can't be read: the UI hides it. */
  lastActiveAt: number | null;
  current: boolean;
}

export interface MfaSetup {
  otpauthUri: string;
  /** The same secret as text, for "Can't scan?". */
  secret: string;
  /** The account's one backup code, shown once. */
  backupCode: string;
}

/**
 * `MfaReplace`: a new authenticator app's key while two-step moves to it,
 * held in the dialog's state only until the move ends or is cancelled.
 * `StepUpCode`: the app's code or a backup code, as the API takes it.
 */
export type { MfaReplace, StepUpCode };

/** Who is signed in, and the first sign-in steps they still owe. */
export interface Session {
  user: User;
  steps: FirstStep[];
}

export interface AuthClient {
  readonly capabilities: Capabilities;
  getSession(): Promise<Session | null>;
  signIn(login: string, password: string): Promise<SignInResult>;
  signInWithHospital(): Promise<SignInResult>;
  verifyCode(
    code: string,
    opts: { backup: boolean; trustDevice: boolean },
  ): Promise<SignInResult>;
  /** Finishes hospital sign-on with the one-time code from the return URL. */
  completeHospitalSignIn(code: string): Promise<SignInResult>;
  /** `forgetDraft`: a manual sign-out, which deletes the kept draft too. */
  signOut(opts?: { forgetDraft?: boolean }): Promise<void>;
  acceptTerms(): Promise<void>;
  /** `current` is the temporary password during first sign-in (core needs it). */
  changePassword(current: string, next: string): Promise<void>;
  startMfaSetup(): Promise<MfaSetup>;
  confirmMfaSetup(code: string): Promise<void>;
  /**
   * Makes a new backup code, confirmed with the person's two-step code or
   * their current backup code (core's step-up); returns it, shown once.
   * The old one stops working. Refusals are `ApiError`s (status and code),
   * like other step-ups.
   */
  regenerateBackupCode(
    code: { mfa_code: string } | { backup_code: string },
    idempotencyKey: string,
  ): Promise<string>;
  /**
   * Starts moving two-step to a new authenticator app, confirmed with the
   * current app's code or a backup code. The current app keeps working
   * until `confirmMfaReplace`. Refusals are `ApiError`s (status and code).
   */
  startMfaReplace(
    code: StepUpCode,
    idempotencyKey: string,
  ): Promise<MfaReplace>;
  /**
   * Finishes it with a code from the new app: the old app stops working and
   * remembered devices are signed out. 409 `conflict`: nothing is waiting
   * any more (over 15 minutes), so start again.
   */
  confirmMfaReplace(code: string, idempotencyKey: string): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  /**
   * Chooses a password with a reset or invite link. Says which app the
   * account signs in to: a platform team member's invite opens this page
   * too, but they sign in to the platform admin app.
   */
  resetPassword(token: string, next: string): Promise<PasswordSaved>;
  listDevices(): Promise<Device[]>;
  signOutDevice(id: string): Promise<void>;
  signOutEverywhere(): Promise<void>;
  /**
   * Tells the server the person is active, so its idle clock agrees with
   * the screen's. `session_expired` when the session is already over.
   * Absent in clients with no server session (nothing to keep alive).
   */
  keepAlive?(): Promise<void>;
}

/** Measured Health's own staff: they use the platform admin app, never this one. */
const PLATFORM_ROLES: readonly Role[] = ["admin", "auditor"];

/** Roles from a value that may predate `roles` (be defensive: never crash). */
const rolesOf = (u: User | null): Role[] =>
  Array.isArray(u?.roles) ? u.roles : [];

export const isPlatformAccount = (u: User | null) =>
  rolesOf(u).some((r) => PLATFORM_ROLES.includes(r));

/** The clinical side: a clinician who isn't a platform account (R1). */
export const isClinical = (u: User | null) =>
  !isPlatformAccount(u) && rolesOf(u).includes("clinician");

/** The hospital admin side (spec §5.6). */
export const isHospitalAdmin = (u: User | null) =>
  !isPlatformAccount(u) && rolesOf(u).includes("hospital_admin");

/** A hospital admin who isn't a clinician: no clinical screens at all (R3). */
export const isAdminOnly = (u: User | null) =>
  isHospitalAdmin(u) && !isClinical(u);

/** Whether the Analysis switch is on for this person (absent means off). */
export const analysisOn = (u: User | null) => u?.features?.analysis === true;

/**
 * Analysis: a hospital admin, or a clinician who holds the analyst role,
 * when the switch is on. Never a platform account.
 */
export const canUseAnalysis = (u: User | null) =>
  !isPlatformAccount(u) &&
  analysisOn(u) &&
  (isHospitalAdmin(u) || (isClinical(u) && rolesOf(u).includes("analyst")));

/**
 * Named access (Plan 11): someone who can use Analysis, with the named
 * switch on for them (the demo; live, the API's flag and the sign-off key). Whether names
 * ever show is still the backend's call.
 */
export const canUseNamedAccess = (u: User | null) =>
  canUseAnalysis(u) && u?.features?.named === true;

/** The Named access page (clearance letters): hospital admins only. */
export const canOpenNamedAccess = (u: User | null) =>
  isHospitalAdmin(u) && canUseNamedAccess(u);

export type Area = "clinical" | "admin" | "analysis";

export const canUse = (u: User | null, area: Area) =>
  area === "clinical"
    ? isClinical(u)
    : area === "admin"
      ? isHospitalAdmin(u)
      : canUseAnalysis(u);

/** The hospital admin side's first screen (R2). */
export const ADMIN_HOME = "/admin/staff";

/** "Dr. Reyes" → "DR"; "Ana Maria Reyes" → "AM". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/**
 * Where to sign in after a password is chosen with a link. Known only to
 * the link's holder, after the link worked: it never says whether an
 * email has an account. `signInUrl` is the platform admin app's sign-in
 * page when this deployment knows its address (PLATFORM_APP_URL).
 */
export type PasswordSaved =
  { app: "clinical" } | { app: "platform"; signInUrl: string | null };

/** Reads the BFF's reply; anything unexpected is the clinical app's. */
export function readPasswordSaved(r: unknown): PasswordSaved {
  const o = (r ?? {}) as { app?: unknown; signInUrl?: unknown };
  if (o.app !== "platform") return { app: "clinical" };
  let url: string | null = null;
  if (typeof o.signInUrl === "string") {
    try {
      const u = new URL(o.signInUrl);
      if (u.protocol === "https:" || u.protocol === "http:") url = u.href;
    } catch {
      url = null;
    }
  }
  return { app: "platform", signInUrl: url };
}
