/**
 * One line per event: `2026-12-03T10:00:00.000Z info  join room=public conn=p3k players=3`. Easy to read in a
 * terminal and to grep.
 */
export type LogLevel = 'info' | 'warn' | 'error';
export type Logger = (level: LogLevel, event: string, fields?: Record<string, unknown>) => void;

export function formatLog(level: LogLevel, event: string, fields: Record<string, unknown> = {}): string {
  let line = `${new Date().toISOString()} ${level.padEnd(5)} ${event}`;
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    line += ` ${k}=${/[\s"=]/.test(s) ? JSON.stringify(s) : s}`;
  }
  return line;
}

/** Logs to stdout (info) and stderr (warn, error). */
export const consoleLogger: Logger = (level, event, fields) => {
  const line = formatLog(level, event, fields);
  if (level === 'info') console.log(line);
  else console.error(line);
};

export const silentLogger: Logger = () => {};
