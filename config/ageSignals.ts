// @ai RFC-027 (thebayaan/Bayaan#561): the store age-signal config.
// A fork replaces this file the same way as config/featureFlags.ts.
// Qariah builds this shape before the upstream review (owner answer `age A`,
// #1069, 2026-12-05). The file goes upstream after Osman reviews RFC-027.

export const ageSignals = {
  /** False: checkAgeSignals() makes no native call. */
  enabled: true,
  /** A band whose upper bound is below this age is a minor. */
  minorBelow: 18,
} as const;

export type AgeSignalsConfig = {
  enabled: boolean;
  minorBelow: number;
};
