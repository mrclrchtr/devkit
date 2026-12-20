import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const REPO = "owner/repo";
const NOTES = "Curated notes.\n\n### Features\n\n* two";
const repository = pushedHistory();

/**
 * A repository whose `main` (pushed to `origin`) has `feat: one` with
 * package.json 1.0.0 and the Release Commit `chore: release 1.1.0`. A stand-in
 * for gh keeps GitHub's tags in `github/tags/<tag>` (the commit) and releases
 * in `github/releases/<tag>` (the JSON), lists the releases for
 * `api --paginate --slurp` with the assets in `github/assets/<tag>/`, answers
 * 404 for anything missing, logs every POST and PATCH to `posts.log`, and fails
 * a POST of a release while `fail-release` exists. A created release has its
 * tag as id; a PATCH of it publishes it. `release upload` copies the files to
 * the assets, logs `upload <tag> <names>`, and fails while `fail-upload`
 * exists. A stand-in for mise packages pkl (`pklStandIn`).
 */
function fixture() {
  const root = temporaryDirectory("devkit-release-ci-test-");
  const tools = join(root, "bin");
  const github = join(root, "github");
  mkdirSync(join(github, "tags"), { recursive: true });
  mkdirSync(join(github, "releases"), { recursive: true });
  pklStandIn(tools, root);
  standIn(tools, "gh", [
    `state="${github}"`,
    'if [ "$1 $2" = "api --method" ]; then',
    "  body=$(cat)",
    `  case "$4" in */releases) [ -f "${root}/fail-release" ] && { echo "gh: Server Error (HTTP 422)" >&2; exit 1; } ;; esac`,
    // printf, because sh's echo expands the \n escapes in JSON strings.
    `  printf '%s %s\\n' "$4" "$body" >> "${root}/posts.log"`,
    '  case "$4" in',
    `    */git/refs) tag=$(printf '%s' "$body" | sed -n 's|.*"refs/tags/\\([^"]*\\)".*|\\1|p')`,
    `      printf '%s' "$body" | sed -n 's|.*"sha":"\\([0-9a-f]*\\)".*|\\1|p' > "$state/tags/$tag" ;;`,
    `    */releases) tag=$(printf '%s' "$body" | sed -n 's|.*"tag_name":"\\([^"]*\\)".*|\\1|p')`,
    `      printf '{"id":"%s",%s' "$tag" "\${body#\\{}" > "$state/releases/$tag"`,
    '      cat "$state/releases/$tag"; exit 0 ;;',
    '    */releases/*) file="$state/releases/${4##*/}"',
    `      published=$(sed 's/"draft":true/"draft":false/' "$file"); printf '%s' "$published" > "$file" ;;`,
    "  esac",
    "  echo '{}'; exit 0",
    "fi",
    'if [ "$1 $2" = "release upload" ]; then',
    `  [ -f "${root}/fail-upload" ] && { echo "gh: upload failed (HTTP 422)" >&2; exit 1; }`,
    '  tag=$3; shift 5; mkdir -p "$state/assets/$tag"; names=""',
    '  for file in "$@"; do cp "$file" "$state/assets/$tag/"; names="$names ${file##*/}"; done',
    `  echo "upload $tag$names" >> "${root}/posts.log"; exit 0`,
    "fi",
    'if [ "$1 $2 $3" = "api --paginate --slurp" ]; then',
    '  printf "[["; first=1',
    '  for file in "$state"/releases/*; do',
    '    [ -f "$file" ] || continue',
    '    assets=""',
    '    for asset in "$state/assets/${file##*/}"/*; do',
    '      [ -f "$asset" ] && assets="$assets${assets:+,}{\\"name\\":\\"${asset##*/}\\"}"',
    "    done",
    '    [ "$first" = 1 ] || printf ","; first=0',
    `    sed "s/}\\$/,\\"assets\\":[$assets]}/" "$file"`,
    "  done",
    '  printf "]]\\n"; exit 0',
    "fi",
    "name=${2##*/}",
    'case "$2" in',
    '  */git/ref/tags/*) [ -f "$state/tags/$name" ] && { echo "{\\"ref\\":\\"refs/tags/$name\\"}"; exit 0; } ;;',
    '  */commits/tags/*) [ -f "$state/tags/$name" ] && { echo "{\\"sha\\":\\"$(cat "$state/tags/$name")\\"}"; exit 0; } ;;',
    "esac",
    'echo "gh: Not Found (HTTP 404)" >&2',
    "exit 1",
  ]);
  const env = { ...isolatedEnv(tools), GITHUB_REPOSITORY: REPO };
  const releaseFiles = (version) => ({
    "package.json": `{ "name": "root", "version": "${version}" }\n`,
    "CHANGELOG.md": `# Changelog\n\n## [${version}](https://example.invalid) (2026-12-04)\n\n${NOTES}\n`,
  });
  const {
    repo,
    git,
    commit,
    shas: [base, candidate],
  } = repository(root, env, [
    { message: "feat: one", files: { "package.json": '{ "name": "root", "version": "1.0.0" }\n' } },
    { message: "chore: release 1.1.0", files: releaseFiles("1.1.0") },
  ]);
  const release = (version, files = {}, message = `chore: release ${version}`) =>
    commit(message, { ...releaseFiles(version), ...files });
  /** Commit the pkl Release Commit of `version` in a repository with the pkl unit. */
  const pklRelease = (version, files = {}, message = `chore(pkl): release ${version}`) =>
    commit(message, {
      ...PKL_UNIT_FILES,
      "pkl/CHANGELOG.md": `# Changelog\n\n## [${version}](https://example.invalid)\n\n${NOTES}\n`,
      ...files,
    });

  const tagAt = (tag, sha) => writeFileSync(join(github, "tags", tag), `${sha}\n`);
  const releaseAt = (tag, fields = {}) =>
    writeFileSync(
      join(github, "releases", tag),
      JSON.stringify({ id: tag, tag_name: tag, draft: false, ...fields }),
    );
  const posts = () =>
    existsSync(join(root, "posts.log"))
      ? readFileSync(join(root, "posts.log"), "utf8").trim().split("\n")
      : [];
  const outputFile = join(root, "github-output");
  const output = () => (existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "");

  /** Run `release plan` for an event; GITHUB_SHA defaults to the checked-out HEAD. */
  const plan = (event, { ref = "refs/heads/main", inputs, sha, args = [] } = {}) => {
    const eventPath = join(root, "event.json");
    writeFileSync(eventPath, JSON.stringify({ inputs }));
    return devkit(
      repo,
      {
        ...env,
        GITHUB_EVENT_NAME: event,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REF: ref,
        GITHUB_SHA: sha ?? git("rev-parse", "HEAD"),
        GITHUB_OUTPUT: outputFile,
      },
      "release",
      "plan",
      ...args,
    );
  };
  const create = (...args) => devkit(repo, env, "release", "create", ...args);
  return {
    root,
    repo,
    env,
    git,
    commit,
    release,
    pklRelease,
    base,
    candidate,
    tagAt,
    releaseAt,
    posts,
    output,
    plan,
    create,
  };
}

