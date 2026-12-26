import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/.next/**", "**/dist/**", "**/migrations/**", "**/next-env.d.ts"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@vercel/blob", message: "Use StorageAdapter (SPEC 2.1)" },
            { name: "@vercel/kv", message: "Use KvAdapter (SPEC 2.1)" },
            // The owner connection skips row-level security. Business code goes through withTenant().
            { name: "@msme/db", importNames: ["getDb", "getPool"], message: "getDb() and getPool() skip row-level security; use withTenant() (SPEC 5.1)" },
          ],
        },
      ],
    },
  },
  // Vendor SDKs live in the adapters package only.
  { files: ["packages/adapters/**"], rules: { "no-restricted-imports": "off" } },
  // The owner connection is for the identity library, migrations, seed and operator scripts, tests and the health probe.
  {
    files: ["packages/db/**", "packages/auth/src/auth.ts", "packages/auth/src/phone.ts", "packages/auth/scripts/**", "packages/*/test/**", "apps/web/app/api/health/route.ts", "scripts/**"],
    rules: { "no-restricted-imports": ["error", { paths: [{ name: "@vercel/blob", message: "Use StorageAdapter (SPEC 2.1)" }, { name: "@vercel/kv", message: "Use KvAdapter (SPEC 2.1)" }] }] },
  },
);
