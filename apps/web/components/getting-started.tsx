import Link from "next/link";
import { Card } from "./ui";

export type Step = { label: string; done: boolean; href?: string; hint?: string };

/** A short, ordered checklist with the next step highlighted and linked. */
export function GettingStarted({ steps, title = "Getting started" }: { steps: Step[]; title?: string }) {
  const next = steps.find((x) => !x.done);
  const done = steps.filter((x) => x.done).length;
  return (
    <Card title={title} actions={<span className="text-xs text-slate-500">{done} of {steps.length} done</span>}>
      <div className="mb-3 h-2 rounded bg-slate-100" aria-hidden><div className="h-2 rounded bg-blue-600" style={{ width: `${(done / Math.max(steps.length, 1)) * 100}%` }} /></div>
      <ol className="space-y-2 text-sm">
        {steps.map((x) => (
          <li key={x.label} className={x === next ? "font-medium text-blue-900" : x.done ? "text-slate-500" : ""}>
            <span aria-hidden>{x.done ? "✓" : "○"}</span>{" "}
            {x.href && !x.done ? <Link href={x.href} className="underline">{x.label}</Link> : x.label}
            {x === next && x.hint && <span className="block pl-5 text-xs font-normal text-slate-600">{x.hint}</span>}
          </li>
        ))}
      </ol>
      {!next && <p className="mt-3 text-sm text-green-800">All done. We will let you know when there is something new for you.</p>}
    </Card>
  );
}
