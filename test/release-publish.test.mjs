import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertStatus,
  devkit,
  isolatedEnv,
  PKL_UNIT_FILES,
  pklCalls,
  pklStandIn,
  pushedHistory,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const NOTES = "Notes.\n\n* two";
const repository = pushedHistory();

/**
 * A repository with bun.lock whose HEAD is the Release Commit `chore: release
 * 1.1.0` of `files`. A stand-in for mise packs `bun pm pack` and `npm pack` by
 * copying the working directory into a tarball with the workspace: ranges
 * replaced, as bun and pnpm do, keeps npm's versions in
 * `registry` (lines `name@version`), answers `npm view <name>@><version>` with
 * the file `newer`, logs every `npm publish` to `publish.log`, and fails the
 * publish of a package whose name has a `fail-<name>` file; with `fail-view`
 * every `npm view` fails without JSON, and with `reached-<name>` a failed
 * publish still reaches the registry. A stand-in for gh answers the tag
 * v1.1.0 with the file `tagged`, which holds the Release Commit by default.
 */
function fixture(files = {}) {
  const root = temporaryDirectory("devkit-release-publish-test-");
  const tools = join(root, "bin");
  standIn(tools, "mise", [
    '[ "$1 $2" = "exec --" ] || exit 2',
    "shift 2",
    "packto() {",
    '  stage=$(mktemp -d); mkdir "$stage/package"',
    '  cp -R . "$stage/package"; rm -rf "$stage/package/.git"',
    // Like bun and pnpm, replace workspace: ranges with the version.
    '  sed -i.bak \'s/"workspace:[^"]*"/"1.1.0"/g\' "$stage/package/package.json"; rm "$stage/package/package.json.bak"',
    '  name=$(sed -n \'s/.*"name": *"\\([^"]*\\)".*/\\1/p\' package.json | tr / -)',
    '  tar -czf "$1/$name.tgz" -C "$stage" package; rm -rf "$stage"',
    "}",
    'case "$1 $2" in',
    '  "bun pm") packto "$5" ;;',
    '  "npm pack") packto "$4" ;;',
    '  "npm view")',
    `    [ -f "${root}/fail-view" ] && { echo "npm error ETIMEDOUT" >&2; exit 1; }`,
    '    case "$3" in',
    `      *@\\>*) if [ -f "${root}/newer" ]; then cat "${root}/newer"; exit 0; fi ;;`,
    `      *) grep -qx "$3" "${root}/registry" 2>/dev/null && { echo "\\"\${3##*@}\\""; exit 0; } ;;`,
    "    esac",
    '    echo \'{"error":{"code":"E404"}}\'; exit 1 ;;',
    '  "npm publish")',
    '    manifest=$(tar -xOzf "$3" package/package.json)',
    '    name=$(printf "%s" "$manifest" | sed -n \'s/.*"name": *"\\([^"]*\\)".*/\\1/p\')',
    '    version=$(printf "%s" "$manifest" | sed -n \'s/.*"version": *"\\([^"]*\\)".*/\\1/p\')',
    `    if [ -f "${root}/fail-$(echo "$name" | tr / -)" ]; then`,
    `      [ -f "${root}/reached-$(echo "$name" | tr / -)" ] && echo "$name@$version" >> "${root}/registry"`,
    '      echo "npm error E403"; exit 1',
    "    fi",
    `    echo "$name@$version $*" >> "${root}/publish.log"`,
    `    echo "$name@$version" >> "${root}/registry" ;;`,
    '  "sh -c") sh -c "$3" ;;',
    "  *) exit 3 ;;",
    "esac",
  ]);
  standIn(tools, "gh", [
    `case "$2" in */git/ref/tags/v1.1.0) [ -s "${root}/tagged" ] && { echo '{}'; exit 0; } ;;`,
    `  */commits/tags/v1.1.0) printf '{"sha":"%s"}\\n' "$(cat "${root}/tagged")"; exit 0 ;; esac`,
    'echo "gh: Not Found (HTTP 404)" >&2; exit 1',
  ]);
  const env = { ...isolatedEnv(tools), GITHUB_REPOSITORY: "owner/repo" };
  const {
    repo,
    git,
    commit,
    shas: [sha],
  } = repository(root, env, [
    {
      message: "chore: release 1.1.0",
      files: {
        "bun.lock": "{}\n",
        "package.json": '{ "name": "@scope/root", "version": "1.1.0" }\n',
        "CHANGELOG.md": `# Changelog\n\n## [1.1.0](https://example.invalid)\n\n${NOTES}\n`,
        ...files,
      },
    },
  ]);
  writeFileSync(join(root, "tagged"), sha);
  const publish = (...args) => devkit(repo, env, "release", "publish", ...args);
  const published = () =>
    existsSync(join(root, "publish.log"))
      ? readFileSync(join(root, "publish.log"), "utf8").trim().split("\n")
      : [];
  return { root, repo, git, commit, sha, publish, published };
}

