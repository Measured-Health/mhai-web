"use client";
import {
  Fragment,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { DEFAULT_IDLE_MINUTES, idleTiming } from "@/lib/auth/idle";
import { AuthError } from "@/lib/auth/types";
import { flushDraftNow } from "@/lib/drafts/sign-out";
import { useIdle } from "@mhai/ui/hooks/use-idle";
import { Button } from "@mhai/ui/button";
import { Dialog } from "@mhai/ui/dialog";
import { useToast } from "@mhai/ui/toast";

type Timing = { warnAfterMs?: number; signOutAfterMs?: number };

const DEFAULT_TIMING = idleTiming(DEFAULT_IDLE_MINUTES);
/** Activity tells the server at most this often. */
export const KEEP_ALIVE_EVERY_MS = 60_000;
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/**
 * Warns at lastActivity + `warnAfterMs` and signs out at lastActivity +
 * `signOutAfterMs` (SessionGuard: the hospital's idle timeout, warning two
 * minutes before). Both are wall-clock deadlines, re-checked on every tick
 * and on wake (visibilitychange, pageshow, focus), so sleep or a throttled
 * tab can't keep a session open past its deadline. Sign-out is handed to
 * `onSignOut` (SessionGuard passes `useAuth().signOut("idle")`, which clears
 * the history and cache and goes to sign-in); this component only shows the
 * warning and the toast.
 *
 * With `keepAlive`, activity (at most once a minute), "Stay signed in" and
 * the mount tell the server, so its idle clock agrees with this one; the
 * deadline counts from the last one the server confirmed when that is
 * older. A keep-alive that finds the session over calls `onExpired`.
 */
export function SessionTimeout({
  warnAfterMs = DEFAULT_TIMING.warnAfterMs,
  signOutAfterMs = DEFAULT_TIMING.signOutAfterMs,
  onSignOut,
  keepAlive,
  onExpired,
}: Timing & {
  /** Does the actual sign-out (and drops in-memory page state). */
  onSignOut(): void;
  /** Tells the server the person is active (useAuth().client.keepAlive). */
  keepAlive?: () => Promise<void>;
  /** The server's session was already over. */
  onExpired?: () => void;
}) {
  // Sign-out deadline while the warning is showing; null otherwise.
  const [deadline, setDeadline] = useState<number | null>(null);
  // "Now" for the countdown, set by ticks and wake events (no Date.now() in render).
  const [now, setNow] = useState(0);
  const { show } = useToast();

  const expired = deadline !== null && now >= deadline;
  const open = deadline !== null && !expired;

  // When a keep-alive was last sent, and when the server last confirmed one.
  const lastPing = useRef(0);
  const lastAlive = useRef(0);
  const ping = useCallback(() => {
    if (!keepAlive) return;
    const sentAt = Date.now();
    lastPing.current = sentAt;
    keepAlive().then(
      () => {
        lastAlive.current = Math.max(lastAlive.current, sentAt);
      },
      (e: unknown) => {
        // The server's session is over: sign out now. A network error isn't.
        if (e instanceof AuthError && e.code === "session_expired")
          onExpired?.();
      },
    );
  }, [keepAlive, onExpired]);

  const restart = useIdle(warnAfterMs, (lastActivityAt) => {
    if (open) return;
    // Already past (woken from sleep)? `expired` below signs out at once.
    setNow(Date.now());
    // Activity between keep-alives hasn't reached the server: count from
    // whichever is older, so "Stay signed in" never arrives after the
    // server has already ended the session.
    const from = keepAlive
      ? Math.min(lastActivityAt, lastAlive.current)
      : lastActivityAt;
    setDeadline(from + signOutAfterMs);
  });

  // After a reload the server's idle clock may be older than this screen's:
  // touch it once so the two agree (a session already over ends here).
  const start = useEffectEvent(() => {
    lastPing.current = lastAlive.current = Date.now();
    ping();
  });
  useEffect(() => {
    start();
  }, []);

  useEffect(() => {
    // While the warning shows, only "Stay signed in" keeps the session.
    if (open || !keepAlive) return;
    const onActivity = () => {
      if (Date.now() - lastPing.current >= KEEP_ALIVE_EVERY_MS) ping();
    };
    const opts = { passive: true, capture: true } as const;
    ACTIVITY.forEach((e) => window.addEventListener(e, onActivity, opts));
    document.addEventListener("scroll", onActivity, opts);
    return () => {
      ACTIVITY.forEach((e) => window.removeEventListener(e, onActivity, opts));
      document.removeEventListener("scroll", onActivity, opts);
    };
  }, [open, keepAlive, ping]);

  // The warning is up and the session still works: save the unsent
  // consultation now, so the sign-out that may follow loses nothing (a
  // draft save isn't activity: it doesn't keep the session open).
  useEffect(() => {
    if (open) flushDraftNow();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const check = () => setNow(Date.now());
    const t = setInterval(check, 1000);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [open]);

  // Leaves `deadline` in the past (dialog closed) until the next idle period.
  const signOut = useEffectEvent(() => {
    restart();
    onSignOut();
    show({
      title: "Signed out for privacy",
      body: "Your session was cleared after inactivity.",
    });
  });
  // The only sign-out path: the deadline has passed (or "Sign out now").
  // Keyed on `deadline` too, so each idle period that expires signs out,
  // even when the previous one had already expired.
  useEffect(() => {
    if (expired) signOut();
  }, [expired, deadline]);

  // Stay, Esc and backdrop cancel all restart the idle period, unless the
  // deadline has already passed (stale countdown): then sign out instead.
  const stay = () => {
    const t = Date.now();
    if (deadline !== null && t >= deadline) {
      setNow(t);
      return;
    }
    setDeadline(null);
    restart();
    ping();
  };
  const left = open ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0;
  return (
    <Dialog open={open} onClose={stay} title="Still there?">
      <p className="mb-[18px] text-[14.5px] leading-normal text-ink-2">
        For patient privacy you&apos;ll be signed out in{" "}
        <b className="font-mono tabular text-warn-deep">
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
        </b>{" "}
        because of inactivity.
      </p>
      <div className="flex justify-end gap-2">
        <Button onClick={stay}>Stay signed in</Button>
        <Button variant="ghost" onClick={() => setDeadline(now)}>
          Sign out now
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * Mounted once in Providers (root layout), so every route, including
 * /print, has the idle sign-out while someone is signed in. On sign-out it
 * remounts the app below it, dropping in-memory page state such as an open
 * draft. Why they were signed out is kept by AuthProvider (memory only).
 */
export function SessionGuard({
  children,
  ...timing
}: Timing & { children: ReactNode }) {
  const [epoch, setEpoch] = useState(0);
  const { status, signOut, user, client } = useAuth();
  const end = useCallback(
    (reason: "idle" | "expired") => {
      // Same transition as signOut's clear/SIGNED_OUT/replace (they are
      // batched), so the remount never commits while still signed in.
      startTransition(() => setEpoch((n) => n + 1));
      void signOut(reason);
    },
    [signOut],
  );
  const onSignOut = useCallback(() => end("idle"), [end]);
  const onExpired = useCallback(() => end("expired"), [end]);
  const keepAlive = useCallback(
    () => client.keepAlive?.() ?? Promise.resolve(),
    [client],
  );
  // The hospital's idle timeout, unless the caller set the timing.
  const hospital = idleTiming(user?.idleMinutes);
  return (
    <>
      <Fragment key={epoch}>{children}</Fragment>
      {status === "signed_in" && (
        <SessionTimeout
          warnAfterMs={timing.warnAfterMs ?? hospital.warnAfterMs}
          signOutAfterMs={timing.signOutAfterMs ?? hospital.signOutAfterMs}
          keepAlive={client.keepAlive ? keepAlive : undefined}
          onSignOut={onSignOut}
          onExpired={onExpired}
        />
      )}
    </>
  );
}
