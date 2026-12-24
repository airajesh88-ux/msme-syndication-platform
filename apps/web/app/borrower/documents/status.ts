type Row = { done: boolean; doc: { reviewStatus: string } | null; current: { scanStatus: string } | null };

export function docStatus(r: Row): { label: string; tone: "slate" | "green" | "amber" | "red" | "blue" } {
  if (!r.current) return { label: "not uploaded", tone: "slate" };
  if (r.current.scanStatus === "pending") return { label: "being scanned", tone: "blue" };
  if (r.current.scanStatus !== "clean") return { label: "failed the virus scan", tone: "red" };
  if (r.doc?.reviewStatus === "accepted") return { label: "accepted", tone: "green" };
  if (r.doc?.reviewStatus === "rejected") return { label: "please upload again", tone: "red" };
  return { label: "waiting for review", tone: "amber" };
}
