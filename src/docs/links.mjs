/**
 * Check the Markdown files of the repository: a relative link must name an
 * existing file and heading, and an inline code span that names a repository
 * path must name a tracked one. External links are not requested.
 *
 * Without files it checks every tracked and every untracked, not ignored
 * Markdown file, so a new document is checked before it is staged. The
 * `[docs]` table of `devkit.toml` adds ignored path prefixes (`ignore`) and
 * paths that documents name although they do not exist (`absent-paths`).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config.mjs";
import { git } from "../git.mjs";

export const USAGE = "Usage: devkit docs links [<file.md>...]";

// Vendored agent skills are not maintained in the repository that installs them.
const IGNORED = [".agents/", ".pi/", ".claude/"];
const FENCED_BLOCK = /^(```|~~~)[\s\S]*?^\1[^\n]*$/gm;
const blank = (text) => text.replace(/[^\n]/g, "");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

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

/** Relative link targets outside code, with their line numbers. */
export function relativeLinks(markdown) {
  const text = markdown
    .replace(FENCED_BLOCK, blank)
    .replace(/`[^`\n]*`/g, (code) => " ".repeat(code.length));
  const links = [];
  const pattern = /\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  for (const match of text.matchAll(pattern)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) continue;
    links.push({ target, line: lineOf(text, match.index) });
  }
  return links;
}

/**
 * Paths below one of the `roots` (top-level directories) named in inline code
 * outside fenced blocks, with their line numbers. Globs and placeholders are
 * no paths; a `:line` or `#anchor` suffix is dropped.
 */
export function codePaths(markdown, roots) {
  const text = markdown.replace(FENCED_BLOCK, blank);
  const paths = [];
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const path = match[1].replace(/(?::\d+(?:-\d+)?|#.*)$/, "");
    const slash = path.indexOf("/");
    if (slash < 1 || !roots.has(path.slice(0, slash))) continue;
    if (/[\s*<>{}…$]/.test(path) || path.includes("...")) continue;
    paths.push({ path, line: lineOf(text, match.index) });
  }
  return paths;
}

const listFiles = (root, args) =>
  git(["ls-files", "-z", ...args], { cwd: root })
    .split("\0")
    .filter(Boolean);

/**
 * Tracked files and their parent directories. CI checks out only tracked
 * files, so a path that exists locally because Git ignores it does not count.
 */
function trackedPaths(root) {
  const paths = new Set();
  for (const file of listFiles(root, [])) {
    paths.add(file);
    for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) {
      paths.add(file.slice(0, end));
    }
  }
  return paths;
}

function brokenLinks(root, files, absent) {
  const tracked = trackedPaths(root);
  const roots = new Set([...tracked].filter((path) => !path.includes("/")));
  const anchorCache = new Map();
  const anchorsOf = (path) => {
    if (!anchorCache.has(path)) anchorCache.set(path, headingAnchors(readFileSync(path, "utf8")));
    return anchorCache.get(path);
  };
  const broken = [];
  for (const file of files) {
    const source = join(root, file);
    const markdown = readFileSync(source, "utf8");
    for (const { path, line } of codePaths(markdown, roots)) {
      if (absent.has(path) || tracked.has(path.replace(/\/+$/, ""))) continue;
      // CI checks out tracked files only, so a new file must be staged.
      const reason = existsSync(join(root, path))
        ? "untracked path (stage it with git add)"
        : "missing path";
      broken.push({ file, line, target: path, reason });
    }
    for (const { target, line } of relativeLinks(markdown)) {
      const [rawPath, rawAnchor] = target.split("#");
      const path = decodeURIComponent(rawPath.split("?")[0]);
      const resolved = !path
        ? source
        : path.startsWith("/")
          ? join(root, path)
          : resolve(dirname(source), path);
      if (!existsSync(resolved)) {
        broken.push({ file, line, target, reason: "missing file" });
      } else if (rawAnchor && resolved.endsWith(".md") && statSync(resolved).isFile()) {
        if (!anchorsOf(resolved).has(decodeURIComponent(rawAnchor).toLowerCase())) {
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
  const ignored = [...IGNORED, ...(config.ignore ?? [])];
  const candidates =
    named.length > 0
      ? named.map((file) => relative(root, resolve(file)))
      : listFiles(root, ["--cached", "--others", "--exclude-standard", "*.md"]);
  const files = candidates
    .filter((file) => !ignored.some((prefix) => file.startsWith(prefix)))
    .filter((file) => existsSync(join(root, file)));
  const broken = brokenLinks(root, files, new Set(config["absent-paths"] ?? []));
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
