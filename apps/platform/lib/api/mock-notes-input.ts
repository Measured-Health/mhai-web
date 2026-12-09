// The demo's "Paste your clinical notes" switch (core 1.54.0), built on the
// mock core. Memory only. It refuses what core refuses, in core's order: the
// body (422), the hospital (404), the code when turning on (403
// mfa_required / mfa_invalid). Sample data only.
import { ApiError } from "@mhai/api-client/errors";
import type { MockCore } from "./mock";
import type {
  HospitalNotesInput,
  NotesInputClient,
} from "./notes-input-contract";

const invalid = (): never => {
  throw new ApiError(422, "validation_failed");
};

export function notesInputMock(core: MockCore): NotesInputClient {
  // Off by default for every hospital (core design §3.3); the demo has it
  // on for Northgate so the page shows both.
  const on = new Set<string>(["h_northgate"]);
  const shown = (id: string): HospitalNotesInput => ({
    hospital_id: id,
    enabled: on.has(id),
    available: on.has(id),
  });
  return {
    getNotesInput: (id) =>
      core.read(() => {
        core.findHospital(id);
        return shown(id);
      }),
    setNotesInput: (id, body, opts) =>
      core.write(opts, async (m) => {
        const b = body as unknown as Record<string, unknown>;
        if (
          typeof b !== "object" ||
          b === null ||
          typeof b.enabled !== "boolean" ||
          Object.keys(b).some(
            (k) => !["enabled", "mfa_code", "backup_code"].includes(k),
          )
        )
          invalid();
        core.findHospital(id);
        if (b.enabled === true) {
          if (!b.mfa_code && !b.backup_code)
            throw new ApiError(403, "mfa_required");
          await core.checkCode(m, body);
          on.add(id);
        } else on.delete(id);
        // Core audits it (hospital.notes_input_changed); Activity has no
        // line for it yet.
        return shown(id);
      }),
  };
}
