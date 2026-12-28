import semver from "semver";

import { CLI, configuration } from "./configuration.mjs";
import { exact, targets } from "./versions.mjs";

function finding({ id, status, current, target, source, reason }) {
  return {
    id,
    status,
    current: current ?? null,
    target: target ?? null,
    source,
    reason: reason.current || reason.target ? reason : undefined,
  };
}

function version({ id, name, value, result, source, error }) {
  const pin = exact(value);
  const target = result.version;
  const missing = value === undefined && !error;
  const reason = error ?? (missing ? "missing" : !pin ? "invalid_version" : undefined);
  let status = "unavailable";
  if (target && (pin || missing)) status = !pin || semver.lt(pin, target) ? "deviation" : "match";
  const data = finding({
    id,
    status,
    current: value,
    target,
    source,
    reason: { current: reason, target: result.reason },
  });
  const detail =
    pin && target && semver.gt(pin, target)
      ? `${pin} (keep; target ${target})`
      : `${pin ?? (missing ? "missing" : "unknown")} → ${target ?? "unavailable"}`;
  return { data, name, detail };
}

function checks(config, hookInstalled) {
  const { mise, miseError, errors, renovate, pkl, land, manifest, manager, pin, pm } = config;
  const rows = [];
  /** @param {{error?: string, matches?: boolean, unit?: string, skip?: string}} [options] */
  function check(id, name, file, current, target, options = {}) {
    const { error = errors[file], matches = current === target, unit, skip } = options;
    const status = skip
      ? "not_applicable"
      : error
        ? "unavailable"
        : matches
          ? "match"
          : "deviation";
    const reason = skip ?? error ?? (current === undefined ? "missing" : undefined);
    const data = finding({
      id,
      status,
      current,
      target,
      source: { current: file, target: "devkit standard" },
      reason: { current: reason },
    });
    // A null display name preserves the shorter human report for JSON-only checks.
    if (name === null) {
      rows.push({ data, name, detail: undefined });
      return;
    }
    const expected = unit ? `${target} ${unit}` : target === true ? "active" : String(target);
    const detail = error
      ? "unavailable"
      : matches
        ? expected
        : `missing or different; expected ${expected}`;
    rows.push({ data: { ...data, unit }, name, detail });
  }
  check(
    "mise.minimum_release_age",
    "minimum_release_age",
    mise.file,
    mise.settings?.minimum_release_age,
    "7d",
    { error: miseError },
  );
  check(
    "devkit.exact_dev_dependency",
    manifest && pin !== undefined ? CLI : null,
    "package.json",
    pin,
    "exact devDependency",
    {
      matches: Boolean(exact(pin)),
      skip: manifest ? undefined : "no_manifest",
    },
  );
  if (pm) {
    const { file, settings, age, unit, key } = pm;
    check(
      "package.minimum_release_age",
      "minimumReleaseAge",
      file,
      settings?.minimumReleaseAge,
      age,
      { unit },
    );
    const exclusions = settings?.[key];
    check("package.devkit_exception", key, file, exclusions, CLI, {
      matches: Array.isArray(exclusions) && exclusions.includes(CLI),
    });
  } else {
    const { status, reason, detail } = !manifest
      ? { status: "not_applicable", reason: { current: "no_manifest" }, detail: "no package.json" }
      : manager
        ? {
            status: "not_applicable",
            reason: { target: "no_standard" },
            detail: "no standard for this manager",
          }
        : {
            status: "unavailable",
            reason: {
              current: errors["package.json"] ?? "unknown_package_manager",
              target: "unknown_package_manager",
            },
            detail: "unknown package manager",
          };
    for (const id of ["package.minimum_release_age", "package.devkit_exception"]) {
      const data = finding({
        id,
        status,
        current: manager || null,
        target: null,
        source: { current: "package.json", target: "devkit standard" },
        reason,
      });
      rows.push({
        data,
        name: id === "package.minimum_release_age" ? "Package cooldown and devkit exception" : null,
        detail,
      });
    }
  }
  check(
    "hook_baseline.import",
    "Hook Baseline import",
    "hk.pkl",
    pkl?.declaration,
    "versioned devkit package",
    { matches: Boolean(exact(pkl?.version)) },
  );
  for (const hook of [
    "pre-commit",
    "commit-msg",
    "pre-push",
    "post-checkout",
    "post-merge",
    "post-rewrite",
  ]) {
    const skip = !manifest && hook.startsWith("post-");
    const active = skip ? undefined : hookInstalled(hook);
    check(`hook.${hook}`, skip ? null : hook, "Git hook registration", active, true, {
      skip: skip ? "no_manifest" : undefined,
      error: active === undefined ? "probe_failed" : undefined,
    });
  }
  const preset = "github>mrclrchtr/devkit";
  const presets = renovate.settings?.extends;
  check("renovate.extends", "Renovate extends", renovate.file, presets, preset, {
    matches: Array.isArray(presets) ? presets.includes(preset) : presets === preset,
  });
  const command = "mise exec -- hk check --all --quiet";
  const accepted = [command, `${command} --format jsonl`];
  check(
    "land.check",
    "land.check",
    "devkit.toml",
    land?.check,
    accepted.includes(land?.check) ? land.check : command,
  );
  return rows;
}

