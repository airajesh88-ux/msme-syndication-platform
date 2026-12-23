import { kriDashboard } from "@msme/core";
import { Badge, Card, fmtDate } from "@/components/ui";
import { requireSection } from "@/lib/admin-sections";

const tone = { green: "green", amber: "amber", red: "red" } as const;

export default async function KrisPage() {
  const s = await requireSection("kris");
  const { live, history } = await kriDashboard(s.ctx);
  return (
    <>
      <h1>Key risk indicators</h1>
      <p className="text-sm text-slate-600">Measured now from live data. A daily reading is stored, and a red reading raises an exception. Thresholds are in Configuration (controls.kri_thresholds) and change through maker and checker.</p>
      <div className="grid gap-3 md:grid-cols-4">
        {live.map((k) => {
          const pts = history.find((h) => h.key === k.key)?.points ?? [];
          const last = pts.at(-1);
          return (
            <Card key={k.key}>
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-medium">{k.label}</div>
                <Badge tone={tone[k.rag]}>{k.rag}</Badge>
              </div>
              <div className="mt-1 text-3xl font-semibold" data-testid={`kri-${k.key}`}>{k.value}</div>
              <div className="text-xs text-slate-500">{k.note}</div>
              {k.thresholds && <div className="text-xs text-slate-500">Amber from {k.thresholds.amber}, red from {k.thresholds.red}</div>}
              <div className="text-xs text-slate-500">{last ? `Last stored ${fmtDate(last.at)}: ${last.value}` : "No stored reading yet"}</div>
            </Card>
          );
        })}
      </div>
    </>
  );
}
