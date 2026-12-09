import { ApiError } from "./errors";
import type { NotesClient } from "./notes";
import { readNotes } from "./notes-schema";
import { apiOk } from "./request";

/**
 * The notes through this app's /api/v1 proxy, in a POST body only, never
 * the address. The reply is read strictly; one that doesn't is 502
 * `bad_gateway`. Never retried: a retry would read the notes again and
 * count towards the clinician's limit.
 */
export function createLiveNotes({
  fetchImpl = (...a: Parameters<typeof fetch>) => fetch(...a),
}: { fetchImpl?: typeof fetch } = {}): NotesClient {
  return {
    async extract(notes) {
      const raw = await apiOk<unknown>(fetchImpl, "/notes/extract", {
        method: "POST",
        body: { notes },
      });
      const read = readNotes(raw);
      if (!read) throw new ApiError(502, "bad_gateway");
      return read;
    },
  };
}
