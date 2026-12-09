"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useKeyedMutation } from "@mhai/api-client/keyed-mutation";
import { getPlatformClient } from "../api/client";
import type {
  HospitalNotesInput,
  NotesInputIn,
} from "../api/notes-input-contract";
import { queryKeys } from "./keys";

export const notesInputKey = (id: string) =>
  [...queryKeys.hospitals, id, "notes-input"] as const;

/** One hospital's "Paste your clinical notes" switch (core 1.54.0). */
export function useNotesInput(id: string) {
  return useQuery({
    queryKey: notesInputKey(id),
    queryFn: () => getPlatformClient().getNotesInput(id),
  });
}

/**
 * Turns it on (with the person's two-step code in the variables) or off.
 * The cache forgets each call as soon as nothing watches it (gcTime 0) and
 * useStepUpCall resets it after every answer.
 */
export function useSetNotesInput(id: string) {
  const qc = useQueryClient();
  return useKeyedMutation(
    (body: NotesInputIn, key) =>
      getPlatformClient().setNotesInput(id, body, { idempotencyKey: key }),
    {
      onSuccess: (p: HospitalNotesInput) =>
        qc.setQueryData(notesInputKey(id), p),
    },
    { gcTime: 0 },
  );
}
