import { readFileSync } from "node:fs";
import postgres from "postgres";

const file = process.argv[2];
if (!file) { console.error("usage: apply.mjs <migration.sql>"); process.exit(2); }
const text = readFileSync(file, "utf8");
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
try {
  await sql.unsafe(text);
  console.log("ลงแล้ว:", file);
} catch (e) {
  console.error("ลงไม่สำเร็จ:", e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
