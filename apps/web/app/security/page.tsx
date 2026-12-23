import { revalidatePath } from "next/cache";
import { listOwnSessions, revokeOwnSession } from "@msme/core";
import { ActionForm } from "@/components/action-form";
import { Badge, btnSecondaryCls, Card, fmtDate } from "@/components/ui";
import { runAction, str } from "@/lib/actions";
import { requireSession } from "@/lib/session";
import { AppShell } from "@/components/app-shell";
import { TotpSetup } from "./totp-setup";

async function revoke(_: unknown, fd: FormData) {
  "use server";
  const r = await runAction((ctx) => revokeOwnSession(ctx, str(fd, "id")), "Session signed out");
  revalidatePath("/security");
  return r;
}

export default async function SecurityPage() {
  const s = await requireSession();
  const sessions = await listOwnSessions(s.ctx);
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
