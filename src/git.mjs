import { spawnSync } from "node:child_process";

/** Run git and return the full result without throwing. */
export function runGit(args, options = {}) {
  return spawnSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

/** Run git and return trimmed stdout; throw with its output on failure. */
export function git(args, options = {}) {
  return gitOutput(args, options, runGit(args, options));
}

function gitOutput(args, options, result) {
  if (result.error) throw new Error(`git: ${result.error.message}`);
  if (result.status !== 0) {
    // Outside a repository the first git call of every command fails; name the
    // cause instead of repeating git's bare "fatal: not a git repository".
    if (/^fatal: not a git repository/m.test(result.stderr)) {
      const directory = options.cwd ?? process.cwd();
      throw new Error(`Run devkit inside a Git repository; ${directory} is not in one.`);
    }
    throw new Error(`git ${args.join(" ")} failed:\n${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

/** The worktrees as `{ path, branch }`; the main worktree comes first. */
export function listWorktrees(options = {}) {
  const args = ["worktree", "list", "--porcelain"];
  const nulArgs = [...args, "-z"];
  const result = runGit(nulArgs, options);
  // Older Git rejects -z with a usage error. Preserve its line-based format.
  const legacy = result.status === 129;
  const output = legacy ? git(args, options) : gitOutput(nulArgs, options, result);
  const separator = legacy ? "\n" : "\0";
  return output
    .split(separator + separator)
    .filter((block) => block.startsWith("worktree "))
    .map((block) => {
      const lines = block.split(separator);
      const branch = lines.find((line) => line.startsWith("branch refs/heads/"));
      return {
        path: lines[0].slice("worktree ".length),
        branch: branch?.slice("branch refs/heads/".length) ?? null,
      };
    });
}

/** Path of the worktree that has `branch` checked out, or null. */
export function worktreeOf(branch, options = {}) {
  return listWorktrees(options).find((worktree) => worktree.branch === branch)?.path ?? null;
}
