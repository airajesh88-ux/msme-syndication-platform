export function stateTone(state: string): "slate" | "green" | "amber" | "red" | "blue" {
  if (["declined", "withdrawn", "dropped_by_lenders"].includes(state)) return "red";
  if (["disbursed", "monitoring", "closed"].includes(state)) return "green";
  if (["in_approval", "renewal_due"].includes(state)) return "amber";
  return "blue";
}
