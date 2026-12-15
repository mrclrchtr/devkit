import { execFile } from "node:child_process";
import { promisify } from "node:util";

import semver from "semver";

const run = promisify(execFile);
const timeout = 10_000;

// Only stable, exact versions may reach the report, never raw tool or registry output.
export function exact(value) {
  return typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value) && semver.valid(value)
    ? value
    : undefined;
}

async function latest(tool) {
  // Resolve the standard independently of project aliases and environment scripts.
  const child = run("mise", ["latest", tool, "--minimum-release-age", "7d"], {
    cwd: "/",
    timeout,
    killSignal: "SIGKILL",
  });
  child.child.stdin?.end();
  const version = exact((await child).stdout.trim());
  return version && tool === "hk" && semver.lt(version, "2.15.0") ? "2.15.0" : version;
}

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error" });
  if (!response.ok) throw new Error("Version source unavailable");
  return response.json();
}

async function baseline() {
  const refs = await json(
    "https://api.github.com/repos/mrclrchtr/devkit/git/matching-refs/tags/pkl-v",
  );
  if (!Array.isArray(refs)) return undefined;
  const versions = refs
    .map(({ ref }) => exact(ref.match(/^refs\/tags\/pkl-v(.+)$/)?.[1]))
    .filter((version) => version !== undefined);
  return versions.sort(semver.rcompare)[0];
}

export async function targets() {
  const results = await Promise.allSettled([
    latest("hk"),
    latest("gitleaks"),
    json("https://registry.npmjs.org/@mrclrchtr%2fdevkit/latest").then((pkg) =>
      pkg && typeof pkg === "object" && "version" in pkg ? exact(pkg.version) : undefined,
    ),
    baseline(),
  ]);
  const [hk, gitleaks, cli, pkl] = results.map((result) =>
    result.status === "fulfilled" ? result.value : undefined,
  );
  return { hk, gitleaks, cli, pkl };
}
