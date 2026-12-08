/**
 * Check the Markdown files of the repository: a relative link must name an
 * existing file and heading, and an inline code span that names a repository
 * path must name a tracked one. A GitHub link to the repository's own main
 * branch must name an existing file too: a package links its unshipped
 * repository files that way, and a rename would break them unnoticed. External
 * links are not requested.
 *
 * Without files it checks every tracked and every untracked, not ignored
 * Markdown file, so a new document is checked before it is staged. The
 * `[docs]` table of `devkit.toml` adds ignored path prefixes (`ignore`),
 * checks prefixes of the skipped agent directories again (`include`), names
 * paths that documents name although they do not exist (`absent-paths`), and
 * installed directories whose paths are checked against the file system
 * (`installed-roots`).
 *
 * In a skill, a directory with a `SKILL.md`, a code-span path is resolved
 * from the skill directory first, then from the repository root: skills name
 * their bundled files relative to the skill root
 * (https://agentskills.io/specification#file-references).
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git, runGit } from "../git.mjs";

export const USAGE = "Usage: devkit docs links [<file.md>...]";

// Vendored agent skills are not maintained in the repository that installs
// them; `include` checks the repository's own files under these prefixes.
const AGENT_DIRECTORIES = [".agents/", ".pi/", ".claude/"];
const FENCED_BLOCK = /^(```|~~~)[\s\S]*?^\1[^\n]*$/gm;
const blank = (text) => text.replace(/[^\n]/g, "");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const withoutDotSlash = (path) => path.replace(/^(?:\.\/)+/, "");

/** GitHub heading anchors: lower case, punctuation removed, spaces to hyphens. */
export function headingAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  for (const line of markdown.replace(FENCED_BLOCK, "").split("\n")) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const slug = heading[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  for (const id of markdown.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(id[1]);
  return anchors;
}

/** Link targets outside code, with their line numbers. */
function markdownLinks(markdown) {
  const text = markdown
    .replace(FENCED_BLOCK, blank)
    .replace(/`[^`\n]*`/g, (code) => " ".repeat(code.length));
  const pattern = /\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  return [...text.matchAll(pattern)].map((match) => ({
    target: match[1],
    line: lineOf(text, match.index),
  }));
}

/** Relative link targets outside code, with their line numbers. */
export const relativeLinks = (markdown) =>
  markdownLinks(markdown).filter(
    ({ target }) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("//"),
  );

/**
 * Links outside code to a file or directory of `repository` (`owner/name`) on
 * GitHub's main branch; `local` is the root-relative target, such as `/docs/a.md#x`.
 */
function repositoryLinks(markdown, repository) {
  const prefix = `https://github.com/${repository}/`.toLowerCase();
  const links = [];
  for (const { target, line } of markdownLinks(markdown)) {
    if (!target.toLowerCase().startsWith(prefix)) continue;
    const rest = /^(?:blob|tree)\/main(?=$|[/?#])(\/[^?#]*)?(.*)$/.exec(
      target.slice(prefix.length),
    );
    if (rest) links.push({ target, line, local: `${rest[1] ?? "/"}${rest[2]}` });
  }
  return links;
}

/**
 * The decoded path of a link target without query, and its decoded anchor in
 * lower case ("" for none); null for a malformed % escape.
 */
export function linkParts(target) {
  const [path, anchor = ""] = target.split("#");
  try {
    return {
      path: decodeURIComponent(path.split("?")[0]),
      anchor: decodeURIComponent(anchor).toLowerCase(),
    };
  } catch {
    return null;
  }
}

/** `owner/name` of the GitHub remote `origin`; null without one. Offline, as the hook runs. */
function githubRepository(root) {
  const url = runGit(["remote", "get-url", "origin"], { cwd: root }).stdout?.trim() ?? "";
  return /(?:^|[@/])github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;
}

/**
 * Paths named in inline code outside fenced blocks that `checked` accepts,
 * with the span as `written` and their line numbers. Globs and placeholders
 * are no paths; a `:line` or `#anchor` suffix is dropped. A leading `./` is
 * dropped before the check, so `./docs/a.md` is checked as `docs/a.md`. A
 * span whose first segment is then still `.`, `..`, or empty is skipped: it
 * names no path from the repository root or the skill root, and `<skill>/.`
 * and `<skill>/..` always exist.
 */
export function codePaths(markdown, checked) {
  const text = markdown.replace(FENCED_BLOCK, blank);
  const paths = [];
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const written = match[1].replace(/(?::\d+(?:-\d+)?|#.*)$/, "");
    const path = withoutDotSlash(written);
    const top = path.split("/")[0];
    if (written.indexOf("/") < 1 || ["", ".", ".."].includes(top) || !checked(path)) continue;
    if (/[\s*<>{}…$]/.test(path) || path.includes("...")) continue;
    paths.push({ path, written, line: lineOf(text, match.index) });
  }
  return paths;
}

const listFiles = (root, args) =>
  git(["ls-files", "-z", ...args], { cwd: root })
    .split("\0")
    .filter(Boolean);

/** The parent directories of a root-relative `file`, nearest first. */
function* ancestors(file) {
  for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) {
    yield file.slice(0, end);
  }
}

/**
 * Tracked files and their parent directories. CI checks out only tracked
 * files, so a path that exists locally because Git ignores it does not count.
 */
function trackedPaths(root) {
  const paths = new Set();
  for (const file of listFiles(root, [])) {
    paths.add(file);
    for (const directory of ancestors(file)) paths.add(directory);
  }
  return paths;
}

/**
 * The nearest directory above `file` with a `SKILL.md`; null outside a skill.
 * An unstaged `SKILL.md` counts, so a new skill gets the hint to stage its files.
 */
function skillOf(root, file) {
  for (const directory of ancestors(file)) {
    if (existsSync(join(root, directory, "SKILL.md"))) return directory;
  }
  return null;
}

function brokenLinks(root, files, absent, installed) {
  const tracked = trackedPaths(root);
  const repository = githubRepository(root);
  const roots = new Set([...tracked].filter((path) => !path.includes("/")));
  const installedRoot = (path) =>
    installed.find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  const reportedRoots = new Set();
  const anchorCache = new Map();
  const anchorsOf = (path) => {
    if (!anchorCache.has(path)) anchorCache.set(path, headingAnchors(readFileSync(path, "utf8")));
    return anchorCache.get(path);
  };
  const broken = [];
  for (const file of files) {
    const source = join(root, file);
    const markdown = readFileSync(source, "utf8");
    const skill = skillOf(root, file);
    const inSkill = (path) => (skill ? `${skill}/${path}` : null);
    const checked = (path) => {
      const top = inSkill(path.split("/")[0]);
      return (
        installedRoot(path) !== undefined ||
        roots.has(path.split("/")[0]) ||
        (top !== null && existsSync(join(root, top)))
      );
    };
    for (const { path, written, line } of codePaths(markdown, checked)) {
      if (absent.has(path)) continue;
      const own = inSkill(path);
      if (own && tracked.has(own.replace(/\/+$/, ""))) continue;
      const prefix = installedRoot(path);
      // An installed root exists only after the dependency install, so its
      // paths are checked against the file system, not against tracked files.
      if (prefix !== undefined) {
        if (!existsSync(join(root, prefix))) {
          if (!reportedRoots.has(prefix)) {
            reportedRoots.add(prefix);
            const reason = "missing installed root (install the dependencies first)";
            broken.push({ file, line, target: prefix, reason });
          }
        } else if (!existsSync(join(root, path))) {
          broken.push({ file, line, target: written, reason: "missing installed path" });
        }
        continue;
      }
      if (tracked.has(path.replace(/\/+$/, ""))) continue;
      // CI checks out tracked files only, so a new file must be staged.
      const locations = own ? [own, path] : [path];
      const reason = locations.some((location) => existsSync(join(root, location)))
        ? "untracked path (stage it with git add)"
        : "missing path";
      broken.push({ file, line, target: written, reason });
    }
    const links = [
      ...relativeLinks(markdown).map((link) => ({ ...link, local: link.target })),
      ...(repository ? repositoryLinks(markdown, repository) : []),
    ].sort((a, b) => a.line - b.line);
    for (const { target, line, local } of links) {
      const parts = linkParts(local);
      if (!parts) {
        broken.push({ file, line, target, reason: "malformed % escape (write % as %25)" });
        continue;
      }
      const { path, anchor } = parts;
      const resolved = !path
        ? source
        : path.startsWith("/")
          ? join(root, path)
          : resolve(dirname(source), path);
      if (!existsSync(resolved)) {
        broken.push({ file, line, target, reason: "missing file" });
      } else if (anchor && resolved.endsWith(".md") && statSync(resolved).isFile()) {
        if (!anchorsOf(resolved).has(anchor)) {
          broken.push({ file, line, target, reason: "missing heading" });
        }
      }
    }
  }
  return broken;
}

export function docsLinks(argv, log = console.log) {
  let named;
  try {
    named = parseArgs({ args: argv, allowPositionals: true }).positionals;
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const root = git(["rev-parse", "--show-toplevel"]);
  const config = loadConfig(root).docs;
  const under = (file, prefixes) => (prefixes ?? []).some((prefix) => file.startsWith(prefix));
  const skipped = (file) =>
    under(file, config.ignore) || (under(file, AGENT_DIRECTORIES) && !under(file, config.include));
  const candidates =
    named.length > 0
      ? // A file named through a symbolic link, such as a linked skill, is
        // checked at its target, as without named files.
        [
          ...new Set(
            named.map((file) =>
              existsSync(file)
                ? relative(realpathSync(root), realpathSync(file))
                : relative(root, resolve(file)),
            ),
          ),
        ]
      : listFiles(root, ["--cached", "--others", "--exclude-standard", "*.md"]);
  const files = candidates
    .filter((file) => !skipped(file))
    .filter((file) => existsSync(join(root, file)));
  const installed = (config["installed-roots"] ?? []).map((prefix) => prefix.replace(/\/+$/, ""));
  const absent = new Set((config["absent-paths"] ?? []).map(withoutDotSlash));
  const broken = brokenLinks(root, files, absent, installed);
  if (broken.length > 0) {
    throw new Error(
      [
        `${broken.length} broken link(s) or path(s) in Markdown files:`,
        ...broken.map(({ file, line, target, reason }) => `${file}:${line}: ${reason}: ${target}`),
      ].join("\n"),
    );
  }
  log(`✓ Links and paths in ${files.length} Markdown file(s) exist.`);
}
