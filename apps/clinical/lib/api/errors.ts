import { ApiError } from "@mhai/api-client/errors";
import type { AlertHandledOut } from "./alerts-contract";

export { ApiError };

/** 409 `already_handled`: someone else acknowledged or dismissed the alert first (R7). */
export class AlertHandledError extends ApiError {
  constructor(readonly handled: AlertHandledOut) {
    super(409, "already_handled");
    this.name = "AlertHandledError";
  }
}

export const isAlertHandled = (e: unknown): e is AlertHandledError =>
  e instanceof AlertHandledError;

/**
 * 409 `hospital_not_active` (core 1.46.0): the clinician's hospital is still
 * being set up (`setup_incomplete`), so a question, feedback or patient
 * lookup is refused. The session stands: never a sign-out. Measured Health
 * switches the hospital on from the platform app.
 */
export const HOSPITAL_NOT_ACTIVE = "hospital_not_active";

export const isHospitalNotActive = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 409 && e.code === HOSPITAL_NOT_ACTIVE;

/** What the app says for `hospital_not_active`: plain words, no code. */
export const HOSPITAL_NOT_ACTIVE_TITLE =
  "Your hospital isn't switched on for consultations yet";
export const HOSPITAL_NOT_ACTIVE_BODY =
  "Measured Health switches it on when setup is finished.";
