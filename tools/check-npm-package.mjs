import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import manifest from "../package.json" with { type: "json" };
import { tarballProblems } from "../src/release/publish.mjs";

// A link can resolve in the checkout but point outside the installed package.
const out = mkdtempSync(join(tmpdir(), "devkit-pack-"));
try {
  const tarball = join(out, "devkit.tgz");
  execFileSync("bun", ["pm", "pack", "--filename", tarball, "--quiet"]);
  const problems = tarballProblems(tarball, manifest, manifest.version);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
