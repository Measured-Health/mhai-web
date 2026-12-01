// The AI model's words (Plan 14). Provider names are the companies' own;
// "cloud" says the text leaves our network, "Measured Health's own model"
// that it doesn't. With neither, the hospital has no answer model: every
// question goes straight to clinician review (found live, 1 Dec 2026).
import {
  CLOUD_PROVIDERS,
  type CloudProvider,
} from "@/lib/api/model-policy-contract";

export const PROVIDER_LABEL: Record<CloudProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  xai: "xAI",
  gemini: "Google Gemini",
};
/** No provider and our own answer model switched on (`own_model`). */
export const OWN_LABEL = "Measured Health's own model";
/** No provider and our own model off: nothing drafts an answer. */
export const NO_MODEL_LABEL = "No answer model";
/** The picker's choice with no cloud provider. */
export const NO_CLOUD_LABEL = "No cloud provider";

const isProvider = (v: unknown): v is CloudProvider =>
  CLOUD_PROVIDERS.includes(v as CloudProvider);

/**
 * A provider code in words: the company's name when this app knows it, else
 * the code as core sent it (core 1.16.0: more codes may come).
 */
export function providerName(code: string): string {
  return isProvider(code) ? PROVIDER_LABEL[code] : code;
}

/**
 * "Anthropic (cloud)"; with no provider code, "Measured Health's own model"
 * when it is switched on, else "No answer model". A code this app doesn't
 * know is still a cloud provider, never off.
 */
export function policyLabel(code: string | null, ownModel = false): string {
  if (code !== null) return `${providerName(code)} (cloud)`;
  return ownModel ? OWN_LABEL : NO_MODEL_LABEL;
}

/**
 * True when nothing answers the hospital's questions: no cloud provider and
 * our own model off. Core then sends every question straight to clinician
 * review.
 */
export const hasNoAnswerModel = (p: {
  provider_code: string | null;
  own_model: boolean;
}): boolean => p.provider_code === null && !p.own_model;

/**
 * An Activity target ("anthropic", "none") in words, or null when it isn't
 * one this app knows. "none" says only that no cloud provider was set: the
 * entry doesn't say whether our own model was on.
 */
export function targetLabel(t: string | null): string | null {
  if (t === "none") return NO_CLOUD_LABEL.toLowerCase();
  return isProvider(t) ? policyLabel(t) : null;
}

/** 1240000 → "1,240,000". */
export const tokens = (n: number) => n.toLocaleString("en-GB");

/**
 * The limit as typed: digits, with commas, spaces or underscores between
 * them. null when it isn't a whole number from 1 to `max`.
 */
export function parseBudget(text: string, max: number): number | null {
  const t = text.trim().replace(/[,\s_]/g, "");
  if (!/^[0-9]{1,10}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= max ? n : null;
}

/** "2026-11" → "November 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
