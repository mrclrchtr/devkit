import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { currentRepository, ghJson } from "./gh.mjs";
import { reconcileFields, resolveFields } from "./issues-fields.mjs";
import { plan, schema } from "./issues-plan.mjs";

const list = (path) => ghJson(["api", path, "--paginate", "--slurp"]).flat();
const get = (path) => ghJson(["api", path]);
// A lost response does not imply a failed mutation. Reconcile before trying again.
const post = (path, body) =>
  ghJson(["api", path, "--method", "POST", "--input", "-"], {
    input: JSON.stringify(body),
    retries: 1,
  });

function preflight(root, batch) {
  const parent = get(`${root}/issues/${batch.parent}`);
  if (parent.pull_request || parent.number !== batch.parent)
    throw new Error(`Not an issue: #${batch.parent}`);
  const labels = new Set(batch.issues.flatMap((issue) => issue.labels));
  if (labels.size) {
    for (const { name } of list(`${root}/labels`)) labels.delete(name);
    if (labels.size) throw new Error(`Unknown labels: ${[...labels].join(", ")}`);
  }
  return parent;
}

function inspect(path, number, issue, parent, expected) {
  const child = get(path);
  if (
    child.pull_request ||
    child.url !== new URL(String(number), parent.url).href ||
    child.title !== issue.title ||
    child.id === parent.id
  ) {
    throw new Error(
      `Unexpected issue at ${path}: expected #${number} "${issue.title}", got ${child.html_url} "${child.title}". Check the mapping and title.`,
    );
  }
  if (child.parent_issue_url && child.parent_issue_url !== parent.url) {
    throw new Error(`Unexpected parent ${child.parent_issue_url}; expected ${parent.url}`);
  }
  const missing = issue.labels.filter((name) => !child.labels.some((label) => label.name === name));
  if (missing.length) throw new Error(`Missing labels: ${missing.join(", ")}`);
  const actual = list(`${path}/dependencies/blocked_by`);
  const extra = actual.filter((blocker) => !expected.some((item) => item.id === blocker.id));
  if (extra.length)
    throw new Error(
      `Unexpected blockers: ${extra.map((item) => item.html_url).join(", ")}; expected ${expected.map((item) => item.html_url).join(", ") || "none"}`,
    );
  return {
    child,
    needsParent: !child.parent_issue_url,
    needed: expected.filter((item) => !actual.some((blocker) => blocker.id === item.id)),
  };
}

function link(root, issue, number, parent, expected, values) {
  const path = `${root}/issues/${number}`;
  const { child, needsParent, needed } = inspect(path, number, issue, parent, expected);
  reconcileFields(path, issue, values, list, post);
  if (!needsParent && !needed.length) return child;
  if (needsParent) post(`${root}/issues/${parent.number}/sub_issues`, { sub_issue_id: child.id });
  for (const blocker of needed) post(`${path}/dependencies/blocked_by`, { issue_id: blocker.id });
  const verified = inspect(path, number, issue, parent, expected);
  if (verified.needsParent || verified.needed.length) {
    throw new Error(
      `Missing links: ${[verified.needsParent && parent.html_url, ...verified.needed.map((item) => item.html_url)].filter(Boolean).join(", ")}`,
    );
  }
  return child;
}

function loadState(file, resume, root, batch, parent) {
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([root, parent.id, batch]))
    .digest("hex");
  const state = resume
    ? JSON.parse(readFileSync(file, "utf8"))
    : { fingerprint, numbers: {}, creating: null };
  if (!resume && existsSync(file)) throw new Error(`${file} exists; use --resume`);
  if (
    !state?.numbers ||
    typeof state.numbers !== "object" ||
    Array.isArray(state.numbers) ||
    (state.creating !== null && !batch.issues.some((issue) => issue.key === state.creating))
  )
    throw new Error(`Invalid state in ${file}`);
  if (state.fingerprint !== fingerprint)
    throw new Error(
      `Fingerprint mismatch. Restore the original repository, batch and Markdown for ${file}`,
    );
  if (state.creating)
    throw new Error(
      `Creation of ${state.creating} uncertain. Check GitHub, record its number under numbers in ${file} if created, then set creating to null and --resume.`,
    );
  const numbers = new Map(Object.entries(state.numbers));
  const keys = batch.issues.map((issue) => issue.key);
  if (
    new Set(numbers.values()).size !== numbers.size ||
    [...numbers].some(
      ([key, n]) =>
        !keys.includes(key) || !Number.isSafeInteger(n) || Number(n) <= 0 || n === parent.number,
    )
  ) {
    throw new Error(`Invalid issue mapping; check ${file}`);
  }
  return { state, numbers, keys };
}

