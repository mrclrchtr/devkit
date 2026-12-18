import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { packedLinkProblems } from "../src/release/packed-links.mjs";

const check = (files) => packedLinkProblems(Object.keys(files), (entry) => files[entry] ?? null);

describe("packedLinkProblems", () => {
  it("accepts links to packed files and directories, with anchors and in code ignored", () => {
    const problems = check({
      "package/README.md": [
        "[ref](docs/reference/release.md#checks) [dir](docs/reference/) [self](#top)",
        "[web](https://example.com) `[code](missing.md)`",
        "```",
        "[fenced](missing.md)",
        "```",
      ].join("\n"),
      "package/docs/reference/release.md": "[back](../../README.md) [up](../) [root](../../)\n",
      "package/docs/index.md": "[root](./../) [here](.)\n",
    });

    assert.deepEqual(problems, []);
  });

  it("refuses links to unshipped files, out of the package, and root-relative ones", () => {
    const problems = check({
      "package/README.md": "[c](CONTRIBUTING.md)\n\n![logo](/assets/logo.png)\n",
      "package/docs/guide.md": "[repo](../../README.md) [bad](a%zz.md)\n",
    });

    const guidance =
      "Check whether the file should be included, the relative link is incorrect, or an absolute URL is appropriate.";
    assert.deepEqual(problems, [
      `README.md:1: CONTRIBUTING.md is not in the tarball. ${guidance}`,
      `README.md:3: /assets/logo.png is not in the tarball. ${guidance}`,
      `docs/guide.md:1: ../../README.md is not in the tarball. ${guidance}`,
      "docs/guide.md:1: a%zz.md is not a valid link; write % as %25",
    ]);
  });
});
