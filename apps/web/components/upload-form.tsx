"use client";
import { useActionState } from "react";
import type { ActionResult } from "@/lib/actions";
import { Alert, btnSecondaryCls, inputCls } from "./ui";

/** File upload bound to a server action. */
export function UploadForm({ action, hidden, label }: { action: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult>; hidden: Record<string, string>; label: string }) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx" aria-label={label} className={`${inputCls} w-72`} />
      <button className={btnSecondaryCls} disabled={pending}>{pending ? "Uploading…" : label}</button>
      {state && !state.ok && <Alert tone="error">{state.error}</Alert>}
      {state && state.ok && state.message && <Alert tone="success">{state.message}</Alert>}
    </form>
  );
}
