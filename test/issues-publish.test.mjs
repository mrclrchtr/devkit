import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import {
  assertStatus,
  devkit,
  isolatedEnv,
  pushedRepository,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const setup = { key: "setup", title: "Setup", labels: ["ready"] };
const child = { key: "build", title: "Build", blockedBy: ["setup"] };

function fixture(issues = [child, setup]) {
  const root = temporaryDirectory("publish-");
  const env = { ...isolatedEnv(root), GITHUB_REPOSITORY: "owner/project" };
  const { repo, write, read } = pushedRepository(root, env);
  write("batch.json", JSON.stringify({ parent: 42, issues }));
  for (const { key } of issues) write(`${key}.md`, `## ${key}`);
  standIn(root, "gh", ['exec node fake.cjs "$@"']);
  write(
    "fake.cjs",
    `
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [, , cmd, path, ...options] = process.argv;
const base = 'repos/owner/project/issues';
const url = 'https://api.github.com/' + base + '/';
const item = number => ({number,id:100+number,url:url+number,html_url:'https://github.com/owner/project/issues/'+number});
const db = fs.existsSync('db') ? JSON.parse(fs.readFileSync('db')) : [item(42)];
const respond = data => console.log(JSON.stringify(data));
const issue = db.find(x => path === base + '/' + x.number);
const blocked = db.find(x => path === base + '/' + x.number + '/dependencies/blocked_by');
const labels = path === 'repos/owner/project/labels';
const fields = db.find(x => path === base + '/' + x.number + '/issue-field-values');
assert.equal(cmd, 'api');
if (path === 'graphql') {
  assert.ok(options.includes('--paginate') && options.includes('--slurp'));
  assert.ok(options.includes('owner=owner') && options.includes('repo=project'));
  const {permission, visible, nodes} = JSON.parse(fs.readFileSync('catalog'));
  respond(nodes.map(node => ({data:{repository:{viewerPermission:permission,
    viewerCanSeeIssueFields:visible,issueFields:{nodes:[node]}}}})));
} else if (options.includes('--method')) {
  assert.deepEqual(options, ['--method', 'POST', '--input', '-']);
  const data = JSON.parse(fs.readFileSync(0));
  if (path === base) {
    if (data.issue_field_values) {
      assert.deepEqual(data.issue_field_values, [{field_id:7,value:'High'},{field_id:8,value:'Medium'}]);
      const entries = fs.existsSync('partial') ? data.issue_field_values.slice(0,1) : data.issue_field_values;
      data.fields = [{issue_field_id:9,value:'keep'}, ...entries.map(({field_id,value})=>
        ({issue_field_id:field_id,single_select_option:{name:value}}))];
      delete data.issue_field_values;
    }
    assert.deepEqual(Object.keys(data).sort(), data.fields ? ['body','fields','labels','title'] : ['body','labels','title']);
    assert.ok(data.title && data.body && Array.isArray(data.labels));
    db.push({...item(42+db.length), ...data, labels:data.labels.map(name=>({name})), blockers:[]});
  } else if (fields) {
    assert.deepEqual(data, {issue_field_values:[{field_id:8,value:'Medium'}]});
    assert.ok(!fields.fields.some(x=>x.issue_field_id===8));
    if (!fs.existsSync('skip')) fields.fields.push({issue_field_id:8,value:'Medium'});
  } else if (path === base + '/42/sub_issues') {
    assert.deepEqual(Object.keys(data), ['sub_issue_id']);
    if (fs.existsSync('fail-link')) process.exit(1);
    if (!fs.existsSync('skip')) db.find(x=>x.id===data.sub_issue_id).parent_issue_url=db[0].url;
  } else if (blocked) {
    assert.deepEqual(Object.keys(data), ['issue_id']);
    blocked.blockers.push(db.find(x=>x.id===data.issue_id).number);
  } else throw Error(path);
  fs.writeFileSync('db',JSON.stringify(db));
  if (fields && fs.existsSync('lost-field')) { console.error('timeout'); process.exit(1); }
  if (path === base && fs.existsSync('lost')) { console.error('timeout'); process.exit(1); }
  respond(db.at(-1));
} else if (fields) {
  assert.deepEqual(options, ['--paginate', '--slurp']);
  respond([[],fields.fields]);
} else if (labels || blocked) {
  assert.deepEqual(options, ['--paginate', '--slurp']);
  if (labels) respond([[{name:'ready'}]]);
  else respond([[],blocked.blockers.map(n=>item(fs.existsSync('wrong')?99:n))]);
} else if (issue) {
  assert.deepEqual(options, []);
  respond(issue);
} else throw Error(path);
`,
  );
  const run = (...args) => devkit(repo, env, "github", "issues", "publish", ...args);
  return {
    run,
    remove: (name) => rmSync(join(repo, name)),
    publish: (...args) => run("batch.json", ...args),
    write,
    read,
    db: () => JSON.parse(read("db")),
    exists: (name) => existsSync(join(repo, name)),
  };
}

it("prints the schema and plans one prerequisite and four independent dependents before publishing", () => {
  const keys = ["a", "b", "c", "d"];
  const f = fixture([...keys.map((key) => ({ ...child, key })), setup]);
  assert.match(JSON.parse(f.run("--schema").stdout).description, /<key>.md/);
  const dry = f.publish("--dry-run");
  assertStatus(dry, 0);
  assert.deepEqual(JSON.parse(dry.stdout).issues, [
    { key: "setup", blockedBy: [] },
    ...keys.map((key) => ({ key, blockedBy: ["setup"] })),
  ]);
  assert.ok(!f.exists("db") && !f.exists("batch.state.json"));
  const result = f.publish();
  assertStatus(result, 0);
  assert.equal(JSON.parse(result.stdout).d, "https://github.com/owner/project/issues/47");
  const [parent, first, ...rest] = f.db();
  assert.deepEqual(first.labels, [{ name: "ready" }]);
  for (const issue of [first, ...rest]) assert.equal(issue.parent_issue_url, parent.url);
  assert.deepEqual(
    rest.map((item) => item.blockers),
    [[43], [43], [43], [43]],
  );
});

for (const [issues, pattern] of [
  [[{ ...setup, body: "inline" }], /additional properties: body/],
  [[{ ...setup, fields: { " ": "High" } }], /schema errors/],
  [[{ ...setup, fields: { Priority: "" } }], /schema errors/],
  [[setup, setup], /Duplicate/],
  [[child], /unknown blocker/],
  [[child, { ...setup, blockedBy: ["build"] }], /cycle/],
  [[{ ...setup, labels: ["missing"] }], /Unknown labels/],
])
  it(`rejects ${pattern} before writing`, () => {
    const f = fixture(issues);
    const result = f.publish();
    assertStatus(result, 1);
    assert.match(result.stderr, pattern);
    assert.ok(!f.exists("db") && !f.exists("batch.state.json"));
  });

const priority = {
  name: "Priority",
  dataType: "SINGLE_SELECT",
  fullDatabaseId: "7",
  options: [{ name: "High" }],
};
const effort = { ...priority, name: "Effort", fullDatabaseId: "8", options: [{ name: "Medium" }] };
const catalog = { permission: "WRITE", visible: true, nodes: [priority, effort] };
const assigned = { ...child, fields: { Priority: "High", Effort: "Medium" } };

it("validates all selections before publishing even the field-free prerequisite", () => {
  const f = fixture([assigned, setup]);
  for (const [changes, pattern] of [
    [{ permission: "TRIAGE" }, /build: field "Priority": .*push access/],
    [{ visible: false }, /build: field "Priority": .*not visible/],
    [{ nodes: [priority] }, /build: field "Effort": Unknown or inaccessible field/],
    [{ nodes: [priority, effort, effort] }, /build: field "Effort": Ambiguous field/],
    [
      { nodes: [priority, { ...effort, dataType: "DATE" }] },
      /build: field "Effort": .*single-select/,
    ],
    [
      { nodes: [priority, { ...effort, fullDatabaseId: "9007199254740993" }] },
      /build: field "Effort": Invalid field ID/,
    ],
    [
      { nodes: [priority, { ...effort, options: [] }] },
      /build: field "Effort": Unknown or inaccessible option "Medium"/,
    ],
    [
      { nodes: [priority, { ...effort, options: [...effort.options, ...effort.options] }] },
      /build: field "Effort": Ambiguous option/,
    ],
  ]) {
    f.write("catalog", JSON.stringify({ ...catalog, ...changes }));
    refused(f, ["--dry-run"], pattern);
  }
  refused(f, [], /Ambiguous option/);
});

it("plans and verifies native issue fields with an installation token without a user role", () => {
  const f = fixture([assigned, setup]);
  f.write("catalog", JSON.stringify({ ...catalog, permission: null }));
  const dry = f.publish("--dry-run");
  assertStatus(dry, 0);
  assert.deepEqual(JSON.parse(dry.stdout).issues[1].fields, assigned.fields);
  assert.ok(!f.exists("db") && !f.exists("batch.state.json"));
  assertStatus(f.publish(), 0);
  assert.deepEqual(f.db()[2].blockers, [43]);
  f.write("batch.json", JSON.stringify({ parent: 42, issues: [child, setup] }));
  refused(f, ["--resume"], /Fingerprint mismatch/);
});

it(
  "reconciles partial creation and resumes after a lost field response without repeating writes",
  { timeout: 15_000 },
  () => {
    const f = fixture([assigned, setup]);
    f.write("catalog", JSON.stringify(catalog));
    f.write("partial", "");
    f.write("lost-field", "");
    assert.match(f.publish().stderr, /build: fields .*timeout/s);
    assert.equal(f.db().length, 3);
    assert.deepEqual(f.db()[2].fields, [
      { issue_field_id: 9, value: "keep" },
      { issue_field_id: 7, single_select_option: { name: "High" } },
      { issue_field_id: 8, value: "Medium" },
    ]);
    f.write(
      "catalog",
      JSON.stringify({
        ...catalog,
        nodes: [priority, { ...effort, options: [{ name: "Normal" }] }],
      }),
    );
    for (const args of [["--resume"], ["--dry-run"], []])
      refused(f, args, /Effort.*Medium.*Restore the original batch.*options/s);
    f.write("catalog", JSON.stringify(catalog));
    assertStatus(f.publish("--resume"), 0);
    const before = f.db();
    assert.equal(before.length, 3);
    assert.deepEqual(before[2].blockers, [43]);
    assertStatus(f.publish("--resume"), 0);
    assert.deepEqual(f.db(), before);
    f.write("skip", "");
    f.remove("lost-field");
    before[2].fields.pop();
    f.write("db", JSON.stringify(before));
    refused(f, ["--resume"], /build: fields .*did not apply: Effort=Medium/);
  },
);

it("requires every nonempty body even in a dry run", () => {
  const f = fixture();
  f.remove("build.md");
  assert.match(f.publish("--dry-run").stderr, /build.md/);
  f.write("build.md", " ");
  assert.match(f.publish().stderr, /Empty body/);
  assert.ok(!f.exists("db") && !f.exists("batch.state.json"));
});

function refused(f, args, pattern) {
  const snapshot = () =>
    ["db", "batch.state.json", "batch.state.json.lock"].map((path) =>
      f.exists(path) ? f.read(path) : null,
    );
  const before = snapshot();
  const result = f.publish(...args);
  assertStatus(result, 1);
  assert.match(result.stderr, pattern);
  assert.deepEqual(snapshot(), before);
}

it("keeps local and remote state on argument, parent, lock and state errors", () => {
  const f = fixture();
  for (const args of [["--schema"], ["--bogus"], ["--dry-run", "--resume"]])
    refused(f, args, /--help/);
  refused(f, ["--resume"], /ENOENT/);
  f.write("batch.state.json", "{");
  refused(f, ["--resume"], /restore the state/);
  f.write("batch.state.json", "{}");
  refused(f, ["--resume"], /Invalid state/);
  f.write("batch.state.json.lock", "123 holder");
  refused(f, [], /Cannot acquire/);
  f.write("db", JSON.stringify([{ number: 42, pull_request: {} }]));
  refused(f, [], /Not an issue/);
});

it("refuses a conflicting existing child without changing its links or state", () => {
  const f = fixture([setup]);
  assertStatus(f.publish(), 0);
  const [parent, issue] = f.db();
  for (const [changes, pattern] of [
    [{ title: "changed" }, /Unexpected issue/],
    [{ labels: [] }, /Missing labels/],
    [{ parent_issue_url: "elsewhere" }, /Unexpected parent/],
  ]) {
    f.write("db", JSON.stringify([parent, { ...issue, ...changes }]));
    refused(f, ["--resume"], pattern);
  }
  const state = JSON.parse(f.read("batch.state.json"));
  f.write("batch.state.json", JSON.stringify({ ...state, numbers: { setup: 42 } }));
  refused(f, ["--resume"], /Invalid issue mapping/);
});

it("verifies the parent even after a successful link response", () => {
  const f = fixture([setup]);
  f.write("skip", "");
  assert.match(f.publish().stderr, /Missing links/);
  refused(f, ["--resume"], /Missing links/);
});

it("detects a different blocker even with the right count", () => {
  const f = fixture();
  f.write("wrong", "");
  assert.match(f.publish().stderr, /Unexpected blockers: .*99; expected .*43/);
  assert.equal(f.db().length, 3);
});

it("resumes after creation before linking, but refuses changed Markdown or a fresh run", () => {
  const f = fixture([setup]);
  f.write("fail-link", "");
  assert.match(f.publish().stderr, /Pending: setup/);
  const before = f.db();
  assert.equal(before.length, 2);
  refused(f, [], /exists; use --resume/);
  f.write("setup.md", "changed");
  assert.match(f.publish("--resume").stderr, /Restore the original/);
  assert.deepEqual(f.db(), before);
  f.write("setup.md", "## setup");
  f.remove("fail-link");
  assertStatus(f.publish("--resume"), 0);
  assert.equal(f.db().length, 2);
  assert.equal(f.db()[1].parent_issue_url, f.db()[0].url);
});

it("does not retry an uncertain create until the operator supplies the mapping", () => {
  const f = fixture([setup]);
  f.write("lost", "");
  assertStatus(f.publish(), 1);
  refused(f, ["--resume"], /Creation of setup uncertain/);
  assert.equal(f.db().length, 2);
  const state = JSON.parse(f.read("batch.state.json"));
  f.write("batch.state.json", JSON.stringify({ ...state, creating: null, numbers: { setup: 43 } }));
  assertStatus(f.publish("--resume"), 0);
  assert.equal(f.db().length, 2);
});
