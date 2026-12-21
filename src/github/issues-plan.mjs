import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Ajv2020 } from "ajv/dist/2020.js";

export const schema = readFileSync(new URL("./issues-batch.schema.json", import.meta.url), "utf8");

export function plan(file) {
  const validate = new Ajv2020({ allErrors: true }).compile(JSON.parse(schema));
  const batch = JSON.parse(readFileSync(file, "utf8"));
  const valid = Boolean(validate(batch));
  if (!valid) {
    throw new Error(
      `${validate.errors?.length} schema errors (last 20):\n` +
        validate.errors
          ?.slice(-20)
          .map(
            ({ instancePath, message, params }) =>
              `${instancePath || "/"} ${message}${params.additionalProperty ? `: ${params.additionalProperty}` : ""}`,
          )
          .join("\n"),
    );
  }

  const issues = new Map();
  for (const { key, title, labels = [], blockedBy = [], fields } of batch.issues) {
    if (issues.has(key)) throw new Error(`Duplicate issue key: ${key}`);
    issues.set(key, { key, title, labels, blockedBy, fields });
  }
  const ordered = new Map();
  const visiting = new Set();
  function visit(key) {
    if (ordered.has(key)) return;
    if (visiting.has(key)) throw new Error(`Dependency cycle: ${[...visiting, key].join(" -> ")}`);
    visiting.add(key);
    const issue = issues.get(key);
    for (const blocker of issue.blockedBy) {
      if (!issues.has(blocker)) throw new Error(`${key}: unknown blocker ${blocker}`);
      visit(blocker);
    }
    visiting.delete(key);
    const path = join(dirname(file), `${key}.md`);
    const body = readFileSync(path, "utf8");
    if (!body.trim()) throw new Error(`Empty body: ${path}`);
    ordered.set(key, { ...issue, body });
  }
  for (const key of issues.keys()) visit(key);
  return { parent: batch.parent, issues: [...ordered.values()] };
}
