import { execFileSync } from "node:child_process";

import { tail } from "../text.mjs";

/** gh output of an error that a later identical request can pass: a 5xx or a broken connection. */
export const TRANSIENT = /HTTP 5\d\d|stream error|timeout|ECONNRESET/i;

/** Block for `seconds`; the commands are synchronous, so they wait without a timer. */
export const sleep = (seconds) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);

// The watcher awaits progress between attempts; other callers sleep directly.
export function retryDelay(attempt, retries = 3) {
  return attempt < retries ? attempt * 5 : 0;
}

/**
 * Run the GitHub CLI and return stdout. Transient GitHub errors are retried,
 * because a single HTTP 5xx or stream error should not fail a command.
 * @param {string[]} args
 * @param {{ input?: string, retries?: number, maxBuffer?: number }} [options]
 */
export function gh(args, { input, retries, maxBuffer = 256 * 1024 * 1024 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("gh", args, {
        encoding: "utf8",
        input,
        maxBuffer,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (error) {
      const detail = String(error.stderr || error.message);
      const delay = retryDelay(attempt, retries);
      if (!TRANSIENT.test(detail) || !delay) {
        throw new Error(`gh ${args.join(" ")}: ${tail(detail, 20)}`, { cause: error });
      }
      sleep(delay);
    }
  }
}

export const ghJson = (args, options) => JSON.parse(gh(args, options));

/** The JSON of a GitHub REST GET, or null when GitHub answers 404. */
export function ghFind(path) {
  try {
    return ghJson(["api", path]);
  } catch (error) {
    if (/\(HTTP 404\)/.test(error.message)) return null;
    throw error;
  }
}

/** POST a JSON body to a GitHub REST path. */
export const ghPost = (path, body) =>
  ghJson(["api", "--method", "POST", path, "--input", "-"], { input: JSON.stringify(body) });

/** `owner/name` of the repository: GitHub Actions' GITHUB_REPOSITORY, else the checkout's. */
export function currentRepository(options = {}) {
  return (
    process.env.GITHUB_REPOSITORY ||
    gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], options).trim()
  );
}
