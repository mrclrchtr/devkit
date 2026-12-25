import { isAbsolute } from "node:path";

import { writeFailureReport } from "../land/failure-report.mjs";
import { collectNames, failureReport } from "./results.mjs";

// Vitest treats a thrown reporter error as a test run failure. Diagnostics must
// remain optional even when the runner supplies unexpected data.
export default class LandReporter {
  #names = new WeakMap();
  #path;
  #step;
  #collected = new WeakSet();
  #ignoreUnhandled = false;

  constructor({ step = "test" } = {}) {
    const path = process.env.DEVKIT_LAND_FAILURE_REPORT;
    if (path && isAbsolute(path)) this.#path = path;
    this.#step =
      typeof step === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(step) ? step : "test";
  }

  onInit(vitest) {
    if (!this.#path) return;
    try {
      // Blob replay presents runtime metadata as if it were collected labels.
      if (vitest.config.mergeReports) this.#path = undefined;
      this.#ignoreUnhandled = vitest.config.dangerouslyIgnoreUnhandledErrors === true;
    } catch {
      // Without a usable configuration, don't risk replacing another run's report.
      this.#path = undefined;
    }
  }

  onTestModuleCollected(module) {
    if (!this.#path) return;
    try {
      // After successful collection, file-level hooks can still fail the module.
      if (module.children.size > 0 && !module.errors().length) this.#collected.add(module);
      collectNames(module, this.#names);
    } catch {
      // Missing names fall back to positions.
    }
  }

  onTestRunEnd(modules, unhandledErrors) {
    if (!this.#path) return;
    try {
      const report = failureReport(
        modules,
        this.#ignoreUnhandled ? [] : unhandledErrors,
        this.#names,
        this.#step,
        this.#collected,
      );
      writeFailureReport(this.#path, report);
    } catch {
      // Land still has its step diagnostics and log.
    } finally {
      this.#names = new WeakMap();
      this.#collected = new WeakSet();
    }
  }
}