function execute(stateFile, owner, root, batch, parent, fields) {
  const { state, numbers, keys } = owner.snapshot;
  function save() {
    if (readFileSync(`${stateFile}.lock`, "utf8") !== owner.id)
      throw new Error("Lost publish lock");
    const temporary = `${stateFile}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(state, null, 2), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    renameSync(temporary, stateFile);
  }
  const verified = new Map();
  const urls = () =>
    Object.fromEntries(
      [...numbers].map(([key, number]) => [key, new URL(String(number), parent.html_url).href]),
    );
  try {
    for (const issue of batch.issues) {
      const { key, title, labels, body } = issue;
      const values = fields.get(key);
      if (!numbers.has(key)) {
        state.creating = key;
        save();
        const { number } = post(`${root}/issues`, {
          title,
          body,
          labels,
          issue_field_values: values,
        });
        if (!Number.isSafeInteger(number) || number < 1)
          throw new Error(`Missing issue number for ${key}`);
        numbers.set(key, number);
        state.numbers[key] = number;
        state.creating = null;
        save();
      }
      const expected = issue.blockedBy.map((blocker) => verified.get(blocker));
      verified.set(key, link(root, issue, numbers.get(key), parent, expected, values));
    }
    console.log(JSON.stringify(urls()));
  } catch (error) {
    throw new Error(
      `${error.message}\nCreated: ${JSON.stringify(urls())}\nVerified: ${[...verified.keys()].join(", ") || "none"}\nPending: ${keys.filter((key) => !verified.has(key)).join(", ")}\nCheck ${stateFile}, correct any conflicting labels, fields, links or mapping on GitHub, then retry with --resume.`,
      { cause: error },
    );
  }
}

function parse(args) {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        schema: { type: "boolean" },
        "dry-run": { type: "boolean" },
        resume: { type: "boolean" },
      },
    });
    if (
      values.schema
        ? args.length !== 1
        : positionals.length !== 1 || (values.resume && values["dry-run"])
    )
      throw new Error(
        "Use --schema alone or one batch with at most one of --resume and --dry-run.",
      );
    return { values, file: positionals[0] };
  } catch (error) {
    throw new Error(`${error.message}\nGitHub unchanged. See devkit github issues publish --help`, {
      cause: error,
    });
  }
}

export function publish(args) {
  const { values, file } = parse(args);
  if (values.schema) return process.stdout.write(schema);
  const state = `${file.replace(/\.json$/, "")}.state.json`;
  let batch, root, parent, resolvedFields;
  try {
    batch = plan(file);
    root = `repos/${currentRepository()}`;
    parent = preflight(root, batch);
    resolvedFields = resolveFields(root, batch.issues);
  } catch (error) {
    const next =
      values.resume || existsSync(state)
        ? "Restore the original batch and Markdown if changed, and any missing labels, fields, options or access on GitHub. Retry with --resume."
        : "Correct the input or access and retry.";
    throw new Error(`${file}: ${error.message}\nGitHub unchanged. ${next}`, { cause: error });
  }
  if (values["dry-run"]) {
    console.log(
      JSON.stringify(
        {
          parent: parent.html_url,
          issues: batch.issues.map(({ key, blockedBy, fields }) => ({ key, blockedBy, fields })),
        },
        null,
        2,
      ),
    );
    return;
  }
  const lock = `${state}.lock`;
  const id = `${process.pid} ${randomUUID()}`;
  try {
    writeFileSync(lock, id, { flag: "wx" });
  } catch (error) {
    throw new Error(
      `Cannot acquire ${lock}: ${error.message}\nGitHub unchanged. Check permissions and the PID in the lock. Remove it only if no publisher is running.`,
      { cause: error },
    );
  }
  try {
    let snapshot;
    try {
      snapshot = loadState(state, values.resume, root, batch, parent);
    } catch (error) {
      throw new Error(
        `${state}: ${error.message}\nGitHub unchanged. Check GitHub and restore the state before resuming.`,
        { cause: error },
      );
    }
    execute(state, { id, snapshot }, root, batch, parent, resolvedFields);
  } finally {
    try {
      if (readFileSync(lock, "utf8") === id) unlinkSync(lock);
    } catch (error) {
      if (error.code !== "ENOENT")
        console.warn(
          `Could not release ${lock}: ${error.message}. Check its owner before removal.`,
        );
    }
  }
}
