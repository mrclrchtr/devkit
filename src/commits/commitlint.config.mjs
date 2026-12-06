/**
 * The commit-message rules of every repository on the Standard Stack, which
 * `devkit commit-msg` passes to commitlint. commitlint resolves `extends` from
 * this file's directory, so `@commitlint/config-conventional` is a dependency
 * of devkit, not of the repository.
 */

/**
 * Commit types that may mark a breaking change. git-cliff turns a breaking
 * marker into a major release, so only a type that changes what users install
 * may carry one.
 */
const BREAKING_TYPES = ["feat", "fix", "perf", "refactor", "revert"];

export default {
  extends: ["@commitlint/config-conventional"],
  helpUrl: "https://github.com/mrclrchtr/devkit#commit-messages",
  plugins: [
    {
      rules: {
        "breaking-type-enum": ({ type, header, body, footer }) => {
          // Only a line that starts with the token is a footer for git-cliff; the
          // parser's notes also count a bullet such as `* BREAKING CHANGE:`.
          const breaking =
            /^[\w-]+(\([^)]*\))?!:/.test(header ?? "") ||
            /^BREAKING[ -]CHANGE:/m.test(`${body ?? ""}\n${footer ?? ""}`);
          return [
            !breaking || BREAKING_TYPES.includes(type),
            `breaking changes must use one of [${BREAKING_TYPES.join(", ")}]: a breaking marker forces a major release. ` +
              "For repository-only changes such as CI job names, state the required maintainer step in the body without a BREAKING CHANGE footer.",
          ];
        },
      },
    },
  ],
  rules: {
    // Without the blank line Git joins the second line into the title (%s).
    "body-leading-blank": [2, "always"],
    "breaking-type-enum": [2, "always"],
  },
};
