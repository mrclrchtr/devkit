# `devkit docs links`

Check the links and repository paths in Markdown files. External links are not
requested.

```sh
devkit docs links [<file.md>...]
```

- **Files.** Without arguments, every tracked and every untracked, not ignored
  Markdown file, so a new document is checked before it is staged. The agent
  directories `.agents/`, `.pi/`, and `.claude/` hold vendored skills and are
  skipped, unless a file is under one of the `include` prefixes of
  `devkit.toml`, such as `.agents/skills/release/` for a skill the repository
  maintains itself. Files
  under the `ignore` prefixes are always skipped. Named files are filtered the
  same way. A file in a symbolically linked directory, such as a linked skill,
  is checked once, at its target.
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
  are not paths; `absent-paths` in `devkit.toml` lists the exceptions. A
  leading `./` is dropped before the check, so `./README.md` is checked as
  `README.md` and `./.claude.local.md` is skipped when no `.claude.local.md`
  is tracked; a span that starts with `../` is skipped. A leading `./` of
  an `absent-paths` entry is dropped the same way.
- **Skill paths.** A skill is a directory with a `SKILL.md`. In every
  Markdown file of a skill, at any depth, a code-span path is resolved from
  the skill directory first and then from the repository root, because skills
  name their bundled files relative to the skill root
  ([Agent Skills specification](https://agentskills.io/specification#file-references)).
  A span whose first segment is a top-level entry of the skill, such as
  `references/guide.md`, is checked even when the repository root has no such
  entry.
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