describe("devkit release plan", () => {
  it("plans checks for pull requests, ordinary pushes, and a manual run without inputs", () => {
    const state = fixture();
    state.commit("fix: later");

    const pull = state.plan("pull_request", { ref: "refs/pull/1/merge" });
    const push = state.plan("push");
    const manual = state.plan("workflow_dispatch", { inputs: {} });

    for (const result of [pull, push, manual]) assert.equal(result.status, 0, result.stderr);
    const sha = state.git("rev-parse", "HEAD");
    assert.equal(state.output(), `mode=checks\nsha=${sha}\nversion=\nunit=\n`.repeat(3));
  });

  it("plans a release for a valid Release Commit pushed to main", () => {
    const { candidate, plan, output } = fixture();

    const result = plan("push");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(output(), `mode=release\nsha=${candidate}\nversion=1.1.0\nunit=npm\n`);
    assert.match(result.stdout, /✓ release v1\.1\.0/);
  });

  it("plans a release again when the tag already points at the Release Commit", () => {
    const { candidate, tagAt, plan, output } = fixture();
    tagAt("v1.1.0", candidate);

    const result = plan("push");

    assert.equal(result.status, 0, result.stderr);
    assert.match(output(), /^mode=release\n/);
  });

  it("checks the version of every public package of release.packages", () => {
    const { release, plan, output } = fixture();
    release("1.2.0", {
      "devkit.toml": '[release]\npackages = ["packages/*"]\n',
      "packages/a/package.json": '{ "name": "a", "version": "1.2.0" }\n',
      "packages/b/package.json": '{ "name": "b", "version": "0.0.0", "private": true }\n',
    });

    const result = plan("push");

    assert.equal(result.status, 0, result.stderr);
    assert.match(output(), /version=1\.2\.0/);
  });

  it("plans the retries of a manual run", () => {
    const { candidate, commit, tagAt, releaseAt, plan, output } = fixture();
    commit("fix: later");

    const retry = plan("workflow_dispatch", { inputs: { release_sha: candidate } });
    tagAt("v1.1.0", candidate);
    releaseAt("v1.1.0");
    const publish = plan("workflow_dispatch", { inputs: { publish_tag: "v1.1.0" } });

    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(publish.status, 0, publish.stderr);
    assert.equal(
      output(),
      `mode=release\nsha=${candidate}\nversion=1.1.0\nunit=npm\nmode=publish\nsha=${candidate}\nversion=1.1.0\nunit=npm\n`,
    );
  });

  it("keeps a tagged Release Commit releasable after a later one for the same version", () => {
    const { candidate, release, tagAt, plan, output } = fixture();
    tagAt("v1.1.0", candidate);
    release("1.1.0", { "later.txt": "x\n" });

    const result = plan("workflow_dispatch", { inputs: { release_sha: candidate } });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(output(), `mode=release\nsha=${candidate}\nversion=1.1.0\nunit=npm\n`);
  });

  describe("fails, writes no plan, and names the cause", () => {
    const fails =
      (setup, message, event = "push") =>
      () => {
        const state = fixture();
        const options = setup(state) ?? {};

        const result = state.plan(event, options);

        assertStatus(result, 1);
        assert.match(result.stderr, message);
        assert.match(result.stderr, /Nothing was tagged or published\./);
        assert.equal(state.output(), "");
        assert.deepEqual(state.posts(), []);
      };
    const dispatch = (setup, message) => fails(setup, message, "workflow_dispatch");

    it(
      "for a release-shaped subject that is not exactly chore: release X.Y.Z",
      fails(({ release }) => {
        release("1.2.0", {}, "chore: release 1.2.0 (#7)");
      }, /"chore: release 1\.2\.0 \(#7\)" is not a Release Commit/),
    );

    it(
      "when package.json carries another version",
      fails(({ commit }) => {
        commit("chore: release 1.2.0");
      }, /package\.json has version 1\.1\.0, not 1\.2\.0\. Prepare 1\.2\.0 again/),
    );

    it(
      "when a public package carries another version",
      fails(({ release }) => {
        release("1.2.0", {
          "devkit.toml": '[release]\npackages = ["packages/a"]\n',
          "packages/a/package.json": '{ "name": "a", "version": "1.1.0" }\n',
        });
      }, /packages\/a\/package\.json has version 1\.1\.0, not 1\.2\.0/),
    );

    it(
      "when the commit's devkit.toml is invalid",
      fails(({ release }) => {
        release("1.2.0", { "devkit.toml": "[releases]\n" });
      }, /devkit\.toml at \w+: unknown table \[releases\]/),
    );

    it(
      "when CHANGELOG.md does not start with the version's notes",
      fails(({ release }) => {
        release("1.2.0", { "CHANGELOG.md": "# Changelog\n\n## [1.2.0]\n" });
      }, /CHANGELOG\.md must start with a 1\.2\.0 section with notes/),
    );

    it(
      "when the version is tagged at another commit",
      fails(({ base, tagAt }) => {
        tagAt("v1.1.0", base);
      }, /v1\.1\.0 exists at \w+, not \w+; a tagged version is consumed/),
    );

    it(
      "when the checkout is not the event commit",
      fails(
        ({ base }) => ({ sha: base }),
        /The checkout is not the event commit \w+; check out GITHUB_SHA/,
      ),
    );

    it(
      "for an argument",
      fails(() => ({ args: ["--now"] }), /Usage: devkit release plan/),
    );

    it(
      "for a release_sha superseded by a later Release Commit for the same version",
      dispatch(({ candidate, release }) => {
        release("1.1.0", { "later.txt": "x\n" });
        return { inputs: { release_sha: candidate } };
      }, /superseded by \w+ for 1\.1\.0/),
    );

    it(
      "for a release_sha that is not a full SHA",
      dispatch(
        ({ candidate }) => ({ inputs: { release_sha: candidate.slice(0, 9) } }),
        /release_sha \w+ is not a full commit SHA/,
      ),
    );

    it(
      "for a release_sha that the checkout lacks",
      dispatch(
        () => ({ inputs: { release_sha: "a".repeat(40) } }),
        /aaaaaaaaa is not in this checkout; check out the full history/,
      ),
    );

    it(
      "for a release_sha that main does not contain",
      dispatch(({ git, candidate }) => {
        git("switch", "-q", "--detach", "HEAD~1");
        git("commit", "-q", "--allow-empty", "-m", "chore: release 1.1.0");
        const side = git("rev-parse", "HEAD");
        git("switch", "-q", "main");
        assert.notEqual(side, candidate);
        return { inputs: { release_sha: side } };
      }, /is not on main \(\w+\); release a commit that main contains/),
    );

    it(
      "for a retry outside main",
      dispatch(
        ({ candidate }) => ({ ref: "refs/heads/topic", inputs: { release_sha: candidate } }),
        /Release retries run on main, not refs\/heads\/topic/,
      ),
    );

    it(
      "for both retry inputs at once",
      dispatch(
        ({ candidate }) => ({ inputs: { release_sha: candidate, publish_tag: "v1.1.0" } }),
        /Give release_sha or publish_tag, not both/,
      ),
    );

    it(
      "for a publish_tag that is not vX.Y.Z",
      dispatch(
        () => ({ inputs: { publish_tag: "1.1.0" } }),
        /publish_tag 1\.1\.0 is not a release tag/,
      ),
    );

    it(
      "for a publish_tag that does not exist",
      dispatch(
        () => ({ inputs: { publish_tag: "v1.1.0" } }),
        /publish_tag v1\.1\.0 does not exist; release with release_sha instead/,
      ),
    );

    it(
      "for a publish_tag without a release",
      dispatch(({ candidate, tagAt }) => {
        tagAt("v1.1.0", candidate);
        return { inputs: { publish_tag: "v1.1.0" } };
      }, /v1\.1\.0 has no published GitHub release; finish it with release_sha=/),
    );

    it(
      "for a publish_tag with a draft release",
      dispatch(({ candidate, tagAt, releaseAt }) => {
        tagAt("v1.1.0", candidate);
        releaseAt("v1.1.0", { draft: true });
        return { inputs: { publish_tag: "v1.1.0" } };
      }, /v1\.1\.0 has no published GitHub release/),
    );

    it(
      "for a publish_tag at a commit that is not a Release Commit",
      dispatch(({ base, tagAt, releaseAt }) => {
        tagAt("v1.0.0", base);
        releaseAt("v1.0.0");
        return { inputs: { publish_tag: "v1.0.0" } };
      }, /"feat: one" is not a Release Commit/),
    );
  });

  describe("with the pkl unit", () => {
    it("plans a release of the pkl unit for its Release Commit pushed to main", () => {
      const { pklRelease, plan, output } = fixture();
      const sha = pklRelease("0.1.0");

      const result = plan("push");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(output(), `mode=release\nsha=${sha}\nversion=0.1.0\nunit=pkl\n`);
      assert.match(result.stdout, /✓ release pkl-v0\.1\.0/);
    });

    it("plans the release_sha retry of a pkl Release Commit", () => {
      const { pklRelease, commit, tagAt, plan, output } = fixture();
      const sha = pklRelease("0.1.0");
      commit("fix: later");
      tagAt("pkl-v0.1.0", sha);

      const result = plan("workflow_dispatch", { inputs: { release_sha: sha } });

      assert.equal(result.status, 0, result.stderr);
      assert.equal(output(), `mode=release\nsha=${sha}\nversion=0.1.0\nunit=pkl\n`);
    });

    it("plans checks for a chore(pkl) release subject in a repository without the pkl unit", () => {
      const { commit, plan, output } = fixture();
      const sha = commit("chore(pkl): release 0.1.0");

      const result = plan("push");

      assert.equal(result.status, 0, result.stderr);
      assert.equal(output(), `mode=checks\nsha=${sha}\nversion=\nunit=\n`);
    });

    describe("fails, writes no plan, and names the cause", () => {
      const fails =
        (setup, message, event = "push") =>
        () => {
          const state = fixture();
          const options = setup(state) ?? {};

          const result = state.plan(event, options);

          assertStatus(result, 1);
          assert.match(result.stderr, message);
          assert.match(result.stderr, /Nothing was tagged or published\./);
          assert.equal(state.output(), "");
          assert.deepEqual(state.posts(), []);
        };

      it(
        "for a release-shaped pkl subject that is not exact",
        fails(({ pklRelease }) => {
          pklRelease("1.2.0", {}, "chore(pkl): release 1.2.0 (#7)");
        }, /"chore\(pkl\): release 1\.2\.0 \(#7\)" is not a Release Commit: its subject must be exactly "chore\(pkl\): release X\.Y\.Z"/),
      );

      it(
        "when pkl/CHANGELOG.md does not start with the version's notes",
        fails(({ pklRelease }) => {
          pklRelease("0.2.0", { "pkl/CHANGELOG.md": "# Changelog\n\n## 0.1.0\n\n* old\n" });
        }, /Release Commit \w+ for pkl 0\.2\.0: pkl\/CHANGELOG\.md must start with a 0\.2\.0 section with notes, not 0\.1\.0/),
      );

      it(
        "when the pkl tag exists at another commit",
        fails(({ base, pklRelease, tagAt }) => {
          pklRelease("0.1.0");
          tagAt("pkl-v0.1.0", base);
        }, /pkl-v0\.1\.0 exists at \w+, not \w+; a tagged version is consumed/),
      );

      it(
        "for a publish_tag of the pkl unit, and names release_sha",
        fails(
          ({ pklRelease, tagAt }) => {
            const sha = pklRelease("0.1.0");
            tagAt("pkl-v0.1.0", sha);
            return { inputs: { publish_tag: "pkl-v0.1.0" } };
          },
          /publish_tag pkl-v0\.1\.0 names a pkl release, which has nothing to publish; finish its release with release_sha=[0-9a-f]{40}\./,
          "workflow_dispatch",
        ),
      );
    });
  });

  it("refuses to run outside GitHub Actions and writes no plan", () => {
    const { repo, root, posts, output } = fixture();

    const result = devkit(repo, isolatedEnv(join(root, "bin")), "release", "plan");

    assertStatus(result, 1);
    assert.match(
      result.stderr,
      /Run release plan in GitHub Actions[\s\S]*Nothing was tagged or published\./,
    );
    assert.equal(output(), "");
    assert.deepEqual(posts(), []);
  });
});

