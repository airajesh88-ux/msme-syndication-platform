import { redirect } from "next/navigation";
import { homeFor, requireSession } from "@/lib/session";

export default async function Home() {
  const s = await requireSession();
  redirect(homeFor(s.principal.activeOrgType));
}
