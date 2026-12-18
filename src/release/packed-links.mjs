/**
 * The relative links of the Markdown files in a package tarball that name no
 * entry of the tarball. Agents read a package's documents under
 * `node_modules/<name>/`, where a link to a repository file the package does
 * not ship is dead, although `devkit docs links` passes in the repository.
 */
import { posix } from "node:path";

import { linkParts, relativeLinks } from "../docs/links.mjs";

const PREFIX = "package/";

/**
 * `entries` are tarball paths such as `package/README.md`; `read` returns the
 * text of one, or null. npm tarballs have no directory entries, so a link to
 * a directory counts when an entry lies below it.
 */
export function packedLinkProblems(entries, read) {
  const paths = new Set(entries);
  for (const entry of entries) {
    for (let end = entry.lastIndexOf("/"); end > 0; end = entry.lastIndexOf("/", end - 1)) {
      paths.add(entry.slice(0, end));
    }
  }
  const problems = [];
  for (const file of entries.filter((entry) => /\.md$/i.test(entry))) {
    const name = file.slice(PREFIX.length);
    const markdown = read(file);
    if (markdown === null) {
      problems.push(`${name} is not readable`);
      continue;
    }
    for (const { target, line } of relativeLinks(markdown)) {
      const path = linkParts(target)?.path;
      if (path === undefined) {
        problems.push(`${name}:${line}: ${target} is not a valid link; write % as %25`);
        continue;
      }
      if (!path) continue;
      // A root-relative link means the repository root on GitHub; a package has none.
      // `paths` holds only `package` and paths below it, so `../` out of it never matches.
      const resolved = path.startsWith("/")
        ? null
        : posix.normalize(posix.join(posix.dirname(file), path)).replace(/\/+$/, "");
      if (resolved !== null && paths.has(resolved)) continue;
      problems.push(
        `${name}:${line}: ${target} is not in the tarball. Check whether the file should be included, the relative link is incorrect, or an absolute URL is appropriate.`,
      );
    }
  }
  return problems;
}
