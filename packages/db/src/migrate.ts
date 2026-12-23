import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "./client";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations() {
  await migrate(getDb(), { migrationsFolder: path.join(here, "../migrations") });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => {
      console.log(JSON.stringify({ level: "info", msg: "migrations applied" }));
      return closeDb();
    })
    .catch(async (err) => {
      console.error(err);
      await closeDb();
      process.exit(1);
    });
}
