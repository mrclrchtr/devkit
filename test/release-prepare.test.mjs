import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  devkit,
  isolatedEnv,
  PKL_UNIT_FILES,
  pushedHistory,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const DRAFT =
  "## [1.1.0](https://example.invalid/compare/v1.0.0...v1.1.0) (2026-12-04)\n\n### Features\n\n* two";
const PKL_DRAFT =
  "## [0.1.0](https://example.invalid/compare/...pkl-v0.1.0) (2026-12-04)\n\n* **pkl:** baseline";
const PKL_PATTERN = "^pkl-v[0-9]+\\.[0-9]+\\.[0-9]+$";
const NPM_PATTERN = "^v[0-9]+\\.[0-9]+\\.[0-9]+$";
const repository = pushedHistory();

/**
 * A repository on `main`, equal to `origin/main`, with package.json 1.0.0 tagged
 * v1.0.0 and one `feat: two` commit after it. A stand-in for mise logs every
 * call to `mise.log`, works only in the repository root, and fails a tool
 * whose name has a `fail-<tool>` file. It answers `git-cliff --bumped-version`
 * with the file `bumped` (`pkl-bumped` for the pkl tags), a draft of a
 * `pkl-v` tag with `pkl-draft`, `git-cliff … --include-path` with
 * `package-draft`, other git-cliff calls with `draft`, and
 * `bun install --lockfile-only` by appending to bun.lock.
 */
