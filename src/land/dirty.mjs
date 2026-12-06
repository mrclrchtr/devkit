// A landing refused for a dirty worktree names the files, so the reader can
// tell its own work from files that another session put there. The age of an
// untracked file shows whether it arrived during the session; it is relative
// because an agent often does not know the current time.

const MAX_LISTED = 20;

/**
 * The entries of `git status --porcelain -z --no-renames` output as
 * `{ code, path }`.
 */
export function statusEntries(output) {
  return output
    .split("\0")
    .filter(Boolean)
    .map((entry) => ({ code: entry.slice(0, 2), path: entry.slice(3) }));
}

/** How long ago `then` was, from `now`, in the largest whole unit. */
export function age(then, now) {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return "less than 1 min ago";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * One line per entry, at most `MAX_LISTED`, then how many more there are. An
 * untracked entry adds the age of its modification time; `mtimeOf` returns
 * undefined for a path that is gone.
 */
export function dirtyLines(entries, mtimeOf, now) {
  const lines = entries.slice(0, MAX_LISTED).map(({ code, path }) => {
    const mtime = code === "??" ? mtimeOf(path) : undefined;
    return `${code} ${path}${mtime === undefined ? "" : `  (modified ${age(mtime, now)})`}`;
  });
  if (entries.length > MAX_LISTED) lines.push(`… and ${entries.length - MAX_LISTED} more`);
  return lines;
}
