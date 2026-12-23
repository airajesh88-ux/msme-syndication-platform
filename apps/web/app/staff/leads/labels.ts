export const LEAD_STATUS: Record<string, string> = { new: "New", contacted: "In discussion", qualified: "Qualified", converted: "Converted to a deal", rejected: "Closed" };

/** Sectors offered on forms; the credit policy's eligible list is checked at qualification. */
export const SECTORS = ["Auto components", "Castings and forgings", "Engineering", "Food processing", "Chemicals", "Pharmaceuticals", "Plastics and packaging", "Textiles", "Electronics", "Other manufacturing", "Trading", "Services"];

export function leadTone(status: string): "slate" | "green" | "amber" | "red" | "blue" {
  if (status === "qualified") return "green";
  if (status === "converted") return "blue";
  if (status === "rejected") return "red";
  if (status === "new") return "amber";
  return "slate";
}
