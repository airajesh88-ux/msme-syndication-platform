"use client";
import { useActionState, useEffect, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { Alert, btnCls, inputCls } from "@/components/ui";

/** Field visit report: captures the device's location when the browser allows it. Mobile-friendly. */
export function VisitForm({ action, dealId, checklist }: { action: (p: ActionResult | null, fd: FormData) => Promise<ActionResult>; dealId: string; checklist: Record<string, string> }) {
  const [state, formAction, pending] = useActionState(action, null);
  const [loc, setLoc] = useState<{ lat: string; lon: string; note: string }>({ lat: "", lon: "", note: "Finding your location…" });
  useEffect(() => {
    if (!("geolocation" in navigator)) return setLoc((l) => ({ ...l, note: "This browser cannot share a location" }));
    navigator.geolocation.getCurrentPosition(
      (p) => setLoc({ lat: p.coords.latitude.toFixed(6), lon: p.coords.longitude.toFixed(6), note: `Location captured (±${Math.round(p.coords.accuracy)} m)` }),
      () => setLoc((l) => ({ ...l, note: "Location not shared; the visit is saved without it" })),
      { timeout: 8000 },
    );
  }, []);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="dealId" value={dealId} />
      <input type="hidden" name="latitude" value={loc.lat} />
      <input type="hidden" name="longitude" value={loc.lon} />
      <p className="text-xs text-slate-500">{loc.note}</p>
      <label className="block text-sm">Date of visit<input type="date" name="visitedOn" required defaultValue={new Date().toISOString().slice(0, 10)} className={inputCls} /></label>
      <div className="grid gap-2 sm:grid-cols-2">
        {Object.entries(checklist).map(([k, label]) => (
          <label key={k} className="text-sm">{label}
            <select name={`v_${k}`} defaultValue="yes" className={inputCls}><option value="yes">Yes</option><option value="no">No</option><option value="na">Not checked</option></select>
          </label>
        ))}
      </div>
      <label className="block text-sm">What you saw<textarea name="observations" required minLength={10} rows={4} className={inputCls} /></label>
      <label className="block text-sm">Photos (up to 6)<input type="file" name="photos" accept="image/png,image/jpeg" capture="environment" multiple className={inputCls} /></label>
      <button className={btnCls} disabled={pending}>{pending ? "Saving…" : "Save visit report"}</button>
      {state && !state.ok && <Alert tone="error">{state.error}</Alert>}
      {state && state.ok && state.message && <Alert tone="success">{state.message}</Alert>}
    </form>
  );
}
