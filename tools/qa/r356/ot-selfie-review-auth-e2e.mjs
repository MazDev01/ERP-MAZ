/*
 * QA รอบ 356 · ot_selfie_review() ต้องเปิดให้เฉพาะผู้อนุมัติของใบนั้น (หรือ ceo/hr)
 *   - ผู้ถือบทบาทผู้อนุมัติของใบ → เห็นคิว+รูป
 *   - พนักงานทั่วไปที่ไม่ใช่ผู้อนุมัติ/ไม่ใช่ ceo/hr → ไม่เห็นอะไรเลย
 * ทุกอย่างในทรานแซกชันเดียว จบด้วย rollback
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });

const FILE = readFileSync("supabase/migrations/20261216160000_round356_ot_selfie_review.sql", "utf8");
const START = FILE.indexOf("create or replace function public.ot_selfie_review");
const DEF = FILE.slice(START, FILE.indexOf("$function$;", START) + "$function$;".length);

let pass = 0,
  fail = 0;
const check = (name, ok, got, want) => {
  if (ok) {
    pass++;
    console.log("ผ่าน " + name);
  } else {
    fail++;
    console.log(`ไม่ผ่าน ${name} — ได้ ${JSON.stringify(got)} ควรเป็น ${want}`);
  }
};

try {
  await sql.begin(async (tx) => {
    await tx.unsafe(DEF);

    /* บัญชี A = ผู้อนุมัติ (ใช้บทบาทแรกของเขาเป็น approver_role ของใบ) */
    const [a] = await tx`
      select ua.user_id, ua.employee_id, ua.roles
      from public.user_accounts ua
      join public.employees e on e.id = ua.employee_id
      where ua.status = 'active' and e.status = 'active'
        and array_length(ua.roles, 1) >= 1
        and not ('ceo' = any(ua.roles)) and not ('hr' = any(ua.roles))
      limit 1`;
    if (!a) {
      console.log("ข้าม: ไม่มีบัญชีที่มีบทบาทและไม่ใช่ ceo/hr");
      throw new Error("rollback");
    }
    const approverRole = a.roles[0];

    /* บัญชี B = ไม่ใช่ผู้อนุมัติของใบนี้ และไม่ใช่ ceo/hr */
    const [b] = await tx`
      select ua.user_id
      from public.user_accounts ua
      join public.employees e on e.id = ua.employee_id
      where ua.status = 'active' and e.status = 'active'
        and ua.user_id <> ${a.user_id}
        and not (${approverRole} = any(ua.roles))
        and not ('ceo' = any(ua.roles)) and not ('hr' = any(ua.roles))
      limit 1`;

    /* ใบโอทีทดสอบ + คิว + รูปหนึ่งใบ (ปิดทริกเกอร์สายอนุมัติ) */
    await tx`alter table public.ot_requests disable trigger user`;
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const [ot] = await tx`
      insert into public.ot_requests (no, employee_id, work_date, start_min, end_min, hours, reason, status, place, approver_role)
      values ('OT-R356-1', ${a.employee_id}, ${today}, 1080, 1200, 2, 'ทดสอบ', 'approved', 'site', ${approverRole})
      returning id`;
    const [p0] = await tx`
      insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at, status)
      values (${ot.id}, 0, 'start', now() - make_interval(mins => 5), now() + make_interval(mins => 5), 'done')
      returning id`;
    await tx`
      insert into public.ot_selfie_shots (prompt_id, ot_id, employee_id, taken_at, lat, lng, acc, dist_m, geo_status, device, image_path)
      values (${p0.id}, ${ot.id}, ${a.employee_id}, now(), 13.7, 100.5, 12, 0, 'ok', 'mobile', 'x/y/z.jpg')`;

    /* สวมบทบาทผู้อนุมัติ A → เห็นคิว */
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: a.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const [{ nApprover }] = await tx`select count(*)::int as "nApprover" from public.ot_selfie_review(${ot.id})`;
    await tx`reset role`;

    let nOther = null;
    if (b) {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: b.user_id, role: "authenticated" })}, true)`;
      await tx`set local role authenticated`;
      [{ nOther }] = await tx`select count(*)::int as "nOther" from public.ot_selfie_review(${ot.id})`;
      await tx`reset role`;
    }
    await tx`select set_config('request.jwt.claims', '', true)`;

    check("ผู้อนุมัติของใบเห็นคิว+รูป", nApprover >= 1, nApprover, ">= 1");
    if (b) check("พนักงานที่ไม่ใช่ผู้อนุมัติ/ceo/hr ไม่เห็นอะไร", nOther === 0, nOther, "0");
    else console.log("ข้าม: ไม่มีบัญชีที่ไม่ใช่ผู้อนุมัติไว้เทียบ");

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
