import { withCapacityProgress } from "@mrclrchtr/devkit/capacity";

// Compile only: consumers need contextual parameter types and the original result.
const result = withCapacityProgress(async (env) => ({ path: env.DEVKIT_CAPACITY_PROGRESS_FILE }), {
  report: (line) => console.error(line.trim()),
});
const check: Promise<{ path: string | undefined }> = result;
// @ts-expect-error The result must not widen to any.
const wrong: Promise<number> = result;
