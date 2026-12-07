# `devkit docs links`

Check the links and repository paths in Markdown files. External links are not
requested.

```sh
devkit docs links [<file.md>...]
```

- **Files.** Without arguments, every tracked and every untracked, not ignored
  Markdown file, so a new document is checked before it is staged. `.agents/`,
  `.pi/`, `.claude/`, and the `ignore` prefixes of `devkit.toml` are skipped.
- **Links.** A relative link must name an existing file; a link to a heading
  must match a GitHub heading anchor of the target Markdown file. A link with
  a malformed `%` escape is reported.
- **Own GitHub links.** A link to `https://github.com/<owner>/<repo>/blob/main/…`
  or `…/tree/main/…`, where `<owner>/<repo>` is the GitHub remote `origin`, is
  checked like a link from the repository root. Packages link their unshipped
  repository files that way
  ([`devkit release publish`](release.md#devkit-release-publish)), and a
  rename would break such a link unnoticed. Without a GitHub `origin` it is
  skipped.
- **Paths.** An inline code span that starts with a tracked top-level directory
  (`src/land/land.mjs`, also with a `:line` suffix) must name a tracked file or
  directory, because CI checks out tracked files only. Globs and placeholders
  are not paths; `absent-paths` in `devkit.toml` lists the exceptions.
- **Installed paths.** An inline code span that starts with one of the
  `installed-roots` of `devkit.toml`, such as
  `node_modules/@earendil-works/pi-coding-agent/docs/extensions.md`, must name
  an existing file or directory, checked against the file system because the
  root exists only after the dependency install. The span is checked as
  written, so the root is a path, not a package name. A missing root is
  reported once, with the hint to install the dependencies first, instead of
  once per path under it.
- **hk.** As a pre-commit step on the staged Markdown files:

  ```pkl
  ["docs-links"] {
    glob = List("**/*.md")
    check = "pnpm exec devkit docs links {{files}}"
    stomp = true
  }
  ```
