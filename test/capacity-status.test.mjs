import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { label, waiting } from "../src/capacity/status.mjs";
import {
  assertStatus,
  devkit,
  gitIn,
  isolatedEnv,
  standIn,
  temporaryDirectory,
} from "./helpers.mjs";

const ID = "123e4567-e89b-12d3-a456-426614174000";
const OTHER_ID = "223e4567-e89b-12d3-a456-426614174000";

function repo() {
  const root = temporaryDirectory("devkit-capacity-status-");
  const env = { ...isolatedEnv(root), HOME: root, XDG_STATE_HOME: root };
  gitIn(root, env)("init", "-q");
  return { root, env };
}

function pitchfork(root, text, { exit = 0, stderr = "" } = {}) {
  const output = join(root, "resources.json");
  const errors = join(root, "stderr.txt");
  writeFileSync(output, typeof text === "string" ? text : JSON.stringify(text));
  writeFileSync(errors, stderr);
  const lines = [
    `echo "$@" >> "${root}/pitchfork.log"`,
    '[ "$*" = "resources --json" ] || { echo "unexpected arguments: $*" >&2; exit 3; }',
  ];
  if (exit) lines.push(`cat "${errors}" >&2`, `exit ${exit}`);
  else lines.push(`cat "${output}"`);
  standIn(root, "pitchfork", lines);
}

function resources({ granted = [], queued = [], cpu = 14 } = {}) {
  return {
    budget: { cpu, memory: null },
    used: { cpu: 0, memory: 0 },
    granted,
    queued,
  };
}

function reservation(lease, holder, cpu, memory = 0) {
  return { lease, holder, request: { cpu, memory }, since: 1 };
}

it("builds a safe token and only exposes own jobs through it", () => {
  const token = label({ project: "demo", checkout: "wt2", phase: "app-tests", id: ID });
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.ok(token.length <= 160, token);
  assert.equal(label({ project: "demo", checkout: "wt2", phase: "app-tests", id: ID }), token);
  assert.throws(
    () => label({ project: "/private/demo", checkout: "wt2", phase: "app-tests", id: ID }),
    /project.*label/i,
  );
  assert.throws(
    () => label({ project: "demo", checkout: "wt2", phase: "app-tests", id: "" }),
    /id.*label/i,
  );
});

it("describes the wait of an own request without leaking foreign labels", () => {
  const snapshot = {
    budget: 14,
    holders: [
      { kind: "foreign", type: "exec", pid: 4242, cpu: 10, memory: 0 },
      { kind: "foreign", type: "daemon", cpu: 2, memory: 0 },
    ],
    queue: [
      {
        kind: "own",
        project: "demo",
        checkout: "wt1",
        phase: "app-tests",
        id: OTHER_ID,
        cpu: 10,
        memory: 0,
        position: 1,
      },
      {
        kind: "own",
        project: "demo",
        checkout: "wt2",
        phase: "app-tests",
        id: ID,
        cpu: 10,
        memory: 0,
        position: 2,
      },
    ],
  };
  const progress = waiting(snapshot, ID);
  assert.match(progress, /^Waiting for capacity: position 2 of 2 for demo\/wt2\/app-tests/);
  assert.match(progress, /exec \(pid 4242\) 10 cpu/);
  assert.match(progress, /daemon 2 cpu/);
  assert.doesNotMatch(progress, /SECRET|private|wt1\/app-tests.*wt2/);
  assert.equal(
    waiting(snapshot, label({ project: "demo", checkout: "wt2", phase: "app-tests", id: ID })),
    progress,
  );
  assert.match(
    waiting(
      {
        budget: 14,
        holders: [
          {
            kind: "own",
            project: "demo",
            checkout: "wt2",
            phase: "app-tests",
            id: ID,
            cpu: 10,
            memory: 0,
          },
        ],
        queue: [],
      },
      ID,
    ),
    /^Running demo\/wt2\/app-tests with 10 cpu reserved\./,
  );
  assert.equal(waiting({ budget: 14, holders: [], queue: [] }, ID), "Waiting for capacity.");
});

