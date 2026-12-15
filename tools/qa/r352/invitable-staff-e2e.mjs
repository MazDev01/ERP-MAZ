/*
 * QA รอบ 352 · PRS-P02 — invitable_staff() ต้องให้บัญชีทีมก่อนการขายเห็นรายชื่อพนักงานที่ยังทำงานอยู่ทั้งหมด
 * ทั้งที่อ่านตาราง employees ตรง ๆ เห็นแค่แถวตัวเอง · ทุกอย่างในทรานแซกชันเดียว จบด้วย rollback
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });

const FILE = readFileSync("supabase/migrations/20261215170001_round352_invitable_staff.sql", "utf8");
const START = FILE.indexOf("create or replace function public.invitable_staff");
const DEF = FILE.slice(START, FILE.indexOf("$$;", START) + 3);

let pass = 0,
  fail = 0;
const check = (name, ok, got, want) => {
  if (ok) {
    pass++;
    console.log("ผ่าน " + name);
  } else {
    fail++;
    console.log(`ไม่ผ่าน ${name} — ได้ ${got} ควรเป็น ${want}`);
  }
};

try {
  await sql.begin(async (tx) => {
    await tx.unsafe(DEF);

    const [ps] = await tx`
      select ua.user_id, ua.employee_id
      from public.user_accounts ua
      join public.employees e on e.id = ua.employee_id
      where 'ps' = any(ua.roles) and ua.status = 'active' and e.status = 'active'
      limit 1`;
    if (!ps) {
      console.log("ข้าม: ไม่มีบัญชีทีมก่อนการขาย (ps) ที่ยังทำงานอยู่ในฐานข้อมูล");
      throw new Error("rollback");
    }

    const [{ total }] = await tx`select count(*)::int as total from public.employees where status = 'active'`;

    /* สวมบทบาทบัญชีทีมก่อนการขาย */
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ps.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;

    const [{ direct }] = await tx`select count(*)::int as direct from public.employees`;
    const [{ roster }] = await tx`select count(*)::int as roster from public.invitable_staff()`;
    const [me] = await tx`select name, pos_key from public.invitable_staff() where id = ${ps.employee_id}`;

    await tx`reset role`;
    await tx`select set_config('request.jwt.claims', '', true)`;

    check("อ่านตาราง employees ตรง ๆ เห็นแค่แถวตัวเอง", direct <= 1, direct, "≤ 1");
    check("invitable_staff เห็นพนักงานที่ทำงานอยู่ทั้งหมด", roster === total && total > 1, `${roster}/${total}`, "เท่ากันและ > 1");
    check("invitable_staff เห็นมากกว่าอ่านตรง", roster > direct, `${roster} vs ${direct}`, "roster > direct");
    check("มีชื่อจริง (ไม่ว่าง) ติดมากับรายการ", Boolean(me?.name), me?.name, "ชื่อไม่ว่าง");

    throw new Error("rollback");
  });
} catch (e) {
  if (e.message !== "rollback") {
    console.error("ทรานแซกชันผิดพลาด:", e.message);
    fail++;
  }
} finally {
  await sql.end();
}

console.log(`\nสรุป: ผ่าน ${pass} · ไม่ผ่าน ${fail}`);
if (fail > 0) process.exitCode = 1;
else console.log("ผ่านทุกข้อ");
