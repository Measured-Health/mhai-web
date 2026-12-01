import { forbidden, json, sameOrigin } from "@/lib/server/http";
import { endSession } from "@/lib/server/session";

/**
 * Signs out upstream and clears the cookies. Uses the stored session even
 * when it has gone idle here, so core ends it too.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  await endSession();
  return json(204);
}
