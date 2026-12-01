// The demo's drafts (lib/api/draft.ts), by person: module state in memory
// only. Its own module, with no imports, so the test setup can empty it
// between tests without loading the API client.
import type { DraftIn } from "./draft-schema";

export const mockStore = new Map<string, DraftIn>();

/** Tests only. */
export const __clearMockDrafts = () => mockStore.clear();
/** Tests only: what the demo holds for `owner`. */
export const __mockDraft = (owner: string) => mockStore.get(owner);
/** Tests only: a draft the demo holds for `owner`. */
export const __seedMockDraft = (owner: string, d: DraftIn) =>
  void mockStore.set(owner, d);
