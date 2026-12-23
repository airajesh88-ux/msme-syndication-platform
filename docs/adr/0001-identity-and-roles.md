# ADR 0001: Identity in Better Auth, organisations and roles in platform tables

Status: accepted (23 Dec 2026)

Better Auth owns users, credentials, sessions, second factors, passkeys and one-time codes, all stored in our Postgres. Organisations, memberships, roles and the permission matrix live in platform tables (`organizations`, `memberships`, `roles`, `role_permissions`) owned by `packages/authz` and `packages/core`.

Why: every privileged role assignment, role-matrix change and configuration change must pass maker and checker, segregation of duties and step-up. Better Auth's organization plugin exposes endpoints that add members and change roles directly, so it is not enabled. Self sign-up is disabled; accounts are created only when an invitation is accepted.

Consequences: the policy engine reads memberships from our tables; Postgres row-level security uses the same tables; moving to another identity library only touches `packages/auth`.
