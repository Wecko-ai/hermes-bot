export declare const PROP_SEED: number
export declare const PROP_RUNS: number
export declare function propParams<T extends object = Record<string, never>>(overrides?: T): { seed: number; numRuns: number } & T
