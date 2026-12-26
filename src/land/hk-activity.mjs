const MAX_EVENT = 1024 * 1024;

// Only trust a single, contiguous hk v1 lifecycle on stdout. In particular,
// never look for step names in a wrapper's output or in diagnostic text.
export function hkActivity(check) {
  const command = check
    .join(" ")
    .trim()
    .replace(/[ \t]+/g, " ");
  if (
    !/^(?:mise exec -- )?hk check(?: [a-zA-Z0-9_./=-]+)*$/.test(command) ||
    !/ --format[ =]jsonl(?: |$)/.test(command)
  )
    return;

  let pending = "";
  let sequence = 0;
  let valid = true;
  let completed = false;
  const planned = new Set();
  const active = new Map();

  function accept({ schema_version, event, sequence: index, data }) {
    if (completed || schema_version !== 1 || index !== sequence++) return false;
    if (index === 0) return event === "run_started" && data.hook === "check";
    if (index === 1) {
      if (event !== "run_planned" || !Array.isArray(data.steps) || data.steps.length > 256)
        return false;
      for (const { name } of data.steps) {
        if (
          typeof name !== "string" ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/.test(name) ||
          planned.has(name)
        )
          return false;
        planned.add(name);
      }
      return true;
    }
    if (event === "run_completed") {
      completed = true;
      return active.size === 0;
    }
    const { name, status } = data;
    if (event === "step_started" && status === "running" && planned.delete(name)) {
      active.set(name, performance.now());
      return true;
    }
    return (
      event === "step_completed" &&
      ["passed", "failed", "cancelled", "skipped"].includes(status) &&
      (active.delete(name) ||
        ((status === "failed" || status === "cancelled") && planned.delete(name)))
    );
  }

  return {
    write(chunk) {
      if (!valid) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      try {
        valid =
          pending.length <= MAX_EVENT &&
          lines.every((line) => line.length <= MAX_EVENT && accept(JSON.parse(line)));
      } catch {
        valid = false;
      }
      if (!valid) pending = "";
    },
    snapshot(now) {
      if (!valid || pending || sequence < 2) return null;
      return Array.from(active, ([name, start]) => ({ name, elapsedMs: Math.round(now - start) }));
    },
  };
}
