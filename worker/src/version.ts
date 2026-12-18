import pkg from "../../package.json" with { type: "json" };

/** Canonical runtime version embedded at bundle time from package.json. */
export const WORKER_VERSION: string = pkg.version;
