"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useKeyedMutation } from "@mhai/api-client/keyed-mutation";
import { getPlatformClient } from "../api/client";
import type {
  HospitalInteractive,
  InteractiveIn,
} from "../api/interactive-contract";
import { queryKeys } from "./keys";

export const interactiveKey = (id: string) =>
  [...queryKeys.hospitals, id, "interactive"] as const;

/** One hospital's follow-up and clarifying questions (core 1.51.0). */
export function useInteractive(id: string) {
  return useQuery({
    queryKey: interactiveKey(id),
    queryFn: () => getPlatformClient().getInteractive(id),
  });
}

/**
 * Sets them; a raise carries the person's two-step code in the variables,
 * so the cache forgets each call as soon as nothing watches it (gcTime 0)
 * and useStepUpCall resets it after every answer. A 409 reloads the latest.
 */
export function useSetInteractive(id: string) {
  const qc = useQueryClient();
  return useKeyedMutation(
    (body: InteractiveIn, key) =>
      getPlatformClient().setInteractive(id, body, { idempotencyKey: key }),
    {
      onSuccess: (p: HospitalInteractive) =>
        qc.setQueryData(interactiveKey(id), p),
      onError: (e) => {
        if ((e as { status?: number }).status === 409)
          void qc.invalidateQueries({ queryKey: interactiveKey(id) });
      },
    },
    { gcTime: 0 },
  );
}
