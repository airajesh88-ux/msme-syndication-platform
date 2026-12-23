"use client";
import { usePathname } from "next/navigation";
import { useActionState } from "react";
import type { ActionResult } from "@/lib/actions";
import { Alert, btnCls } from "./ui";

/** A form bound to a server action; shows the result and offers step-up when needed. */
export function ActionForm({
  action,
  children,
  submit,
  className,
  submitClassName,
  confirm,
}: {
  action: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult>;
  children?: React.ReactNode;
  submit: string;
  className?: string;
  submitClassName?: string;
  confirm?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const path = usePathname();
  return (
    <form
      action={formAction}
      className={className ?? "space-y-3"}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {children}
      <button type="submit" disabled={pending} className={submitClassName ?? btnCls}>
        {pending ? "Working…" : submit}
      </button>
      {state && !state.ok && (
        <Alert tone="error">
          {state.error}{" "}
          {state.stepUp && (
            <a className="font-medium underline" href={`/step-up?next=${encodeURIComponent(path)}`}>
              Confirm with your second factor
            </a>
          )}
        </Alert>
      )}
      {state && state.ok && state.message && <Alert tone="success">{state.message}</Alert>}
    </form>
  );
}
