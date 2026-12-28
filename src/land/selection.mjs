/** @param {string[]} patterns @param {string} path */
export function matchesInput(patterns, path) {
  return patterns.some((pattern) =>
    pattern.endsWith("/")
      ? path.startsWith(pattern) || path === pattern.slice(0, -1)
      : path === pattern,
  );
}

/** Validate every edge, including extra-only checks, and resolve transitive coverage.
 * @param {import("../config.mjs").Selection} policy
 */
export function checkCoverage(policy, source = "devkit.toml") {
  const { checks } = policy;
  const visiting = new Set();
  /** @type {Map<string, Set<string>>} */
  const coverage = new Map();
  function visit(name) {
    const known = coverage.get(name);
    if (known) return known;
    if (visiting.has(name)) throw new Error(`${source}: land.selection coverage cycle at ${name}.`);
    visiting.add(name);
    const covered = new Set();
    const targets = name === "full" ? policy.covers : (checks[name].covers ?? []);
    for (const target of targets) {
      if (!Object.hasOwn(checks, target)) {
        throw new Error(`${source}: land.selection ${name} covers unknown check ${target}.`);
      }
      covered.add(target);
      for (const nested of visit(target)) covered.add(nested);
    }
    visiting.delete(name);
    coverage.set(name, covered);
    return covered;
  }
  const full = visit("full");
  for (const [name, check] of Object.entries(checks)) {
    visit(name);
    if (check.paths?.length && !full.has(name)) {
      throw new Error(
        `${source}: land.selection.covers must include path-selected check ${name} directly or transitively.`,
      );
    }
  }
  return coverage;
}

/**
 * @param {import("../config.mjs").Selection} policy
 * @param {string[]} paths
 * @param {string[]} also
 * @param {string | undefined} fullReason
 * @returns {{names: string[], reasons: string[]}}
 */
export function selectChecks(policy, paths, also, fullReason) {
  const { checks } = policy;
  const coverage = checkCoverage(policy);
  const requested = new Set();
  const reasons = [];
  function requireFull(reason) {
    requested.add("full");
    reasons.push(`full: ${reason}`);
  }
  if (fullReason !== undefined) requireFull(fullReason);
  if (!paths.length) requireFull("no changed paths");
  const ordered = Object.keys(checks).sort();
  for (const path of paths) {
    const label = JSON.stringify(path);
    if (path === "devkit.toml") requireFull(`${label} changed the configuration`);
    else if (matchesInput(policy.inputs, path)) requireFull(`${label} changed a check input`);
    else {
      const matches = ordered.filter((name) => checks[name].paths?.includes(path));
      if (!matches.length) requireFull(`uncovered path ${label}`);
      else {
        reasons.push(`${label} matches ${matches.join(", ")}`);
        for (const name of matches) requested.add(name);
      }
    }
  }
  for (const name of new Set(also)) {
    if (!Object.hasOwn(checks, name)) throw new Error(`Unknown --also check ${name}.`);
    reasons.push(`--also ${name}`);
    requested.add(name);
  }
  const candidates = ["full", ...ordered].filter((name) => requested.has(name));
  const names = candidates.filter(
    (name) => !candidates.some((other) => coverage.get(other)?.has(name)),
  );
  for (const name of candidates) {
    const provider = names.find((other) => coverage.get(other)?.has(name));
    if (provider) reasons.push(`${provider} covers ${name}`);
  }
  return { names, reasons };
}
