// Sample interactive consultation settings (core 1.51.0), synthetic only.
import {
  DEFAULT_LIMITS,
  effectiveLimits,
  effectivePosition,
  type HospitalInteractive,
  type InteractiveCeilings,
} from "./interactive-contract";

/** Core's choices (design §19.2). */
export const INTERACTIVE_CHOICES: HospitalInteractive["choices"] = {
  positions: ["off", "shadow", "clarify", "clarify_and_follow_ups"],
  follow_ups: [0, 1, 3, 5, 10],
  clarify_rounds: [0, 1, 2, 3],
  clarify_items: [1, 2, 3],
  open_hours: [1, 4, 12, 24],
  turns_per_hour: [10, 20, 30, 60],
};

export const NO_CEILINGS: InteractiveCeilings = {
  follow_ups: null,
  clarify_rounds: null,
  clarify_items: null,
  open_hours: null,
  turns_per_hour: null,
};

/**
 * A hospital's setting as core answers it, on by default at the design's
 * limits, its derived parts (in force, available) worked out as core does.
 */
export function sampleInteractive(
  hospitalId: string,
  over: Partial<
    Pick<
      HospitalInteractive,
      "position" | "cloud_route" | "limits" | "ceilings" | "settings_version"
    >
  > & { switchedOn?: boolean } = {},
): HospitalInteractive {
  const position = over.position ?? "clarify_and_follow_ups";
  const cloud = over.cloud_route ?? false;
  const limits =
    over.limits === undefined ? { ...DEFAULT_LIMITS } : over.limits;
  const ceilings = over.ceilings ?? { ...NO_CEILINGS };
  const effective = effectivePosition(position, cloud);
  return {
    hospital_id: hospitalId,
    available: (over.switchedOn ?? true) && effective !== "off",
    position,
    effective_position: effective,
    cloud_route: cloud,
    limits,
    effective: effectiveLimits(limits ?? DEFAULT_LIMITS, ceilings),
    ceilings,
    settings_version: limits === null ? null : (over.settings_version ?? 1),
    choices: structuredClone(INTERACTIVE_CHOICES),
  };
}
