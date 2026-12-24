// Logging: one JSON object per line on stdout (warnings and errors on stderr). LOG_LEVEL: debug, info, warn or error.
import { format as formatArgs } from "node:util";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const want = LEVELS[String(process.env.LOG_LEVEL || "info").toLowerCase()] || LEVELS.info;

function plain(v) {
  if (v instanceof Error) return { message: v.message, stack: v.stack };
  return v;
}

function write(level, msg, fields) {
  if (LEVELS[level] < want) return;
  const line = { level, msg: String(msg) };
  if (fields && typeof fields === "object") {
    for (const [k, v] of Object.entries(fields)) {
      if (k === "level" || k === "msg") continue;
      line[k === "err" ? "err" : k] = plain(v);
    }
    if (line.err && typeof line.err === "object") { line.stack = line.err.stack; line.err = line.err.message; }
  }
  let text;
  try { text = JSON.stringify(line); } catch { text = JSON.stringify({ level, msg: String(msg), note: "fields were not serialisable" }); }
  (level === "warn" || level === "error" ? process.stderr : process.stdout).write(text + "\n");
}

// log.info("board created", { event: "board.created", req_id, user, dur_ms }); fields are flat and never hold personal data.
export const log = {
  debug: (msg, fields) => write("debug", msg, fields),
  info: (msg, fields) => write("info", msg, fields),
  warn: (msg, fields) => write("warn", msg, fields),
  error: (msg, fields) => write("error", msg, fields),
};

// Existing console calls become JSON lines too (the arguments are formatted like console does): console.error(err) is one
// "error" line whose msg holds the stack. New code calls log.* with an event and fields instead.
const fmt = (a) => formatArgs(...a);
console.debug = (...a) => write("debug", fmt(a));
console.log = (...a) => write("info", fmt(a));
console.info = (...a) => write("info", fmt(a));
console.warn = (...a) => write("warn", fmt(a));
console.error = (...a) => write("error", fmt(a));

process.on("uncaughtException", (err) => { write("error", "uncaught exception", { event: "process.crashed", err }); process.exit(1); });
