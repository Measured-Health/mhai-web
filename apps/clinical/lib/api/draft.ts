import { ApiError } from "./errors";
import { DRAFT_OUT, type DraftIn, type DraftOut } from "./draft-schema";
import { apiRequest } from "./request";

/** A saved draft, or none. "off": drafts are switched off (core's 404). */
export type DraftRead = DraftOut["draft"] | "off";

/**
 * The person's unsent consultation, kept server-side (core 1.49.0). One per
 * person; core takes the person from the session, never from here.
 */
export interface DraftClient {
  get(): Promise<DraftRead>;
  /** `keepalive`: sent while the page unloads (pagehide). */
  save(d: DraftIn, opts?: { keepalive?: boolean }): Promise<void>;
  remove(opts?: { keepalive?: boolean }): Promise<void>;
}

/** Through this app's /api/v1 proxy. A reply that doesn't match is 502. */
export function createLiveDraft({
  fetchImpl = (...a: Parameters<typeof fetch>) => fetch(...a),
}: { fetchImpl?: typeof fetch } = {}): DraftClient {
  return {
    async get() {
      const { res, data } = await apiRequest(fetchImpl, "/me/draft");
      if (res.status === 404) return "off";
      if (!res.ok)
        throw new ApiError(
          res.status,
          typeof data?.code === "string" ? data.code : "error",
        );
      const r = DRAFT_OUT.safeParse(data);
      if (!r.success) throw new ApiError(502, "bad_gateway");
      return r.data.draft;
    },
    async save(d, opts) {
      const { res, data } = await apiRequest(fetchImpl, "/me/draft", {
        method: "PUT",
        body: d,
        keepalive: opts?.keepalive,
      });
      if (!res.ok)
        throw new ApiError(
          res.status,
          typeof data?.code === "string" ? data.code : "error",
        );
    },
    async remove(opts) {
      const { res, data } = await apiRequest(fetchImpl, "/me/draft", {
        method: "DELETE",
        keepalive: opts?.keepalive,
      });
      if (!res.ok && res.status !== 404)
        throw new ApiError(
          res.status,
          typeof data?.code === "string" ? data.code : "error",
        );
    },
  };
}

/**
 * The demo's drafts: in memory, one per person (as core keeps them), so a
 * sign-out and sign-in in the same tab restores the form. A reload forgets
 * them. Synthetic data only.
 */
const mockStore = new Map<string, DraftIn>();

export function createMockDraft(owner: string): DraftClient {
  return {
    async get() {
      const d = mockStore.get(owner);
      if (!d) return null;
      const now = new Date();
      return {
        fields: { ...d.fields, symptoms: [...d.fields.symptoms] },
        patient: null,
        // The demo keeps no patient records for drafts: a linked patient
        // comes back as no longer available.
        patient_removed: d.patient_id !== undefined,
        saved_at: now.toISOString(),
        expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString(),
      };
    },
    async save(d) {
      mockStore.set(owner, {
        ...d,
        fields: { ...d.fields, symptoms: [...d.fields.symptoms] },
      });
    },
    async remove() {
      mockStore.delete(owner);
    },
  };
}

/** Tests only. */
export const __clearMockDrafts = () => mockStore.clear();
/** Tests only: what the demo holds for `owner`. */
export const __mockDraft = (owner: string) => mockStore.get(owner);
/** Tests only: a draft the demo holds for `owner`. */
export const __seedMockDraft = (owner: string, d: DraftIn) =>
  void mockStore.set(owner, d);

/** The live API via the BFF, or the demo's when NEXT_PUBLIC_USE_MOCK=true. */
export function getDraftClient(owner: string): DraftClient {
  return process.env.NEXT_PUBLIC_USE_MOCK === "true"
    ? createMockDraft(owner)
    : createLiveDraft();
}
