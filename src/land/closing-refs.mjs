// GitHub closes an issue named by a closing keyword in a commit message only
// when the commit reaches the default branch on GitHub. In a repository whose
// `main` only the maintainer pushes, that is later than the landing, so land
// names the issues and the commands that close them now. It also names the
// commands that list the open issues they block: those learn only from a
// comment what shipped, which can differ from the plan they waited for.

// The closing keywords and reference forms GitHub documents, plus the issue
// URL form it also honors; the trailing lookahead keeps `#5x` and
// `/issues/6/comments` from counting as `#5` and issue 6.
// https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
const CLOSING_REF = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::\s*|\s+)` +
    String.raw`(?:([\w.-]+/[\w.-]+)?#(\d+)|https?://github\.com/([\w.-]+/[\w.-]+)/issues/(\d+))(?![\w/])`,
  "giu",
);

/** How an issue is named in text: `#N` or `owner/repo#N`. */
export const issueName = ({ repo, number }) => `${repo ?? ""}#${number}`;

/**
 * The issues that closing keywords in `messages` close, in order of appearance
 * and without duplicates, as `{ repo, number }`; `repo` is `owner/repo`, or
 * null for an issue of the repository itself. Each message is matched on its
 * own, so a keyword at the end of one cannot close a reference that starts the
 * next.
 */
export function closedIssues(messages) {
  const issues = new Map();
  for (const message of messages) {
    for (const match of message.matchAll(CLOSING_REF)) {
      const issue = { repo: match[1] ?? match[3] ?? null, number: Number(match[2] ?? match[4]) };
      // GitHub treats owner and repository names case-insensitively.
      const key = issueName(issue).toLowerCase();
      if (!issues.has(key)) issues.set(key, issue);
    }
  }
  return [...issues.values()];
}

const quote = (word) =>
  /^[\w./:@%+=,-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

const targetOf = ({ repo, number }) => `${number}${repo ? ` -R ${quote(repo)}` : ""}`;

/** The shell command that closes an issue and removes `labels` from it. */
export function closeCommand(issue, labels = []) {
  const target = targetOf(issue);
  const close = `gh issue close ${target}`;
  if (labels.length === 0) return close;
  const remove = labels.map((label) => `--remove-label ${quote(label)}`).join(" ");
  return `${close} && gh issue edit ${target} ${remove}`;
}

export const openDependents = {
  command: ["gh", "issue", "view"],
  json: "blocking",
  jq: '.blocking.nodes[] | select(.state == "OPEN") | .url',
};

/**
 * The shell command that lists the URLs of the open issues that `issue` blocks
 * through GitHub's issue dependencies, also those in other repositories.
 */
export function blockedCommand(issue) {
  const { command, json, jq } = openDependents;
  return `${command.join(" ")} ${targetOf(issue)} --json ${json} --jq ${quote(jq)}`;
}