function fixture({ files = {}, tag = true } = {}) {
  const root = temporaryDirectory("devkit-release-test-");
  const repo = join(root, "repo");
  const tools = join(root, "bin");
  standIn(tools, "mise", [
    `echo "$*" >> "${root}/mise.log"`,
    '[ "$1 $2" = "exec --" ] || exit 2',
    "shift 2",
    `[ -f "${root}/fail-$1" ] && { echo "$1 broke"; exit 1; }`,
    `[ "$PWD" = "${repo}" ] || { echo "not in the repository root"; exit 4; }`,
    'case "$*" in',
    `  "git-cliff --bumped-version"*pkl-v*) cat "${root}/pkl-bumped" ;;`,
    `  "git-cliff --bumped-version"*) cat "${root}/bumped" ;;`,
    `  git-cliff*"--tag pkl-v"*) cat "${root}/pkl-draft" ;;`,
    `  git-cliff*--include-path*) cat "${root}/package-draft" ;;`,
    `  git-cliff*) cat "${root}/draft" ;;`,
    '  "bun install --lockfile-only") echo changed >> bun.lock ;;',
    "  *) exit 3 ;;",
    "esac",
  ]);
  writeFileSync(join(root, "bumped"), "v1.1.0\n");
  writeFileSync(join(root, "pkl-bumped"), "pkl-v0.1.0\n");
  writeFileSync(join(root, "pkl-draft"), `${PKL_DRAFT}\n`);
  writeFileSync(join(root, "draft"), `${DRAFT}\n`);
  writeFileSync(join(root, "package-draft"), "## [1.1.0]\n\n### Features\n\n* **a:** two\n");
  const env = isolatedEnv(tools);
  const {
    git,
    write,
    read,
    commit: commitFiles,
  } = repository(root, env, [
    {
      message: "feat: one",
      files: {
        "package.json": '{\n  "name": "root",\n  "version": "1.0.0"\n}\n',
        "CHANGELOG.md":
          "# Changelog\n\n## [1.0.0](https://example.invalid) (2026-12-01)\n\n* one\n",
        ...files,
        "feat-one.txt": "feat: one\n",
      },
      tag: tag ? "v1.0.0" : undefined,
    },
    { message: "feat: two", files: { "feat-two.txt": "feat: two\n" } },
  ]);
  // Commits a file named after the message unless `file` is null.
  const commit = (message, file = `${message.replace(/\W+/g, "-")}.txt`) =>
    commitFiles(message, file ? { [file]: `${message}\n` } : {});
  const prepare = (...args) => devkit(repo, env, "release", "prepare", ...args);
  const calls = () => {
    try {
      return readFileSync(join(root, "mise.log"), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { root, repo, env, git, write, read, commit, prepare, calls };
}

describe("devkit release prepare", () => {
  it("sets the version and inserts git-cliff's draft below the changelog title", () => {
    const { read, git, prepare, calls } = fixture();

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(read("package.json")).version, "1.1.0");
    assert.equal(
      read("CHANGELOG.md"),
      `# Changelog\n\n${DRAFT}\n\n## [1.0.0](https://example.invalid) (2026-12-01)\n\n* one\n`,
    );
    assert.deepEqual(calls(), [
      "exec -- git-cliff --bumped-version --use-branch-tags v1.0.0..HEAD",
      "exec -- git-cliff v1.0.0..HEAD --tag v1.1.0 --strip all",
    ]);
    assert.match(
      result.stdout,
      /# Prepared 1\.1\.0\n\n- Previous tag: v1\.0\.0\n- Commits: v1\.0\.0\.\.HEAD\n- Changed files: package\.json, CHANGELOG\.md/,
    );
    assert.match(result.stdout, /\* two/);
    assert.equal(git("tag", "--list"), "v1.0.0");
    assert.equal(git("log", "-1", "--format=%s"), "feat: two");
  });

  it("runs git-cliff in the repository root when started in a subdirectory", () => {
    const { repo, env, write, commit, read } = fixture();
    write("src/a.txt", "a\n");
    commit("chore: add src");

    const result = devkit(join(repo, "src"), env, "release", "prepare");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(read("package.json")).version, "1.1.0");
  });

  it("uses --version instead of git-cliff's bump", () => {
    const { read, prepare, calls } = fixture();

    const result = prepare("--version", "2.0.0");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(read("package.json")).version, "2.0.0");
    assert.deepEqual(calls(), ["exec -- git-cliff v1.0.0..HEAD --tag v2.0.0 --strip all"]);
  });

  it("drafts every commit and creates CHANGELOG.md in a repository without tags or changelog", () => {
    const { read, write, commit, prepare, calls } = fixture({ tag: false });
    write("CHANGELOG.md", "");
    commit("chore: drop the changelog", null);

    const result = prepare("--version", "1.0.1");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("CHANGELOG.md"), `${DRAFT}\n\n`.replace(/\n*$/, "\n"));
    assert.deepEqual(calls(), ["exec -- git-cliff --unreleased --tag v1.0.1 --strip all"]);
    assert.match(result.stdout, /- Previous tag: none\n- Commits: all/);
  });

  it("sets the version of the public packages of release.packages and prints their drafts", () => {
    const { read, prepare, calls } = fixture({
      files: {
        "devkit.toml": '[release]\npackages = ["packages/*", "tools/cli"]\n',
        "packages/a/package.json": '{\n\t"name": "a",\n\t"version": "1.0.0"\n}\n',
        "packages/b/package.json": '{ "name": "b", "version": "0.0.0", "private": true }\n',
        "packages/docs/README.md": "no package\n",
        "tools/cli/package.json": '{ "name": "cli", "version": "1.0.0" }\n',
      },
    });

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("packages/a/package.json"), '{\n\t"name": "a",\n\t"version": "1.1.0"\n}\n');
    assert.equal(JSON.parse(read("tools/cli/package.json")).version, "1.1.0");
    assert.equal(JSON.parse(read("packages/b/package.json")).version, "0.0.0");
    assert.deepEqual(calls().slice(2), [
      "exec -- git-cliff v1.0.0..HEAD --tag v1.1.0 --strip all --include-path packages/a/**",
      "exec -- git-cliff v1.0.0..HEAD --tag v1.1.0 --strip all --include-path tools/cli/**",
    ]);
    assert.match(
      result.stdout,
      /## Package drafts[\s\S]*### packages\/a\n\n#### Features\n\n\* \*\*a:\*\* two\n/,
    );
  });

  it("previews the npm release without writing files or refreshing bun.lock", () => {
    const { prepare, calls, git } = fixture({
      files: {
        "bun.lock": "{}\n",
        "devkit.toml": '[release]\npackages = ["packages/*"]\n',
        "packages/a/package.json": '{ "name": "a", "version": "1.0.0" }\n',
        "packages/b/package.json": '{ "name": "b", "version": "1.1.0" }\n',
      },
    });
    const head = git("rev-parse", "HEAD");

    const result = prepare("--dry-run");

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /# Dry run: npm 1\.1\.0/);
    assert.match(
      result.stdout,
      /Would write: package\.json, packages\/a\/package\.json, CHANGELOG\.md\n/,
    );
    assert.match(result.stdout, /Would refresh: bun\.lock/);
    assert.match(result.stdout, /## Changes[\s\S]*\* two/);
    assert.doesNotMatch(result.stdout, /## Next steps/);
    assert.ok(calls().every((call) => call.startsWith("exec -- git-cliff ")));
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(git("tag", "--list"), "v1.0.0");
  });

  it("previews the first pkl release without creating its changelog", () => {
    const { prepare, git } = fixture({ files: PKL_UNIT_FILES });

    const result = prepare("--dry-run", "--unit", "pkl", "--version", "1.0.0");

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /# Dry run: pkl 1\.0\.0/);
    assert.match(result.stdout, /Would write: pkl\/CHANGELOG\.md\n/);
    assert.match(result.stdout, /\* \*\*pkl:\*\* baseline/);
    assert.equal(git("status", "--porcelain"), "");
  });

  it("refreshes bun.lock when a workspace package changed version", () => {
    const { prepare, calls } = fixture({
      files: {
        "bun.lock": "{}\n",
        "devkit.toml": '[release]\npackages = ["packages/a"]\n',
        "packages/a/package.json": '{ "name": "a", "version": "1.0.0" }\n',
      },
    });

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(calls().at(-1), "exec -- bun install --lockfile-only");
    assert.match(
      result.stdout,
      /Changed files: package\.json, packages\/a\/package\.json, CHANGELOG\.md, bun\.lock/,
    );
  });

  it("leaves bun.lock alone without workspace packages, because it records no root version", () => {
    const { prepare, calls } = fixture({ files: { "bun.lock": "{}\n" } });

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.ok(!calls().some((call) => call.includes("bun")));
  });

  it("names the changed files when the bun.lock refresh fails", () => {
    const { root, git, prepare } = fixture({
      files: {
        "bun.lock": "{}\n",
        "devkit.toml": '[release]\npackages = ["packages/a"]\n',
        "packages/a/package.json": '{ "name": "a", "version": "1.0.0" }\n',
      },
    });
    writeFileSync(join(root, "fail-bun"), "");

    const result = prepare();

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /bun install --lockfile-only failed\. Changed so far: package\.json, packages\/a\/package\.json, CHANGELOG\.md; update bun\.lock by hand, or undo with git restore \. and prepare again\.\n.*bun broke/,
    );
    assert.equal(
      git("status", "--porcelain"),
      "M CHANGELOG.md\n M package.json\n M packages/a/package.json",
    );
  });

  it("re-prepares an untagged version: keeps its notes and drafts only later commits", () => {
    const { root, read, write, commit, prepare, calls } = fixture();
    const curated =
      "# Changelog\n\n## [1.1.0](https://example.invalid) (2026-12-04)\n\nCurated.\n\n## [1.0.0](https://example.invalid) (2026-12-01)\n\n* one\n";
    write("package.json", '{\n  "name": "root",\n  "version": "1.1.0"\n}\n');
    write("CHANGELOG.md", curated);
    const release = commit("chore: release 1.1.0", null);
    commit("fix: three");
    writeFileSync(join(root, "draft"), "## [1.1.0]\n\n### Bug Fixes\n\n* three\n");

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("CHANGELOG.md"), curated);
    assert.deepEqual(calls(), [`exec -- git-cliff ${release}..HEAD --tag v1.1.0 --strip all`]);
    assert.match(result.stdout, /## Re-prepared 1\.1\.0[\s\S]*\* three/);
    assert.match(result.stdout, /Changed files: none/);
  });

  it("drafts from the latest tag when a Release Commit's section is gone", () => {
    const { write, commit, prepare, calls } = fixture();
    write("package.json", '{\n  "name": "root",\n  "version": "1.1.0"\n}\n');
    commit("chore: release 1.1.0", null);

    const result = prepare();

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls(), ["exec -- git-cliff v1.0.0..HEAD --tag v1.1.0 --strip all"]);
  });

  describe("refuses and changes nothing", () => {
    const refuses = (setup, message) => () => {
      const state = fixture();
      const args = setup(state) ?? [];
      const before = state.git("status", "--porcelain");
      const head = state.git("rev-parse", "HEAD");
      const tags = state.git("tag", "--list");

      const result = state.prepare(...args);

      assertStatus(result, 1);
      assert.match(result.stderr, message);
      assert.match(result.stderr, /Nothing changed\./);
      assert.equal(state.git("status", "--porcelain"), before);
      assert.equal(state.git("rev-parse", "HEAD"), head);
      assert.equal(state.git("tag", "--list"), tags);
    };

    it(
      "with uncommitted files",
      refuses(({ write }) => {
        write("scratch.txt", "x\n");
      }, /uncommitted or untracked files/),
    );

    it(
      "on a branch other than main",
      refuses(({ git }) => {
        git("switch", "-q", "-c", "topic");
      }, /Prepare a release on main, not topic/),
    );

    it(
      "on a detached HEAD",
      refuses(({ git }) => {
        git("switch", "-q", "--detach");
      }, /Prepare a release on main, not a detached HEAD/),
    );

    it(
      "without origin/main",
      refuses(({ git }) => {
        git("update-ref", "-d", "refs/remotes/origin/main");
      }, /origin\/main is missing; run git fetch origin/),
    );

    it(
      "when main differs from origin/main",
      refuses(({ git }) => {
        git("commit", "-q", "--allow-empty", "-m", "feat: local");
      }, /main differs from origin\/main/),
    );

    it(
      "with a tagged --version",
      refuses(() => ["--version", "1.0.0"], /v1\.0\.0 exists; a tagged version is consumed/),
    );

    it(
      "with a --version older than the latest tag",
      refuses(({ git }) => {
        git("tag", "v1.5.0");
        return ["--version", "1.2.0"];
      }, /1\.2\.0 must be newer than the latest tag v1\.5\.0/),
    );

    it(
      "with a prerelease --version",
      refuses(() => ["--version", "1.1.0-rc.1"], /not a stable version/),
    );

    it(
      "without release-relevant commits since the latest tag",
      refuses(({ root }) => {
        writeFileSync(join(root, "draft"), "## [1.1.0]\n");
      }, /No release-relevant commits since v1\.0\.0/),
    );

    it(
      "when git-cliff finds nothing to bump",
      refuses(({ root }) => {
        writeFileSync(join(root, "bumped"), "v1.0.0\n");
      }, /No release-relevant commits since v1\.0\.0/),
    );

    it(
      "when git-cliff fails",
      refuses(({ root }) => {
        writeFileSync(join(root, "fail-git-cliff"), "");
      }, /git-cliff --bumped-version --use-branch-tags v1\.0\.0\.\.HEAD failed\. Nothing changed\.\n.*git-cliff broke/),
    );

    it(
      "when the changelog starts with another untagged version",
      refuses(({ write, commit }) => {
        write("CHANGELOG.md", "# Changelog\n\n## [1.2.0]\n\n* planned\n");
        commit("docs: plan 1.2.0", null);
        return ["--version", "1.3.0"];
      }, /CHANGELOG\.md starts with untagged 1\.2\.0; rename that heading to 1\.3\.0/),
    );

    it(
      "when release.packages names a directory without package.json",
      refuses(({ write, commit }) => {
        write("devkit.toml", '[release]\npackages = ["tools/missing"]\n');
        commit("chore: configure releases", null);
      }, /release\.packages names tools\/missing, which has no package\.json/),
    );

    it(
      "when release.packages names a missing parent directory",
      refuses(({ write, commit }) => {
        write("devkit.toml", '[release]\npackages = ["packages/*"]\n');
        commit("chore: configure releases", null);
      }, /release\.packages names packages\/\*, but packages is missing/),
    );

    it(
      "when package.json is not JSON",
      refuses(({ write, commit }) => {
        write("package.json", "{ broken\n");
        commit("chore: break the manifest", null);
      }, /package\.json is not readable JSON/),
    );
  });

  describe("with the pkl unit of release.pkl", () => {
    it("prepares the first pkl release from the commits of its directory only", () => {
      const { read, git, prepare, calls } = fixture({ files: PKL_UNIT_FILES });

      const result = prepare("--unit", "pkl");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(read("pkl/CHANGELOG.md"), `# Changelog\n\n${PKL_DRAFT}\n`);
      assert.equal(JSON.parse(read("package.json")).version, "1.0.0");
      assert.deepEqual(calls(), [
        `exec -- git-cliff --bumped-version --include-path pkl/** --tag-pattern ${PKL_PATTERN}`,
        `exec -- git-cliff --unreleased --tag pkl-v0.1.0 --strip all --include-path pkl/** --tag-pattern ${PKL_PATTERN}`,
      ]);
      assert.match(
        result.stdout,
        /# Prepared pkl 0\.1\.0\n\n- Previous tag: none\n- Commits: all\n- Changed files: pkl\/CHANGELOG\.md\n/,
      );
      assert.match(result.stdout, /commit "chore\(pkl\): release 0\.1\.0"/);
      assert.equal(git("status", "--porcelain"), "?? pkl/CHANGELOG.md");
    });

    it("drafts since the latest pkl-v tag and ignores the npm tags", () => {
      const { root, git, write, commit, read, prepare, calls } = fixture({ files: PKL_UNIT_FILES });
      write("pkl/CHANGELOG.md", "# Changelog\n\n## 0.1.0\n\n* baseline\n");
      commit("chore(pkl): release 0.1.0", null);
      git("tag", "pkl-v0.1.0");
      commit("fix(pkl): later", "pkl/hk.pkl");
      writeFileSync(join(root, "pkl-bumped"), "pkl-v0.1.1\n");

      const result = prepare("--unit", "pkl");

      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(calls(), [
        `exec -- git-cliff --bumped-version --use-branch-tags pkl-v0.1.0..HEAD --include-path pkl/** --tag-pattern ${PKL_PATTERN}`,
        `exec -- git-cliff pkl-v0.1.0..HEAD --tag pkl-v0.1.1 --strip all --include-path pkl/** --tag-pattern ${PKL_PATTERN}`,
      ]);
      assert.match(
        read("pkl/CHANGELOG.md"),
        /^# Changelog\n\n## \[0\.1\.0\][\s\S]*## 0\.1\.0\n\n\* baseline\n$/,
      );
      assert.match(result.stdout, /- Previous tag: pkl-v0\.1\.0\n- Commits: pkl-v0\.1\.0\.\.HEAD/);
    });

    it("passes the empty npm Release Commit's tag as the bump range with pkl excluded", () => {
      const { read, git, commit, prepare, calls } = fixture({ files: PKL_UNIT_FILES, tag: false });
      commit("chore: release 1.0.0", null);
      git("tag", "v1.0.0");
      commit("feat: three");

      const result = prepare();

      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(read("package.json")).version, "1.1.0");
      assert.deepEqual(calls(), [
        `exec -- git-cliff --bumped-version --use-branch-tags v1.0.0..HEAD --exclude-path pkl/** --tag-pattern ${NPM_PATTERN}`,
        `exec -- git-cliff v1.0.0..HEAD --tag v1.1.0 --strip all --exclude-path pkl/** --tag-pattern ${NPM_PATTERN}`,
      ]);
    });

    it("re-prepares an untagged pkl version: keeps its notes and drafts only later commits", () => {
      const { root, read, write, commit, prepare, calls } = fixture({ files: PKL_UNIT_FILES });
      const curated = "# Changelog\n\n## [0.1.0](https://example.invalid)\n\nCurated.\n";
      write("pkl/CHANGELOG.md", curated);
      const release = commit("chore(pkl): release 0.1.0", null);
      commit("fix(pkl): three", "pkl/hk.pkl");
      writeFileSync(join(root, "pkl-draft"), "## [0.1.0]\n\n### Bug Fixes\n\n* three\n");

      const result = prepare("--unit", "pkl");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(read("pkl/CHANGELOG.md"), curated);
      assert.deepEqual(calls(), [
        `exec -- git-cliff ${release}..HEAD --tag pkl-v0.1.0 --strip all --include-path pkl/** --tag-pattern ${PKL_PATTERN}`,
      ]);
      assert.match(result.stdout, /## Re-prepared 0\.1\.0[\s\S]*\* three/);
    });

    describe("refuses and changes nothing", () => {
      const refuses = (files, setup, message) => () => {
        const state = fixture({ files });
        const args = setup(state);
        const head = state.git("rev-parse", "HEAD");
        const tags = state.git("tag", "--list");

        const result = state.prepare(...args);

        assertStatus(result, 1);
        assert.match(result.stderr, message);
        assert.match(result.stderr, /Nothing changed\./);
        assert.equal(state.git("status", "--porcelain"), "");
        assert.equal(state.git("rev-parse", "HEAD"), head);
        assert.equal(state.git("tag", "--list"), tags);
      };

      it(
        "when devkit.toml has no release.pkl",
        refuses({}, () => ["--unit", "pkl"], /release\.pkl in devkit\.toml names no directory/),
      );

      it(
        "for an unknown unit",
        refuses(PKL_UNIT_FILES, () => ["--unit", "docs"], /Unknown unit docs; give npm or pkl\./),
      );

      it(
        "without a PklProject in the directory",
        refuses(
          { "devkit.toml": '[release]\npkl = "pkl"\n' },
          () => ["--unit", "pkl"],
          /pkl\/PklProject is missing; add it, or set release\.pkl in devkit\.toml to the directory of the PklProject/,
        ),
      );

      it(
        "with a tagged pkl --version",
        refuses(
          PKL_UNIT_FILES,
          ({ git }) => {
            git("tag", "pkl-v0.1.0");
            return ["--unit", "pkl", "--version", "0.1.0"];
          },
          /pkl-v0\.1\.0 exists; a tagged version is consumed/,
        ),
      );

      it(
        "without release-relevant commits in the directory since the latest pkl tag",
        refuses(
          PKL_UNIT_FILES,
          ({ root, git }) => {
            git("tag", "pkl-v0.1.0");
            writeFileSync(join(root, "pkl-bumped"), "pkl-v0.1.0\n");
            return ["--unit", "pkl"];
          },
          /No release-relevant commits since pkl-v0\.1\.0/,
        ),
      );
    });
  });

  it("refuses an unknown option with the usage", () => {
    const { prepare, git } = fixture();

    const result = prepare("--bump", "major");

    assertStatus(result, 1);
    assert.match(result.stderr, /Usage: devkit release prepare \[--version <X\.Y\.Z>\]/);
    assert.equal(git("status", "--porcelain"), "");
  });
});
