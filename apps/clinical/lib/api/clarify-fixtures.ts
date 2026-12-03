// The clarification catalogue items as core 1.51.0 sends them in a thread
// (`clarification.codes[]`), copied from mhai-multiagent's
// guardrails/rules/clarification-catalogue.yaml (version 1.0.0, approved by
// the product owner on the clinical lead's behalf, 2 Dec 2026). For the mock
// client and tests only: the live app always renders the wording core sends.
export const CATALOGUE_VERSION = "1.0.0";

export const CATALOGUE_ITEMS = {
  weight_kg: {
    code: "weight_kg",
    label: "Weight (kg)",
    reason: "Children's doses are worked out from weight.",
    input: { type: "number", unit: "kg", min: 0.3, max: 400, step: 0.1 },
  },
  age: {
    code: "age",
    label: "Age",
    reason: "The right advice depends on the patient's age.",
    input: {
      type: "age",
      units: [
        { unit: "days", min: 0, max: 90 },
        { unit: "months", min: 0, max: 60 },
        { unit: "years", min: 0, max: 120 },
      ],
    },
  },
  pregnancy_status: {
    code: "pregnancy_status",
    label: "Pregnancy status",
    reason: "Some medicines and doses change in pregnancy.",
    input: {
      type: "choice",
      choices: [
        { value: "pregnant", label: "Pregnant" },
        { value: "not_pregnant", label: "Not pregnant" },
        { value: "not_known", label: "Not known" },
      ],
      extra: {
        when: "pregnant",
        key: "gestation_weeks",
        label: "Weeks pregnant",
        min: 1,
        max: 45,
        required: false,
      },
    },
  },
  danger_signs_child: {
    code: "danger_signs_child",
    label: "General danger signs",
    reason: "A child under 5 with any of these needs urgent care first.",
    input: {
      type: "checklist",
      choices: [
        { value: "unable_to_drink", label: "Unable to drink or breastfeed" },
        { value: "vomits_everything", label: "Vomits everything" },
        { value: "convulsions", label: "Convulsions" },
        { value: "lethargic_unconscious", label: "Lethargic or unconscious" },
      ],
      none: { value: "none", label: "None of these" },
    },
  },
  vital_signs: {
    code: "vital_signs",
    label: "Vital signs",
    reason: "Deciding where to manage the patient needs current vital signs.",
    input: {
      type: "fields",
      min_filled: 1,
      fields: [
        {
          key: "systolic_bp",
          label: "Systolic BP",
          unit: "mmHg",
          min: 40,
          max: 300,
          step: 1,
        },
        {
          key: "diastolic_bp",
          label: "Diastolic BP",
          unit: "mmHg",
          min: 20,
          max: 200,
          step: 1,
        },
        {
          key: "heart_rate",
          label: "Heart rate",
          unit: "/min",
          min: 20,
          max: 300,
          step: 1,
        },
        {
          key: "respiratory_rate",
          label: "Respiratory rate",
          unit: "/min",
          min: 4,
          max: 120,
          step: 1,
        },
        { key: "spo2", label: "SpO2", unit: "%", min: 50, max: 100, step: 1 },
        {
          key: "temperature",
          label: "Temperature",
          unit: "°C",
          min: 30,
          max: 45,
          step: 0.1,
        },
      ],
    },
  },
  key_findings: {
    code: "key_findings",
    label: "Key findings",
    reason: "A severity grade or a diagnosis needs the results that define it.",
    input: {
      type: "fields",
      min_filled: 1,
      fields: [
        {
          key: "haemoglobin",
          label: "Haemoglobin",
          unit: "g/dL",
          min: 1,
          max: 25,
          step: 0.1,
        },
        {
          key: "glucose_mg_dl",
          label: "Blood glucose",
          unit: "mg/dL",
          min: 5,
          max: 1000,
          step: 1,
        },
        {
          key: "creatinine_mg_dl",
          label: "Creatinine",
          unit: "mg/dL",
          min: 0.1,
          max: 30,
          step: 0.1,
        },
        {
          key: "malaria_test",
          label: "Malaria test (RDT or microscopy)",
          choices: [
            { value: "positive", label: "Positive" },
            { value: "negative", label: "Negative" },
            { value: "not_done", label: "Not done" },
          ],
        },
      ],
    },
  },
} as const;

export type CatalogueCode = keyof typeof CATALOGUE_ITEMS;
