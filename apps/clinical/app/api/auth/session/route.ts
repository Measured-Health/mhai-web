import { forbidden, json, sameOrigin } from "@/lib/server/http";
import { activeSession, clearSession, readSession } from "@/lib/server/session";

/** The signed-in user and owed steps. Reading it doesn't count as activity. */
export async function GET() {
  const s = await readSession();
  if (!s) {
    await clearSession();
    return json(401, { code: "session_expired" });
  }
  return json(200, { user: s.user, steps: s.steps });
}

/**
 * Keep-alive: the screen calls this on activity (at most once a minute) and
 * on "Stay signed in", so the server's idle clock agrees with the screen's.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  const s = await readSession();
  if (!s) {
    await clearSession();
    return json(401, { code: "session_expired" });
  }
  if (!(await activeSession(s))) return json(401, { code: "session_expired" });
  return json(204);
}
