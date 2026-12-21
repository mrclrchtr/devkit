import { stripVTControlCharacters } from "node:util";

// Only whole hk status lines count. In particular, ignore the files header,
// child command output and the second "✗ name – ERROR" failure summary.
const marker =
  /^(?<prefix>(?:[\w./:@-]+(?: [\w./:@-]+)* – )*)(?<symbol>[❯✔✗]) (?<name>[\w./:@-]+(?: [\w./:@-]+)*)$/u;

export function analyzeHk(log) {
  const pending = new Map();
  const failures = new Map();
  const summaries = new Set();
  let ambiguous = false;
  /** @type {{ check: string, at: string | null, outcome: string } | null} */
  let lastCompleted = null;
  let unmatchedEnds = 0;
  for (const raw of log.split("\n")) {
    const line = stripVTControlCharacters(raw).trim();
    const timestamp = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/.exec(line)?.[0];
    const text = line.slice(timestamp?.length ?? 0);
    // hk replays arbitrary child output after a failed check. Only suppress
    // that invocation's prefix: parallel checks outside it can still finish.
    const header = /^(.*) std(?:err|out):$/.exec(text);
    if (header && failures.has(header[1])) summaries.add(failures.get(header[1]));
    const match = marker.exec(text);
    if (!match?.groups) continue;
    const { prefix, name, symbol } = match.groups;
    if (name.startsWith("files - Fetching")) continue;
    const check = prefix + name;
    if (summaries.size && [...summaries].some((parent) => prefix.startsWith(parent))) {
      ambiguous = true;
      // A parallel check that started before the replay can still finish.
      if (symbol === "❯" || !pending.has(check)) continue;
    }
    if (symbol === "✗") failures.set(check, prefix);
    const at = timestamp?.trim() ?? null;
    if (symbol === "❯") {
      const entry = pending.get(check) ?? { check, count: 0, startedAt: at };
      // Concurrent starts with the same label cannot be paired by timestamp.
      if (entry.count++) entry.startedAt = null;
      pending.set(check, entry);
      continue;
    }
    lastCompleted = { check, at, outcome: symbol === "✔" ? "success" : "failure" };
    const entry = pending.get(check);
    if (!entry) unmatchedEnds++;
    else if (--entry.count === 0) pending.delete(check);
  }
  return {
    status:
      !lastCompleted && !pending.size
        ? "no-markers"
        : unmatchedEnds || ambiguous
          ? "incomplete"
          : "observed",
    lastCompleted,
    unmatchedEnds,
    open: Array.from(pending.values()).slice(0, 20),
    omitted: Math.max(0, pending.size - 20),
  };
}