const MONOREPO = {
  "package.json": '{ "name": "root", "version": "1.1.0", "private": true }\n',
  "devkit.toml": '[release]\npackages = ["packages/*"]\npackage-changelogs = true\n',
  "packages/a/package.json":
    '{ "name": "a", "version": "1.1.0", "dependencies": { "b": "workspace:*" } }\n',
  "packages/a/CHANGELOG.md": "## 1.1.0\n\n* a\n\n## 1.0.0\n\n* first\n",
  "packages/b/package.json": '{ "name": "b", "version": "1.1.0" }\n',
  "packages/b/CHANGELOG.md": "## 1.1.0\n\n* b\n",
};

describe("devkit release publish", () => {
  it("publishes the root package's tarball with the latest tag", () => {
    const { sha, publish, published } = fixture();

    const result = publish("--sha", sha);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /✓ @scope\/root@1\.1\.0 published with tag latest/);
    assert.match(
      published()[0],
      /^@scope\/root@1\.1\.0 npm publish \S+\.tgz --access public --tag latest$/,
    );
  });

  it("publishes the public packages of release.packages, dependencies first", () => {
    const { sha, publish, published } = fixture(MONOREPO);

    const result = publish("--sha", sha);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      published().map((line) => line.split(" ")[0]),
      ["b@1.1.0", "a@1.1.0"],
    );
  });

  it("skips versions on npm, so a rerun finishes a partial publish", () => {
    const { root, sha, publish, published } = fixture(MONOREPO);
    writeFileSync(join(root, "fail-a"), "");

    const failed = publish("--sha", sha);
    rmSync(join(root, "fail-a"));
    const second = publish("--sha", sha);

    assertStatus(failed, 1);
    assert.match(
      failed.stderr,
      /npm publish of a@1\.1\.0 failed:\n.*E403\nAlready done: b@1\.1\.0 published with tag latest\.\nFix the cause and publish again; versions on npm are skipped/,
    );
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /✓ b@1\.1\.0 is on npm; skipped\n✓ a@1\.1\.0 published/);
    assert.deepEqual(
      published().map((line) => line.split(" ")[0]),
      ["b@1.1.0", "a@1.1.0"],
    );
  });

  it("counts a version that reached npm despite a publish error as published", () => {
    const { root, sha, publish } = fixture();
    writeFileSync(join(root, "fail-@scope-root"), "");
    writeFileSync(join(root, "reached-@scope-root"), "");

    const result = publish("--sha", sha);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /✓ @scope\/root@1\.1\.0 published with tag latest/);
  });

  it("with --check packs and checks everything before the tag, and publishes nothing", () => {
    const { root, sha, publish, published } = fixture(MONOREPO);
    writeFileSync(join(root, "tagged"), "");

    const result = publish("--sha", sha, "--check");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "✓ b@1.1.0 is ready to publish\n✓ a@1.1.0 is ready to publish\n");
    assert.deepEqual(published(), []);
  });

  it("publishes an older version under its own tag, so latest stays", () => {
    const { root, sha, publish, published } = fixture();
    writeFileSync(join(root, "newer"), '["2.0.0"]\n');

    const result = publish("--sha", sha);

    assert.equal(result.status, 0, result.stderr);
    assert.match(published()[0], /--tag release-1\.1\.0$/);
  });

  it("packs with release.pack and verifies with release.verify", () => {
    // The hooks run in the repository root; ../hooks.log is in the fixture's directory.
    const { root, sha, publish, published } = fixture({
      "devkit.toml": [
        "[release]",
        `pack = 'cd "$DEVKIT_PACKAGE_DIR" && mise exec -- npm pack --pack-destination "$DEVKIT_PACK_DESTINATION" && echo packed >> ../hooks.log'`,
        `verify = 'test -f "$DEVKIT_TARBALL" && echo verified >> ../hooks.log'`,
        "",
      ].join("\n"),
    });

    const result = publish("--sha", sha);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(root, "hooks.log"), "utf8"), "packed\nverified\n");
    assert.equal(published().length, 1);
  });

  describe("refuses and publishes nothing", () => {
    const refuses = (files, setup, message) => () => {
      const state = fixture(files);
      const args = setup?.(state) ?? ["--sha", state.sha];

      const result = state.publish(...args);

      assertStatus(result, 1);
      assert.match(result.stderr, message);
      assert.match(result.stderr, /Nothing was published\./);
      assert.deepEqual(state.published(), []);
    };

    it(
      "when a later package's tarball is broken, before the first publish",
      refuses(
        {
          ...MONOREPO,
          "packages/a/CHANGELOG.md": "## 1.2.0\n\n* future\n",
        },
        null,
        /The tarball of a is broken:\n {2}CHANGELOG\.md: 1\.2\.0 is newer than the release 1\.1\.0/,
      ),
    );

    it(
      "when a packed Markdown file links a repository file the package does not ship",
      refuses(
        {
          ...MONOREPO,
          "CONTRIBUTING.md": "# Contributing\n",
          "packages/b/README.md": "# b\n\n[Contributing](../../CONTRIBUTING.md)\n",
        },
        null,
        /The tarball of b is broken:\n {2}README\.md:3: \.\.\/\.\.\/CONTRIBUTING\.md is not in the tarball\. Check whether/,
      ),
    );

    it(
      "when a package changelog is missing",
      refuses(
        Object.fromEntries(
          Object.entries(MONOREPO).filter(([file]) => file !== "packages/b/CHANGELOG.md"),
        ),
        null,
        /The tarball of b is broken:\n {2}CHANGELOG\.md is missing/,
      ),
    );

    it(
      "when a packed package.json keeps a workspace: range",
      refuses(
        {
          ...MONOREPO,
          "devkit.toml":
            '[release]\npackages = ["packages/*"]\npack = \'d="$DEVKIT_PACK_DESTINATION/../stage" && mkdir -p "$d/package" && cp "$DEVKIT_PACKAGE_DIR/package.json" "$d/package" && tar -czf "$DEVKIT_PACK_DESTINATION/p.tgz" -C "$d" package\'\n',
        },
        null,
        /The tarball of a is broken:\n {2}package\.json keeps a workspace: range/,
      ),
    );

    it(
      "when the version is not tagged",
      refuses(
        {},
        ({ root, sha }) => {
          writeFileSync(join(root, "tagged"), "");
          return ["--sha", sha];
        },
        /v1\.1\.0 does not exist; create the release first/,
      ),
    );

    it(
      "when the tag points at another commit",
      refuses(
        {},
        ({ root, sha }) => {
          writeFileSync(join(root, "tagged"), "a".repeat(40));
          return ["--sha", sha];
        },
        /v1\.1\.0 points at \w+, not \w+; publish the tagged commit/,
      ),
    );

    it(
      "when npm view fails for another reason than a missing version",
      refuses(
        {},
        ({ root }) => {
          writeFileSync(join(root, "fail-view"), "");
        },
        /npm view @scope\/root@1\.1\.0 failed; check the registry and run again:\nnpm error ETIMEDOUT/,
      ),
    );

    it(
      "with an untracked file in the checkout",
      refuses(
        {},
        ({ repo }) => {
          writeFileSync(join(repo, "scratch.txt"), "x\n");
        },
        /uncommitted or untracked files; publish from a clean checkout/,
      ),
    );

    it(
      "without a public package",
      refuses(
        { "package.json": '{ "name": "root", "version": "1.1.0", "private": true }\n' },
        null,
        /No public package: the root package\.json is private/,
      ),
    );

    it(
      "when the packages depend on each other in a cycle",
      refuses(
        {
          ...MONOREPO,
          "packages/b/package.json":
            '{ "name": "b", "version": "1.1.0", "dependencies": { "a": "workspace:*" } }\n',
        },
        null,
        /cycle through [ab]; break the cycle/,
      ),
    );

    it(
      "when release.pack fails",
      refuses(
        { "devkit.toml": "[release]\npack = 'echo no pack; exit 1'\n" },
        null,
        /release\.pack for \. failed:\nno pack/,
      ),
    );

    it(
      "when release.pack leaves no tarball",
      refuses(
        { "devkit.toml": "[release]\npack = 'true'\n" },
        null,
        /Packing \. left 0 tarballs; release\.pack must write exactly one \.tgz/,
      ),
    );

    it(
      "when a bin target is missing from the tarball",
      refuses(
        { "package.json": '{ "name": "@scope/root", "version": "1.1.0", "bin": "bin/cli.mjs" }\n' },
        null,
        /The tarball of @scope\/root is broken:\n {2}bin\/cli\.mjs is missing\nFix it, prepare 1\.1\.0 again/,
      ),
    );

    it(
      "when release.verify fails",
      refuses(
        { "devkit.toml": "[release]\nverify = 'echo bad tarball; exit 1'\n" },
        null,
        /release\.verify for @scope\/root failed:\nbad tarball/,
      ),
    );

    it(
      "when the checkout is not the Release Commit",
      refuses(
        {},
        (state) => {
          state.commit("fix: later");
          return ["--sha", state.sha];
        },
        /The checkout is not \w+; check out the Release Commit/,
      ),
    );

    it(
      "for a commit that is not a Release Commit",
      refuses({}, (state) => ["--sha", state.commit("fix: later")], /is not a Release Commit/),
    );

    it(
      "for an unknown commit",
      refuses({}, () => ["--sha", "nope"], /Unknown commit: nope/),
    );

    it(
      "for an unknown option",
      refuses(
        {},
        ({ sha }) => ["--sha", sha, "--dry-run"],
        /Unknown option '--dry-run'[\s\S]*Usage: devkit release publish/,
      ),
    );
  });

  describe("for a Release Commit of the pkl unit", () => {
    /** A repository whose HEAD is `chore(pkl): release 0.1.0`, with pkl stand-in for mise. */
    const pklFixture = (files = {}) => {
      const root = temporaryDirectory("devkit-release-publish-pkl-test-");
      pklStandIn(join(root, "bin"), root);
      const env = { ...isolatedEnv(join(root, "bin")), GITHUB_REPOSITORY: "owner/repo" };
      const {
        repo,
        git,
        shas: [sha],
      } = repository(root, env, [
        {
          message: "chore(pkl): release 0.1.0",
          files: {
            "package.json": '{ "name": "root", "version": "1.0.0" }\n',
            "pkl/CHANGELOG.md": "# Changelog\n\n## 0.1.0\n\n* baseline\n",
            ...PKL_UNIT_FILES,
            ...files,
          },
        },
      ]);
      const publish = (...args) => devkit(repo, env, "release", "publish", ...args);
      return { root, git, sha, publish };
    };

    it("with --check builds the Pkl package of the commit and checks it", () => {
      const { root, sha, publish } = pklFixture();

      const result = publish("--sha", sha, "--check");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.stdout,
        "✓ pkl-v0.1.0 Pkl package devkit@0.1.0, devkit@0.1.0.sha256, devkit@0.1.0.zip, devkit@0.1.0.zip.sha256 is ready to release\n",
      );
      assert.deepEqual(pklCalls(root), ["pkl project package pkl -e VERSION=0.1.0 --output-path"]);
    });

    it("without --check publishes nothing and says so", () => {
      const { root, sha, publish } = pklFixture();

      const result = publish("--sha", sha);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.stdout,
        "✓ pkl-v0.1.0 has no npm package; release create attaches its Pkl package\n",
      );
      assert.deepEqual(pklCalls(root), []);
    });

    it("refuses with --check when pkl's publish check fails", () => {
      const { root, sha, publish } = pklFixture();
      writeFileSync(join(root, "fail-pkl"), "");

      const result = publish("--sha", sha, "--check");

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /pkl project package of pkl as 0\.1\.0 failed:\n.*already published with different contents\.\nNothing was published\./,
      );
    });

    it("refuses with --check when the package does not resolve through its release", () => {
      const { root, sha, publish } = pklFixture();
      writeFileSync(join(root, "wrong-url"), "");

      const result = publish("--sha", sha, "--check");

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /The Pkl package of pkl is broken:\n {2}packageZipUrl \S+\/v0\.1\.0\/devkit@0\.1\.0\.zip does not end with \/pkl-v0\.1\.0\/devkit@0\.1\.0\.zip\n[\s\S]*\nNothing was published\.\n$/,
      );
    });

    it("refuses with --check when the commit lacks its PklProject", () => {
      const { root, git, publish } = pklFixture();
      git("rm", "-q", "pkl/PklProject");
      git("commit", "-q", "--no-verify", "-m", "chore(pkl): release 0.1.0");

      const result = publish("--sha", "HEAD", "--check");

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /Release Commit \w+ for pkl 0\.1\.0: pkl\/PklProject is missing; add it, or set release\.pkl in devkit\.toml to the directory of the PklProject\. Prepare pkl 0\.1\.0 again[^\n]*\nNothing was published\.\n$/,
      );
      assert.deepEqual(pklCalls(root), []);
    });
  });

  it("refuses without --sha", () => {
    const { publish, published } = fixture();

    const result = publish();

    assertStatus(result, 1);
    assert.match(result.stderr, /Usage: devkit release publish --sha <commit>/);
    assert.deepEqual(published(), []);
  });
});