const symbols = { match: "✓", deviation: "!", unavailable: "?", not_applicable: "–" };
function text(rows, log) {
  for (const { data, name, detail } of rows) {
    if (name === null) continue;
    const { source, status, id } = data;
    const origin = id.startsWith("version.")
      ? `${source.current}; ${source.target}`
      : source.current;
    log(`${symbols[status]} ${name}: ${detail} [${origin}]`);
    if (id === "land.check" && status === "match")
      log("  Command selection only; downstream script coverage is not verified.");
  }
}

// YAML aliases can form cycles. Keep other evidence usable even if one value cannot be encoded.
function serializable({ data }) {
  try {
    JSON.stringify(data.current);
    return data;
  } catch {
    return {
      ...data,
      status: "unavailable",
      current: null,
      reason: { ...data.reason, current: "invalid_config" },
    };
  }
}

// When changing standard checks, verify the corresponding guidance in
// skills/setup-devkit/SKILL.md and docs/reference/doctor.md.
export async function survey(root, hookInstalled, log, json = false) {
  const config = configuration(root);
  const { mise, miseError, cli, pkl, errors, manifest, pin } = config;
  const target = await targets();
  const unresolved = typeof pin === "string" && !exact(pin) && !cli.version;
  const versions = [
    ...["hk", "gitleaks"].map((tool) =>
      version({
        id: `version.${tool}`,
        name: tool,
        value: mise.pin(tool),
        result: target[tool],
        source: { current: mise.file, target: "mise latest --minimum-release-age 7d" },
        error: miseError,
      }),
    ),
    version({
      id: "version.devkit",
      name: CLI,
      value: cli.version,
      result: target.cli,
      source: { current: cli.file, target: "npm latest" },
      error: !manifest
        ? miseError
        : (errors["package.json"] ?? (unresolved ? "unresolved_version" : undefined)),
    }),
    version({
      id: "version.hook_baseline",
      name: "Hook Baseline",
      value: pkl?.version,
      result: target.pkl,
      source: { current: "hk.pkl", target: "GitHub pkl-v tags" },
      error: errors["hk.pkl"],
    }),
  ];
  const settings = checks(config, hookInstalled);
  if (json) {
    const findings = [...versions, ...settings].map(serializable);
    log(JSON.stringify({ schemaVersion: 1, findings }, null, 2));
    return;
  }
  log("Versions (current → target)");
  text(versions, log);
  log("Configuration");
  text(settings, log);
  log(
    "Nothing changed. Review deviations (!) and verify unavailable evidence (?) before applying changes.",
  );
}
