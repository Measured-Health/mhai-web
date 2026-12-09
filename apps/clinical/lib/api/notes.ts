import { createLiveNotes } from "./live-notes";
import { createMockNotes } from "./mock-notes";
import type { NotesExtract } from "./notes-schema";

/**
 * "Paste your clinical notes" (core 1.54.0): the form's fields read from a
 * clinician's notes. Nothing is stored: not here, not in core.
 */
export interface NotesClient {
  /**
   * The fields read from the notes. 404 `not_found` when it is off for the
   * hospital (or the deployment), 403 `forbidden` / `mfa_required`, 422
   * `validation_failed` (empty or too long), 429 `rate_limited` (with when
   * to try again), 503 `unavailable` / `not_ready`, 502 `bad_gateway` for a
   * reply that doesn't read.
   */
  extract(notes: string): Promise<NotesExtract>;
}

// Holds no notes: the demo's keeps only the times of past calls (its limit).
let client: NotesClient | undefined;

/** The demo's reader when NEXT_PUBLIC_USE_MOCK=true; otherwise the live API via the BFF. */
export function getNotesClient(): NotesClient {
  return (client ??=
    process.env.NEXT_PUBLIC_USE_MOCK === "true"
      ? createMockNotes()
      : createLiveNotes());
}
