import { execFile, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import {
  createSampler,
  SAMPLE_INTERVAL_MS,
  samplingEnabled,
} from "../../src/capacity/sampling.mjs";

const cpuMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

const [script, mode, value] = process.argv.slice(1);
if (mode === "burn") {
  const target = cpuMs() + Number(value);
  while (cpuMs() < target) {
    // Spend CPU time rather than wall time, even on a busy host.
  }
  console.log(cpuMs());
} else if (mode === "tree") {
  const count = Number(value);
  const duration = (3 * SAMPLE_INTERVAL_MS) / count;
  let childrenMs = 0;
  for (let i = 0; i < count; i++) {
    childrenMs += Number(execFileSync(process.execPath, [script, "burn", String(duration)]));
  }
  // Give the sampler a chance to see the parent after the last child exits.
  await sleep(SAMPLE_INTERVAL_MS);
  console.log(childrenMs + cpuMs());
} else {
  if (!samplingEnabled()) {
    throw new Error(
      "Sampling is disabled; no measurement was taken. Unset DEVKIT_CAPACITY_SAMPLING and retry.",
    );
  }
  for (const count of [1, 15]) {
    const start = performance.now();
    const run = promisify(execFile)(process.execPath, [script, "tree", String(count)]);
    const sampler = createSampler(run.child.pid);
    const { stdout } = await run;
    const { workerCpuMs, incomplete, samples } = sampler.finish(performance.now() - start);
    const referenceMs = Number(stdout);
    const capturedPercent = workerCpuMs === null ? null : (100 * workerCpuMs) / referenceMs;
    console.log({
      children: count,
      referenceMs,
      workerCpuMs,
      capturedPercent,
      samples,
      incomplete,
    });
  }
}
