/* verbatim from led-rings/src/services/sequence.ts (the two declarations only;
   its axios/config imports are unrelated to the check) */
export const MAX_FUNCTION_DEPTH = 20;
const FLOAT_FUNCTION_KEYS = new Set(["const_value", "linear", "sin", "steps", "repeat", "half", "comb2", "fixed_window", "moving_window"]);

/** Deepest chain of float functions nested inside each other anywhere in `node`. */
export const functionDepth = (node: unknown): number => {
    if (!node || typeof node !== "object") return 0;
    let deepest = 0;
    for (const [key, value] of Object.entries(node)) {
        deepest = Math.max(deepest, (FLOAT_FUNCTION_KEYS.has(key) ? 1 : 0) + functionDepth(value));
    }
    return deepest;
};
