import semver from "semver";

import { CLI, configuration } from "./configuration.mjs";
import { exact, targets } from "./versions.mjs";

/** @returns {[string, string]} */
function comparison(current, target) {
  const pin = exact(current);
  const missing = current === undefined;
  const values = `${pin ?? (missing ? "missing" : "unknown")} → ${target ?? "unavailable"}`;
  if (!target || (!pin && !missing)) return ["?", values];
  if (!pin || semver.lt(pin, target)) return ["!", values];
  return ["✓", semver.gt(pin, target) ? `${pin} (keep; target ${target})` : values];
}

// When changing standard checks, verify the corresponding guidance in
// skills/setup-devkit/SKILL.md and docs/reference/doctor.md.
export async function survey(root, hookInstalled, log) {
  const { mise, renovate, pkl, land, manifest, manager, cli, pin, pm } = configuration(root);
  const target = await targets();
  function row(name, source, [status, detail]) {
    log(`${status} ${name}: ${detail} [${source}]`);
  }
  function check(name, source, ok, expected) {
    if (ok === undefined) row(name, source, ["?", "unavailable"]);
    else
      row(name, source, ok ? ["✓", expected] : ["!", `missing or different; expected ${expected}`]);
  }

  log("Versions (current → target)");
  for (const tool of ["hk", "gitleaks"]) {
    row(
      tool,
      `${mise.file}; mise latest --minimum-release-age 7d`,
      comparison(mise.pin(tool), target[tool]),
    );
  }
  row(CLI, `${cli.file}; npm latest`, comparison(cli.version, target.cli));
  row(
    "Hook Baseline",
    "hk.pkl; GitHub pkl-v tags",
    comparison(pkl ? pkl.version : null, target.pkl),
  );

  log("Configuration");
  check(
    "minimum_release_age",
    mise.file,
    mise.settings && mise.settings.minimum_release_age === "7d",
    "7d",
  );
  if (manifest && pin !== undefined)
    check(CLI, "package.json", Boolean(exact(pin)), "exact devDependency");
  if (pm) {
    const { file, settings, age, unit, key } = pm;
    check(
      "minimumReleaseAge",
      file,
      settings && settings.minimumReleaseAge === age,
      `${age} ${unit}`,
    );
    check(key, file, settings && Array.isArray(settings[key]) && settings[key].includes(CLI), CLI);
  } else {
    row(
      "Package cooldown and devkit exception",
      "package.json",
      !manifest
        ? ["–", "no package.json"]
        : manager
          ? ["–", "no standard for this manager"]
          : ["?", "unknown package manager"],
    );
  }
  check(
    "Hook Baseline import",
    "hk.pkl",
    pkl && Boolean(exact(pkl.version)),
    "versioned devkit package",
  );
  const hooks = ["pre-commit", "commit-msg", "pre-push"];
  if (manifest) hooks.push("post-checkout", "post-merge", "post-rewrite");
  for (const hook of hooks) check(hook, "Git hook registration", hookInstalled(hook), "active");
  const preset = "github>mrclrchtr/devkit";
  const presets = renovate.settings?.extends;
  check(
    "Renovate extends",
    renovate.file,
    renovate.settings && (Array.isArray(presets) ? presets.includes(preset) : presets === preset),
    preset,
  );
  const command = "mise exec -- hk check --all --quiet";
  const accepted = [command, `${command} --format jsonl`];
  const matches = land && accepted.includes(land.check);
  check("land.check", "devkit.toml", matches, matches ? land.check : command);
  if (matches) log("  Command selection only; downstream script coverage is not verified.");
  log(
    "Nothing changed. Review deviations (!) and verify unavailable evidence (?) before applying changes.",
  );
}
