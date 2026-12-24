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
        { paths: [{ name: "@vercel/blob", message: "Use StorageAdapter (SPEC 2.1)" }, { name: "@vercel/kv", message: "Use KvAdapter (SPEC 2.1)" }] },
      ],
    },
  },
  // Vendor SDKs live in the adapters package only.
  { files: ["packages/adapters/**"], rules: { "no-restricted-imports": "off" } },
);