it("prints live and JSON status with own labels and sanitized foreign holders", () => {
  const { root, env } = repo();
  const ownHeld = label({ project: "demo", checkout: "wt2", phase: "app-tests", id: ID });
  const ownQueued = label({ project: "demo", checkout: "wt1", phase: "app-tests", id: OTHER_ID });
  pitchfork(
    root,
    resources({
      granted: [
        reservation(1, { Daemon: "team/SECRET_DAEMON" }, 2),
        reservation(
          2,
          { Exec: { pid: 4242, label: `node /private/secret/worker.mjs ${ownHeld}` } },
          10,
        ),
      ],
      queued: [
        reservation(
          3,
          { Exec: { pid: 4243, label: "bun test --token SECRET_ARG /private/secret/path" } },
          8,
          1073741824,
        ),
        reservation(4, { Exec: { pid: 4244, label: `node worker.mjs ${ownQueued}` } }, 10),
      ],
    }),
  );

  const human = devkit(root, env, "capacity", "status");
  assertStatus(human, 0);
  assert.equal(human.stderr, "");
  assert.match(human.stdout, /^Capacity budget: 14 cpu/m);
  assert.match(human.stdout, /Holding:\n {2}daemon {2}2 cpu\n {2}demo\/wt2\/app-tests {2}10 cpu/);
  assert.match(
    human.stdout,
    /Waiting:\n {2}1\. exec \(pid 4243\) {2}8 cpu, 1 GiB\n {2}2\. demo\/wt1\/app-tests {2}10 cpu/,
  );
  assert.doesNotMatch(human.stdout, /SECRET|private|worker\.mjs|bun test|team\//);

  const json = devkit(root, env, "capacity", "status", "--json");
  assertStatus(json, 0);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), {
    budget: 14,
    holders: [
      { kind: "foreign", type: "daemon", cpu: 2, memory: 0 },
      {
        kind: "own",
        project: "demo",
        checkout: "wt2",
        phase: "app-tests",
        id: ID,
        cpu: 10,
        memory: 0,
      },
    ],
    queue: [
      { kind: "foreign", type: "exec", pid: 4243, cpu: 8, memory: 1073741824, position: 1 },
      {
        kind: "own",
        project: "demo",
        checkout: "wt1",
        phase: "app-tests",
        id: OTHER_ID,
        cpu: 10,
        memory: 0,
        position: 2,
      },
    ],
  });
  assert.doesNotMatch(json.stdout, /SECRET|private|worker\.mjs|bun test|team\//);
  assert.equal(
    readFileSync(join(root, "pitchfork.log"), "utf8"),
    "resources --json\nresources --json\n",
  );
});

it("refuses without a usable Pitchfork, supervisor or positive CPU budget", () => {
  {
    const { root } = repo();
    const env = { ...isolatedEnv(root), HOME: root, XDG_STATE_HOME: root, PATH: root };
    const result = devkit(root, env, "capacity", "status");
    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Pitchfork not found on PATH/);
    assert.match(result.stderr, /No capacity reservation was made/);
  }
  {
    const { root, env } = repo();
    pitchfork(root, "", {
      exit: 2,
      stderr:
        "noise-1\nnoise-2\nnoise-3\nnoise-4\nerror: unexpected argument\nUsage: pitchfork resources",
    });
    const result = devkit(root, env, "capacity", "status");
    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Pitchfork/);
    assert.match(result.stderr, /supervisor/);
    assert.match(result.stderr, /No capacity reservation was made/);
    assert.doesNotMatch(result.stderr, /Usage: pitchfork resources/);
    assert.doesNotMatch(result.stderr, /noise-1/);
    assert.equal(readFileSync(join(root, "pitchfork.log"), "utf8"), "resources --json\n");
  }
  {
    const { root, env } = repo();
    pitchfork(root, "not json");
    const result = devkit(root, env, "capacity", "status");
    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Pitchfork.*resource snapshot/i);
    assert.match(result.stderr, /No capacity reservation was made/);
  }
  for (const snapshot of [
    { budget: {}, granted: [], queued: [], private: "SECRET" },
    resources({ cpu: null }),
    resources({ cpu: 0 }),
    resources({ cpu: -1 }),
    { budget: { cpu: 14 }, used: { cpu: 0, memory: 0 }, granted: "none", queued: [] },
    resources({ queued: [reservation(1, { Unknown: {} }, 4)] }),
  ]) {
    const { root, env } = repo();
    pitchfork(root, snapshot);
    const result = devkit(root, env, "capacity", "status");
    assertStatus(result, 1);
    assert.equal(result.stdout, "");
    if (snapshot.budget.cpu !== 14) {
      assert.match(result.stderr, /positive CPU budget/);
      assert.match(result.stderr, /devkit capacity status.*same environment.*normal shell/);
      assert.match(
        result.stderr,
        /HOME.*Pitchfork state directory.*can select a different supervisor/,
      );
      assert.doesNotMatch(result.stderr, /SECRET/);
      assert.ok(!result.stderr.includes(root));
      assert.match(result.stderr, /settings\.supervisor\.resources\.cpu/);
    } else {
      assert.match(result.stderr, /invalid resource snapshot/i);
    }
    assert.match(result.stderr, /No capacity reservation was made/);
    assert.equal(readFileSync(join(root, "pitchfork.log"), "utf8"), "resources --json\n");
  }
});
