import { ghJson } from "./gh.mjs";

const query = `query($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    viewerPermission
    viewerCanSeeIssueFields
    issueFields(first: 100, after: $endCursor) {
      nodes {
        ... on IssueFieldCommon { name dataType }
        ... on IssueFieldSingleSelect { fullDatabaseId options { name } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function catalog(root) {
  const [, owner, repo] = root.split("/");
  const pages = ghJson([
    "api",
    "graphql",
    "--paginate",
    "--slurp",
    "-f",
    `owner=${owner}`,
    "-f",
    `repo=${repo}`,
    "-f",
    `query=${query}`,
  ]);
  const { viewerPermission, viewerCanSeeIssueFields } = pages[0].data.repository;
  if (!viewerCanSeeIssueFields) throw new Error("Issue fields are not visible");
  // GitHub Apps have no viewerPermission. Repository push rights do not describe an installation token's Issues grant.
  if (viewerPermission !== null && !["WRITE", "MAINTAIN", "ADMIN"].includes(viewerPermission))
    throw new Error("Setting issue fields requires push access");
  return pages.flatMap(({ data }) => data.repository.issueFields.nodes);
}

export function resolveFields(root, issues) {
  const resolved = new Map();
  let fields;
  for (const { key, fields: requested } of issues) {
    const values = Object.entries(requested ?? {}).map(([name, value]) => {
      try {
        fields ??= catalog(root);
        const matches = fields.filter((field) => field.name === name);
        if (!matches.length) throw new Error("Unknown or inaccessible field");
        if (matches.length > 1) throw new Error("Ambiguous field name");
        const [field] = matches;
        if (field.dataType !== "SINGLE_SELECT") throw new Error("Expected a single-select field");
        const id = Number(field.fullDatabaseId);
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid field ID");
        const options = field.options.filter((option) => option.name === value);
        if (!options.length) throw new Error(`Unknown or inaccessible option "${value}"`);
        if (options.length > 1) throw new Error(`Ambiguous option "${value}"`);
        return { field_id: id, value };
      } catch (error) {
        throw new Error(`${key}: field "${name}": ${error.message}`, { cause: error });
      }
    });
    if (values.length) resolved.set(key, values);
  }
  return resolved;
}

export function reconcileFields(path, issue, values, list, post) {
  if (!values) return;
  const endpoint = `${path}/issue-field-values`;
  function missing() {
    const actual = list(endpoint);
    return values.filter(
      ({ field_id, value }) =>
        !actual.some(
          (field) =>
            field.issue_field_id === field_id &&
            (field.single_select_option?.name ?? field.value) === value,
        ),
    );
  }
  try {
    const needed = missing();
    // An empty POST clears all fields. PUT replaces even unrelated values.
    if (!needed.length) return;
    post(endpoint, { issue_field_values: needed });
    const unapplied = missing();
    if (unapplied.length) {
      const names = Object.keys(issue.fields);
      const expected = unapplied.map((entry) => `${names[values.indexOf(entry)]}=${entry.value}`);
      throw new Error(`GitHub did not apply: ${expected.join(", ")}`);
    }
  } catch (error) {
    throw new Error(
      `${issue.key}: fields ${Object.keys(issue.fields).join(", ")}: ${error.message}`,
      { cause: error },
    );
  }
}
