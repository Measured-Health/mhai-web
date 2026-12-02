import { forbidden, json, sameOrigin } from "@/lib/server/http";
import { endSession } from "@/lib/server/session";

/**
 * Signs out upstream and clears the cookies. Uses the stored session even
 * when it has gone idle here, so core ends it too. A manual sign-out sends
 * exactly `{"forget_draft": true}`: the person's kept draft is deleted
 * first (core 1.49.0). Any other body still signs out, and keeps the draft
 * (an idle or expired sign-out keeps it for the next sign-in).
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  const text = await req.text().catch(() => "");
  let forgetDraft = false;
  if (text.length > 0 && text.length <= 64) {
    try {
      const b = JSON.parse(text) as unknown;
      forgetDraft =
        typeof b === "object" &&
        b !== null &&
        Object.keys(b).length === 1 &&
        (b as Record<string, unknown>).forget_draft === true;
    } catch {
      forgetDraft = false;
    }
  }
  await endSession(Date.now(), { forgetDraft });
  return json(204);
}
