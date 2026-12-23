"use client";
import { passkeyClient } from "@better-auth/passkey/client";
import { emailOTPClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  plugins: [twoFactorClient(), passkeyClient(), emailOTPClient()],
});

/** Starts staff single sign-on (OIDC) through the generic OAuth plugin. */
export async function startStaffSso(providerId: string) {
  const res = await fetch("/api/auth/sign-in/oauth2", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId, callbackURL: "/" }) });
  const body = (await res.json()) as { url?: string };
  if (body.url) window.location.href = body.url;
}
