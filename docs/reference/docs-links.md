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
  must match a GitHub heading anchor of the target Markdown file.
- **Paths.** An inline code span that starts with a tracked top-level directory
  (`src/land/land.mjs`, also with a `:line` suffix) must name a tracked file or
  directory, because CI checks out tracked files only. Globs and placeholders
  are not paths; `absent-paths` in `devkit.toml` lists the exceptions.
- **hk.** As a pre-commit step on the staged Markdown files:

  ```pkl
  ["docs-links"] {
    glob = List("**/*.md")
    check = "pnpm exec devkit docs links {{files}}"
    stomp = true
  }
  ```
