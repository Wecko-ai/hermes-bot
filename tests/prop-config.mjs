// Shared fast-check settings for the `*.prop.test.*` suites. A fixed seed keeps CI deterministic;
// raise the number of runs locally with `FC_RUNS=5000 npx vitest run <file>`.
export const PROP_SEED = 20261207
export const PROP_RUNS = Number(globalThis.process?.env?.FC_RUNS) || 200

export function propParams(overrides = {}) {
  return { seed: PROP_SEED, numRuns: PROP_RUNS, ...overrides }
}
