import { git } from "../git.mjs";
import { plural } from "../text.mjs";

// Cherry marks ignore whitespace. Require identical paths, modes and full blob
// IDs on both sides of each change, even if this refuses some safe rebases.
function patchOf(id) {
  return git(
    [
      "diff-tree",
      "-z",
      "-r",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--ignore-submodules=none",
      "--no-commit-id",
      id,
    ],
    { encoding: "latin1" },
  );
}

function commitsIn(range) {
  const lines = git([
    "log",
    "--reverse",
    "--no-show-signature",
    "--format=%H%x09%P%x09%h %s",
    range,
  ]);
  if (!lines) return [];
  return lines.split("\n").map((line) => {
    const [id, parent, ...label] = line.split("\t");
    return { id, parent, label: label.join("\t") };
  });
}

/** Only reconcile a mismatch for a linear branch with one exact peer per skip. */
export function reconcile(base, head, expect, count, noRebase) {
  const message = `Expected ${plural(expect, "commit")}, found ${count}; main unchanged.`;
  const range = `${base}...${head}`;
  const marked = (side) =>
    git(["log", "--no-show-signature", "--cherry-mark", side, "--format=%m%H", range])
      .split("\n")
      .filter((line) => line.startsWith("="))
      .map((line) => line.slice(1));
  const copies = new Set(marked("--right-only"));
  if (count < expect || !copies.size) {
    throw new Error(
      `${message}\nReview the listed commits. If all are intended, rerun with --expect ${count}.`,
    );
  }
  const commits = commitsIn(`${base}..${head}`);
  const skipped = commits.filter(({ id }) => copies.has(id));
  const intended = commits.filter(({ id }) => !copies.has(id));
  function refuse() {
    throw new Error(
      [
        message,
        "Possible copies already on main under other hashes:",
        ...skipped.map(({ label }) => `  ${label}`),
        "Review the commits, run `git rebase main` manually, verify the result and land again.",
      ].join("\n  "),
    );
  }
  if (
    noRebase ||
    intended.length !== expect ||
    commits.length !== count ||
    commits.some(({ parent }) => !parent || parent.includes(" "))
  ) {
    refuse();
  }
  const mainPatches = marked("--left-only").map(patchOf);
  const changes = skipped.map(({ id }) => patchOf(id));
  const patches = intended.map(({ id }) => patchOf(id));
  if (
    mainPatches.length !== changes.length ||
    new Set(changes).size !== changes.length ||
    changes.some((patch) => !patch || !mainPatches.includes(patch)) ||
    patches.some((patch) => !patch)
  ) {
    refuse();
  }
  return { base, head, patches, skipped, intended };
}

/** Compare with the original intent, never with the result of a previous retry. */
export function verifyReplay(base, head, expected) {
  const commits = commitsIn(`${base}..${head}`);
  if (
    commits.length !== expected.patches.length ||
    commits.at(-1)?.id !== head ||
    commits.some(
      ({ id, parent }, index) =>
        parent !== (commits[index - 1]?.id ?? base) || patchOf(id) !== expected.patches[index],
    )
  ) {
    throw new Error(
      `Rebase did not preserve the expected ${plural(expected.patches.length, "commit")}; nothing landed. Inspect the rebased branch and the original tip ${expected.head} before landing again.`,
    );
  }
}