describe("devkit release create", () => {
  it("tags the Release Commit and creates its release from the changelog section", () => {
    const { candidate, create, posts, commit } = fixture();
    commit("fix: later");

    const first = create("--sha", candidate);
    const second = create("--sha", candidate);

    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /✓ created tag v1\.1\.0 and release v1\.1\.0/);
    const [tag, release] = posts();
    assert.equal(tag, `repos/${REPO}/git/refs {"ref":"refs/tags/v1.1.0","sha":"${candidate}"}`);
    assert.deepEqual(JSON.parse(release.slice(release.indexOf("{"))), {
      tag_name: "v1.1.0",
      name: "v1.1.0",
      body: NOTES,
      draft: false,
      prerelease: false,
      make_latest: "legacy",
    });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /nothing to do/);
    assert.equal(posts().length, 2);
  });

  it("names the created tag and the retry when the release fails after the tag", () => {
    const { root, candidate, create, posts } = fixture();
    writeFileSync(join(root, "fail-release"), "");

    const failed = create("--sha", candidate);
    rmSync(join(root, "fail-release"));
    const retried = create("--sha", candidate);

    assertStatus(failed, 1);
    assert.match(
      failed.stderr,
      /HTTP 422[\s\S]*v1\.1\.0 exists at \w+ without a release; run create again, or dispatch CI with release_sha=/,
    );
    assert.equal(retried.status, 0, retried.stderr);
    assert.match(retried.stdout, /✓ created release v1\.1\.0/);
    assert.deepEqual(
      posts().map((post) => post.split(" ")[0]),
      [`repos/${REPO}/git/refs`, `repos/${REPO}/releases`],
    );
  });

  it("finishes a tagged Release Commit after a later one for the same version", () => {
    const { candidate, release, tagAt, create, posts } = fixture();
    tagAt("v1.1.0", candidate);
    release("1.1.0", { "later.txt": "x\n" });

    const result = create("--sha", candidate);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      posts().map((post) => post.split(" ")[0]),
      [`repos/${REPO}/releases`],
    );
  });

  describe("with the pkl unit", () => {
    const PACKAGE = "devkit@0.1.0 devkit@0.1.0.sha256 devkit@0.1.0.zip devkit@0.1.0.zip.sha256";

    it("tags, creates a draft, attaches the package files, then publishes it without Latest", () => {
      const { root, pklRelease, create, posts } = fixture();
      const sha = pklRelease("0.1.0");

      const first = create("--sha", sha);
      const second = create("--sha", sha);

      assert.equal(first.status, 0, first.stderr);
      assert.match(
        first.stdout,
        /✓ created tag pkl-v0\.1\.0, draft release pkl-v0\.1\.0, assets devkit@0\.1\.0, [^\n]* and published release pkl-v0\.1\.0/,
      );
      const [tag, draft, upload, publish] = posts();
      assert.equal(tag, `repos/${REPO}/git/refs {"ref":"refs/tags/pkl-v0.1.0","sha":"${sha}"}`);
      assert.deepEqual(JSON.parse(draft.slice(draft.indexOf("{"))), {
        tag_name: "pkl-v0.1.0",
        name: "pkl-v0.1.0",
        body: NOTES,
        draft: true,
        prerelease: false,
        make_latest: "false",
      });
      assert.equal(upload, `upload pkl-v0.1.0 ${PACKAGE}`);
      assert.equal(
        publish,
        `repos/${REPO}/releases/pkl-v0.1.0 {"draft":false,"make_latest":"false"}`,
      );
      assert.deepEqual(
        pklCalls(root),
        Array(2).fill("pkl project package pkl -e VERSION=0.1.0 --output-path"),
      );
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.stdout, /✓ pkl-v0\.1\.0 and its release exist at \w+; nothing to do/);
      assert.equal(posts().length, 4);
    });

    // Both release attempts and their Git calls share Bun's default five-second budget.
    it("finishes the draft of a failed upload on a rerun", { timeout: 15_000 }, () => {
      const { root, pklRelease, create, posts } = fixture();
      const sha = pklRelease("0.1.0");
      writeFileSync(join(root, "fail-upload"), "");

      const failed = create("--sha", sha);
      rmSync(join(root, "fail-upload"));
      const retried = create("--sha", sha);

      assertStatus(failed, 1);
      assert.match(
        failed.stderr,
        /upload failed \(HTTP 422\)[\s\S]*pkl-v0\.1\.0 exists at \w+, but its release is not published with all package files; run create again, or dispatch CI with release_sha=[0-9a-f]{40}\./,
      );
      assert.equal(retried.status, 0, retried.stderr);
      assert.match(
        retried.stdout,
        /✓ created assets devkit@0\.1\.0, [^\n]* and published release pkl-v0\.1\.0/,
      );
      assert.deepEqual(
        posts().map((post) => post.split(" ")[0]),
        [
          `repos/${REPO}/git/refs`,
          `repos/${REPO}/releases`,
          "upload",
          `repos/${REPO}/releases/pkl-v0.1.0`,
        ],
      );
    });

    it("attaches only the missing package files", () => {
      const { root, pklRelease, tagAt, releaseAt, create, posts } = fixture();
      const sha = pklRelease("0.1.0");
      tagAt("pkl-v0.1.0", sha);
      releaseAt("pkl-v0.1.0", { draft: true });
      mkdirSync(join(root, "github", "assets", "pkl-v0.1.0"), { recursive: true });
      writeFileSync(join(root, "github", "assets", "pkl-v0.1.0", "devkit@0.1.0"), "{}");

      const result = create("--sha", sha);

      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(posts(), [
        "upload pkl-v0.1.0 devkit@0.1.0.sha256 devkit@0.1.0.zip devkit@0.1.0.zip.sha256",
        `repos/${REPO}/releases/pkl-v0.1.0 {"draft":false,"make_latest":"false"}`,
      ]);
    });

    it("refuses and creates nothing when pkl's publish check fails", () => {
      const { root, pklRelease, create, posts } = fixture();
      const sha = pklRelease("0.1.0");
      writeFileSync(join(root, "fail-pkl"), "");

      const result = create("--sha", sha);

      assertStatus(result, 1);
      assert.match(
        result.stderr,
        /pkl project package of pkl as 0\.1\.0 failed:\n.*already published with different contents\.\nNothing was tagged or released\./,
      );
      assert.deepEqual(posts(), []);
    });
  });

  describe("refuses and creates nothing", () => {
    const refuses = (setup, message) => () => {
      const state = fixture();
      const args = setup(state) ?? ["--sha", state.candidate];

      const result = state.create(...args);

      assertStatus(result, 1);
      assert.match(result.stderr, message);
      assert.deepEqual(state.posts(), []);
    };

    it(
      "when the tag points at another commit",
      refuses(({ base, tagAt }) => {
        tagAt("v1.1.0", base);
      }, /v1\.1\.0 exists at \w+, not \w+; a tagged version is consumed and a tag is never moved[\s\S]*Nothing was tagged or released\./),
    );

    it(
      "when the release is a draft",
      refuses(({ releaseAt }) => {
        releaseAt("v1.1.0", { draft: true });
      }, /v1\.1\.0 has a draft release; publish or delete it[\s\S]*Nothing was tagged or released\./),
    );

    it(
      "for a commit that is not a Release Commit",
      refuses(({ base }) => ["--sha", base], /is not a Release Commit[\s\S]*Nothing was tagged/),
    );

    it(
      "for a Release Commit superseded by a later one",
      refuses(({ candidate, release }) => {
        release("1.1.0", { "later.txt": "x\n" });
        return ["--sha", candidate];
      }, /superseded by \w+ for 1\.1\.0; release the newer one/),
    );

    it(
      "for a Release Commit that origin/main does not contain",
      refuses(({ git }) => {
        git("reset", "-q", "--hard", "HEAD~1");
        git("push", "-q", "--force", "origin", "main");
        return ["--sha", git("rev-parse", "HEAD@{1}")];
      }, /is not on main/),
    );

    it(
      "without origin/main",
      refuses(({ git }) => {
        git("update-ref", "-d", "refs/remotes/origin/main");
      }, /origin\/main is missing; fetch it/),
    );

    it(
      "for an unknown commit",
      refuses(() => ["--sha", "nope"], /Unknown commit: nope; fetch it first/),
    );

    it(
      "without --sha",
      refuses(() => [], /Usage: devkit release create --sha <commit>/),
    );
  });
});
