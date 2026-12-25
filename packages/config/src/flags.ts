/** Feature flags known to the code. Values live in the feature_flags table (admin console). */
export const FEATURE_FLAGS = {
  "auth.passkeys": "Allow passkey sign-in and enrolment",
  "auth.staff_sso": "Show the staff single sign-on button",
  "auth.borrower_otp": "Borrower one-time code sign-in",
  "auth.self_signup": "Let borrowers, lenders and referral partners create an account and profile themselves (staff approve each one)",
  "admin.ip_allowlist": "Enforce the admin IP allowlist",
  "integrations.live_adapters": "Use live vendor adapters instead of mocks",
} as const;
export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;
