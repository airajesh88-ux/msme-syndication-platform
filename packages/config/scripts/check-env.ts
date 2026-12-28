/**
 * Runs in the production build before anything touches the database: the same checks the app runs
 * when it starts, plus the ones only production needs. A mistake then stops the build (the previous
 * deployment keeps serving) instead of breaking the live site on its next start.
 */
import { loadEnv } from "../src/env";

const problems: string[] = [];
try {
  loadEnv();
} catch (e) {
  problems.push(e instanceof Error ? e.message : String(e));
}
if (process.env.VERCEL_ENV === "production") {
  if (process.env.APP_ENV !== "production-poc") problems.push("APP_ENV must be production-poc in production (it turns on the production checks).");
  if (!process.env.BETTER_AUTH_URL) problems.push("BETTER_AUTH_URL must be set to the site's address (sign-in and emailed links use it).");
}
if (problems.length) {
  console.error(`Build stopped: the environment settings have a problem.\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("Environment settings checked.");
