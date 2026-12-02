// A turn (`TurnCreateIn`) and a clarification rating as core openapi 1.51.0
// takes them, checked strictly in the BFF before anything goes upstream:
// these keys only, of the type and in the range core says. Core checks each
// answer against the catalogue (422 `clarification_mismatch`); here only the
// frame is checked, so nothing but a well-formed turn ever leaves the BFF.
import { z } from "zod";

const CODE = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
const UUID = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
// zod 4 numbers are finite: NaN and Infinity never pass.
const NUMBER = z.number();

/** A follow-up: 3 to 1,000 characters, counted as core counts them. */
const FOLLOW_UP = z.strictObject({
  kind: z.literal("follow_up"),
  question: z
    .string()
    .refine((s) => !s.includes("\u0000"))
    .refine((s) => {
      const n = [...s].length;
      return n >= 3 && n <= 1000 && s.trim() !== "";
    }),
});

/** One answer's value: a number, a list of choice values, or a small object. */
const VALUE = z.union([
  NUMBER,
  z.array(KEY).min(1).max(20),
  z.record(KEY, z.union([NUMBER, KEY])).refine((o) => {
    const n = Object.keys(o).length;
    return n >= 1 && n <= 12;
  }),
]);

const CLARIFICATION = z
  .strictObject({
    kind: z.literal("clarification"),
    clarification_id: UUID,
    answers: z
      .record(CODE, VALUE)
      .refine((o) => Object.keys(o).length <= 3)
      .optional(),
    unavailable: z.array(CODE).max(3).optional(),
  })
  .refine((t) => {
    const codes = [...Object.keys(t.answers ?? {}), ...(t.unavailable ?? [])];
    // At least one code, each once across the two.
    return codes.length >= 1 && new Set(codes).size === codes.length;
  });

export const TURN_CREATE_SCHEMA = z.union([FOLLOW_UP, CLARIFICATION]);

export const RATING_SCHEMA = z.strictObject({
  rating: z.enum(["needed", "not_needed"]),
});
