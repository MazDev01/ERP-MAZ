/*
 * ที่อยู่และกุญแจของสแตกในเครื่อง — อ่านจาก `supabase status` ตอนรัน
 *
 * ไม่ฝังกุญแจไว้ในไฟล์ แม้จะเป็นกุญแจของสแตกทดสอบก็ตาม
 * และปฏิเสธทันทีถ้าปลายทางไม่ใช่เครื่องตัวเอง — ชุดทดสอบพวกนี้เขียนข้อมูลจริง
 */
import { execFileSync } from "node:child_process";

export function localStack() {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "env"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) env[m[1]] = m[2];
  }
  const api = env.API_URL ?? "";
  const db = env.DB_URL ?? "";
  const local = (u) => /^(https?:\/\/)?(127\.0\.0\.1|localhost)/.test(u.replace(/^postgres(ql)?:\/\/[^@]*@/, ""));
  if (!api || !db || !local(api) || !local(db)) {
    console.error("ชุดทดสอบนี้รันได้เฉพาะสแตกในเครื่อง — ไม่เจอหรือปลายทางไม่ใช่ 127.0.0.1");
    process.exit(2);
  }
  return { api, db, anon: env.ANON_KEY, service: env.SERVICE_ROLE_KEY };
}
