import { revalidatePath } from "next/cache";
import { listOwnSessions, revokeOwnSession } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { runAction, str } from "@/lib/actions";
import { requireSession } from "@/lib/session";
import { AppShell } from "@/components/app-shell";
import { myPhoneLast4 } from "@msme/auth";
import { TotpSetup } from "./totp-setup";
import { confirmPhoneCode, dropPhone, sendPhoneCode } from "./phone-actions";

async function revoke(_: unknown, fd: FormData) {
  "use server";
  const r = await runAction((ctx) => revokeOwnSession(ctx, str(fd, "id")), "Session signed out");
  revalidatePath("/security");
  return r;
}

export default async function SecurityPage() {
  const s = await requireSession();
  const sessions = await listOwnSessions(s.ctx);
  const phoneLast4 = await myPhoneLast4(s.user.id);
  return (
    <AppShell s={s}>
      <h1>Your account security</h1>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card title="Second factor">
          <p className="text-sm">
            Authenticator app: {s.user.twoFactorEnabled ? <Badge tone="green">On</Badge> : <Badge tone="amber">Off</Badge>} · Passkey:{" "}
            {s.user.hasPasskey ? <Badge tone="green">Added</Badge> : <Badge>None</Badge>}
          </p>
          {!s.user.twoFactorEnabled && <div className="mt-3"><TotpSetup /></div>}
        </Card>
        <Card title="Mobile number for sign-in codes">
          {phoneLast4 ? (
            <div className="space-y-3 text-sm">
              <p>You can sign in with a code texted to the number ending <strong>{phoneLast4}</strong>.</p>
              <ActionForm action={dropPhone} submit="Remove this number" submitClassName={btnSecondaryCls} confirm="Remove this mobile number from your account?" />
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p>Add an Indian mobile number to sign in with a code sent by SMS. We text a code to confirm the number first.</p>
              <ActionForm action={sendPhoneCode} submit="Text me a code">
                <input name="phone" type="tel" inputMode="tel" required placeholder="98765 43210" aria-label="Mobile number" className="w-full rounded border px-3 py-2" />
              </ActionForm>
              <ActionForm action={confirmPhoneCode} submit="Confirm the number" submitClassName={btnSecondaryCls}>
                <input name="code" inputMode="numeric" autoComplete="one-time-code" required placeholder="6-digit code" aria-label="Code from the SMS" className="w-full rounded border px-3 py-2" />
              </ActionForm>
            </div>
          )}
        </Card>
        <Card title="Active sessions">
          <table>
            <thead><tr><th>Started</th><th>Last active</th><th>Device</th><th /></tr></thead>
            <tbody>
              {sessions.map((x) => (
                <tr key={x.id}>
                  <td>{fmtDate(x.createdAt)}</td>
                  <td>{fmtDate(x.updatedAt)}{x.id === s.sessionId && <> <Badge tone="blue">This device</Badge></>}</td>
                  <td className="max-w-[10rem] truncate text-xs text-slate-500">{x.userAgent}</td>
                  <td>
                    {x.id !== s.sessionId && (
                      <ActionForm action={revoke} submit="Sign out" submitClassName={btnSecondaryCls}>
                        <input type="hidden" name="id" value={x.id} />
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </AppShell>
  );
}
