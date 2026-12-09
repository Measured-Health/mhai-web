// A hospital's "Paste your clinical notes" (core openapi 1.54.0,
// `HospitalNotesInput`; core design 2026-12-08, §3.3): clinicians paste
// their notes and MHAI fills the question form from them. Off by default
// for every hospital. Only platform admins turn it on, with a fresh
// two-step code; turning it off needs no code. Auditors read it.
import { z } from "zod";
import { ApiError } from "@mhai/api-client/errors";
import type { StepUp, WriteOpts } from "./contract";

export type HospitalNotesInput = {
  hospital_id: string;
  /** The hospital's own switch. */
  enabled: boolean;
  /** `enabled` with the deployment's switch on: what its clinicians get. */
  available: boolean;
};

/** The PUT: on needs the person's code; off needs none. */
export type NotesInputIn = ({ enabled: true } & StepUp) | { enabled: false };

export interface NotesInputClient {
  /** Platform admins and auditors. 404 when no such hospital. */
  getNotesInput(hospitalId: string): Promise<HospitalNotesInput>;
  /**
   * Platform admins only. 403 `mfa_required` when turning on with no code,
   * `mfa_invalid` / `mfa_locked` for a wrong code, 422 on a bad body, 404
   * when no such hospital, 429 `rate_limited`.
   */
  setNotesInput(
    hospitalId: string,
    body: NotesInputIn,
    opts: WriteOpts,
  ): Promise<HospitalNotesInput>;
}

/** `HospitalNotesInput` as core sends it: these keys and no others. */
const HOSPITAL_NOTES_INPUT = z
  .strictObject({
    hospital_id: z.string().min(1).max(64),
    enabled: z.boolean(),
    available: z.boolean(),
  })
  // What clinicians get is never on while the hospital's switch is off.
  .refine((v) => v.enabled || !v.available);

/**
 * Reads a reply, failing closed: an extra or missing key, parts that
 * disagree, or another hospital's id is 502 `bad_gateway`.
 */
export function readHospitalNotesInput(
  v: unknown,
  hospitalId: string,
): HospitalNotesInput {
  const r = HOSPITAL_NOTES_INPUT.safeParse(v);
  if (!r.success || r.data.hospital_id !== hospitalId)
    throw new ApiError(502, "bad_gateway");
  return r.data;
}
