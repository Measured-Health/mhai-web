import { ApiError } from "./errors";
import { DRAFT_OUT, type DraftIn, type DraftOut } from "./draft-schema";
import { mockStore } from "./draft-mock-store";
import { apiRequest } from "./request";

/** A saved draft, or none. "off": drafts are switched off (core's 404). */
export type DraftRead = DraftOut["draft"] | "off";

/**
 * The person's unsent consultation, kept server-side (core 1.49.0). One per
 * person; core takes the person from the session, never from here.
 */
export interface DraftClient {
  get(opts?: CallOpts): Promise<DraftRead>;
  /** `keepalive`: sent while the page unloads (pagehide). */
  save(d: DraftIn, opts?: CallOpts): Promise<void>;
  remove(opts?: CallOpts): Promise<void>;
}

/** `signal` cancels the call: a sign-out abandons its session's calls. */
export type CallOpts = { keepalive?: boolean; signal?: AbortSignal };

/** Through this app's /api/v1 proxy. A reply that doesn't match is 502. */
export function createLiveDraft({
  fetchImpl = (...a: Parameters<typeof fetch>) => fetch(...a),
}: { fetchImpl?: typeof fetch } = {}): DraftClient {
  return {
    async get(opts) {
      const { res, data } = await apiRequest(fetchImpl, "/me/draft", {
        signal: opts?.signal,
      });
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
        signal: opts?.signal,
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
        signal: opts?.signal,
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
export function createMockDraft(owner: string): DraftClient {
  return {
    async get() {
      const d = mockStore.get(owner);
      if (!d) return null;
      const now = new Date();
      return {
        fields: { ...d.fields, symptoms: [...d.fields.symptoms] },
        patient_id: d.patient_id ?? null,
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

/** The live API via the BFF, or the demo's when NEXT_PUBLIC_USE_MOCK=true. */
export function getDraftClient(owner: string): DraftClient {
  return process.env.NEXT_PUBLIC_USE_MOCK === "true"
    ? createMockDraft(owner)
    : createLiveDraft();
}
