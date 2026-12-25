// Vitest inherits suite metadata and tests can mutate it during execution.
// Snapshot only explicit labels, never a reference to the metadata object.
export function collectNames(parent, names, inherited = undefined) {
  for (const child of parent.children) {
    const label = child.meta().devkitName;
    if (
      typeof label === "string" &&
      label !== inherited &&
      /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(label)
    ) {
      names.set(child, label);
    }
    if (child.type === "suite") collectNames(child, names, label);
  }
}

function relativeFile(module) {
  const file = module.relativeModuleId;
  if (typeof file !== "string" || /[\\:\p{C}\p{Zl}\p{Zp}]/u.test(file)) return;
  if (file.split("/").some((part) => !part || part === "." || part === "..")) return;
  return file;
}

function* children(parent, names) {
  const labels = new Map();
  const counts = new Map();
  let suites = 0;
  let tests = 0;
  for (const child of parent.children) {
    const suite = child.type === "suite";
    const position = suite ? `Suite ${++suites}` : `Test ${++tests}`;
    const label = names.get(child) ?? position;
    labels.set(child, { label, position });
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  for (const [child, { label, position }] of labels) {
    const qualify = counts.get(label) > 1 || (names.has(child) && child.options.each);
    yield { child, name: qualify ? `${label} (${position})` : label };
  }
}

export function failureReport(modules, unhandledErrors, names, step, collected = new WeakSet()) {
  if (!Array.isArray(modules) || !Array.isArray(unhandledErrors)) throw new TypeError();
  const totals = { failed: 0, passed: 0, skipped: 0, errors: 0 };
  const failures = [];
  const projects = new Map();
  const files = new Map();
  for (const module of modules) {
    if (!projects.has(module.project)) projects.set(module.project, projects.size + 1);
    const file = relativeFile(module);
    if (!files.has(file)) files.set(file, new Set());
    files.get(file).add(module.project);
  }

  function visit(parent, file, path, reason) {
    // A failed suite state can just reflect a child. Only count its own errors.
    for (const _error of parent.errors()) {
      totals.errors++;
      failures.push({ step, file, name: path.join(" > "), reason });
    }
    for (const { child, name } of children(parent, names)) {
      if (child.type === "suite") {
        visit(child, file, [...path, name], "suite-failed");
        continue;
      }
      const state = child.result().state;
      if (state === "pending") continue;
      if (state !== "passed" && state !== "failed" && state !== "skipped") throw new TypeError();
      totals[state]++;
      if (state !== "failed") continue;
      const line = child.location?.line;
      const suffix = Number.isSafeInteger(line) && line > 0 ? ` (line ${line})` : "";
      failures.push({
        step,
        file,
        name: [...path, name].join(" > ") + suffix,
        reason: "test-failed",
      });
    }
  }

  for (const [index, module] of modules.entries()) {
    const file = relativeFile(module);
    const path = [];
    if (!file) path.push(`Module ${index + 1}`);
    else if (files.get(file).size > 1) path.push(`Project ${projects.get(module.project)}`);
    visit(module, file, path, collected.has(module) ? "suite-failed" : "collection-failed");
  }
  for (const _error of unhandledErrors) {
    totals.errors++;
    failures.push({ step, reason: "unhandled-error" });
  }
  return { version: 1, totals, failures };
}
