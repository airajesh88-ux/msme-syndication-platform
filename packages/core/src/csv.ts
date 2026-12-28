/**
 * One CSV cell, quoted, with spreadsheet formula injection neutralised: a value that starts with
 * = + - @ or a tab or carriage return is prefixed with ' so Excel and Sheets show it as text.
 * Use this for every CSV the app writes, because names and other text come from users.
 */
export function csvCell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}
