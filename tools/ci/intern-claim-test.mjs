#!/usr/bin/env node
/*
 * ยื่นใบเบิกต้องเคารพสิทธิ์ยื่นและสายอนุมัติชุดเดียวกับใบอื่น (รอบที่ 302 · #54)
 *
 *   node tools/ci/intern-claim-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * file_claim เป็น security definer จึงข้ามกติกาแถว — นักศึกษาฝึกงานยื่นเบิกได้ทั้งที่ไม่มีสิทธิ์
 * และหาผู้อนุมัติจากตำแหน่งตรง ๆ ข้าม approval_routes_pos ที่ route_of() ใช้
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, rpc, check }) => {
  const [{ month }] = await tx`select to_char(current_date, 'YYYY-MM') as month`;
  await tx`delete from public.expense_claims where month = ${month}`;
  const file = (user) => rpc(user, `file_claim('${month}', '', '[{"date":"${month}-01","km":10}]'::jsonb)`);
  const stamped = async (emp) =>
    (await tx`select approver_role from public.expense_claims where employee_id = ${emp} and month = ${month}`)[0]
      ?.approver_role ?? "ไม่มีใบ";

  check("นักศึกษาฝึกงานยื่นเบิก", await file(U.intern), "not_allowed");
  check("ไม่มีใบเบิกเกิดขึ้น", await stamped(E.intern), "ไม่มีใบ");

  check("พนักงานยื่นเบิกได้เหมือนเดิม", await file(U.website), "ok");
  check("สายตามตำแหน่ง", await stamped(E.website), "gm");

  /* สายที่ตั้งรายตำแหน่งงานต้องมีผลกับใบเบิกด้วย */
  await tx`insert into public.approval_routes_pos (kind, pos_key, approver_role) values ('expense', 'graphic', 'ceo')`;
  check("ตำแหน่งที่ตั้งสายของตัวเองยื่นได้", await file(U.staff), "ok");
  check("ใบขึ้นผู้อนุมัติตามสายของตำแหน่งงาน", await stamped(E.staff), "ceo");
});
