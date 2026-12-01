import "@testing-library/jest-dom/vitest";
// jsdom has no IndexedDB; the offline outbox needs one.
import "fake-indexeddb/auto";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";
import { __clearMockDrafts } from "@/lib/api/draft-mock-store";

// The demo's drafts are module state: no test sees another's.
afterEach(() => {
  cleanup();
  __clearMockDrafts();
});

// The offline outbox encrypts and writes to IndexedDB before the UI updates,
// which can take over a second when the whole suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });

// Component tests run in mock mode unless a test stubs the flag itself.
process.env.NEXT_PUBLIC_USE_MOCK ??= "true";

// The BFF suites run on both transports (npm run test:nats): on nats, an
// in-memory fake of core's NATS adapter sits between the transport and the
// suites' stubbed fetch, so every assertion holds on both.
if (process.env.BACKEND_TRANSPORT === "nats") {
  const { __setNatsRequesterForTests } =
    await import("@mhai/api-client/server/nats/connection");
  const { fakeCore } = await import("@mhai/api-client/server/nats/fake-core");
  const { beforeEach } = await import("vitest");
  beforeEach(() =>
    __setNatsRequesterForTests("clinical", fakeCore("clinical")),
  );
}
