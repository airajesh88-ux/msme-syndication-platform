import { bigint, integer, timestamp, uuid } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

/** Standard columns for business tables (SPEC 7). */
export const id = () => uuid("id").primaryKey().$defaultFn(() => uuidv7());
export const auditColumns = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid("created_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
  version: integer("version").notNull().default(1),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});
/** Money is always integer paise. */
export const paise = (name: string) => bigint(name, { mode: "bigint" });
