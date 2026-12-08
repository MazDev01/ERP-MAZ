/*
 * ข้อ 1 เพิ่ม — ที่ผ่านมามีครั้งไหนที่ฝ่ายบุคคลตัดสินหรือถอนใบที่ไม่ได้ประทับถึง hr
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *   audit_log.actor  = auth.uid() ของคนที่กด → หาบทบาทจาก user_accounts
 *   audit_log.target = รหัสใบ → อ่าน approver_role ที่ใบประทับไว้
 */
import { sql, PAD } from "./lib.mjs";

/* action ในสมุดบันทึก → ตารางของใบนั้น */
const DOC = {
  decide_leave: "leave_requests",
  undo_leave: "leave_requests",
  decide_ot: "ot_requests",
  undo_ot: "ot_requests",
  decide_expense: "expense_claims",
  undo_expense: "expense_claims",
};

(async () => {
  const [n] = await sql`select count(*)::int c, min(at) lo, max(at) hi from public.audit_log`;
  console.log(`สมุดบันทึกทั้งตาราง ${n.c} รายการ · ${String(n.lo).slice(0, 24)} ถึง ${String(n.hi).slice(0, 24)}`);

  console.log("\n── จำนวนครั้งของการตัดสินและการถอน ──");
  for (const r of await sql`select action, count(*)::int c from public.audit_log
      where action like 'decide_%' or action like 'undo_%' group by action order by c desc`)
    console.log(`   ${PAD(r.action, 18)} ${r.c}`);

  console.log("\n── ครั้งที่ผู้กดถือบทบาท hr และใบไม่ได้ประทับถึง hr ──");
  let hits = 0;
  let matched = 0;
  const tally = [];
  for (const [action, table] of Object.entries(DOC)) {
    const rows = await sql.unsafe(`
      select l.at, l.action, a.username, a.roles, d.approver_role, d.no,
             (select e.emp_no from public.employees e where e.id = d.employee_id) owner_emp
        from public.audit_log l
        join public.user_accounts a on a.user_id = l.actor
        join public.${table} d on d.id = l.target
       where l.action = '${action}'
       order by l.at`);
    matched += rows.length;
    for (const r of rows) {
      const isHr = (r.roles ?? []).includes("hr");
      tally.push({ action, roles: r.roles, route: r.approver_role, cross: isHr && r.approver_role !== "hr" });
      if (isHr && r.approver_role !== "hr") {
        hits += 1;
        console.log(
          `   ${String(r.at).slice(0, 24)} ${PAD(action, 15)} ${PAD(r.username, 10)} ` +
            `บทบาท ${JSON.stringify(r.roles)} · ใบ ${r.no} ประทับถึง ${r.approver_role} (เจ้าของ ${r.owner_emp})`,
        );
      }
    }
  }
  console.log(`\n   เทียบใบได้ ${matched} รายการ · เข้าเงื่อนไข ${hits} รายการ`);
  if (!hits) console.log("   ไม่เคยมีครั้งที่ฝ่ายบุคคลตัดสินหรือถอนใบที่ไม่ได้ประทับถึงตัวเอง");

  console.log("\n── แยกตามบทบาทผู้กด เทียบกับสายอนุมัติของใบ ──");
  const group = new Map();
  for (const t of tally) {
    const k = `${t.action}|${JSON.stringify(t.roles)}|${t.route}`;
    group.set(k, (group.get(k) ?? 0) + 1);
  }
  for (const [k, c] of [...group.entries()].sort((a, b) => b[1] - a[1])) {
    const [action, roles, route] = k.split("|");
    const cross = JSON.parse(roles).includes("hr") && route !== "hr";
    console.log(
      `   ${PAD(action, 16)} ผู้กดบทบาท ${PAD(roles, 16)} ใบประทับถึง ${PAD(route, 6)} ${c} ครั้ง` +
        (cross ? "  ← ใช้สิทธิ์ hr ข้ามสาย" : ""),
    );
  }

  /* ใบที่ถูกตัดสินแต่หา actor ในทะเบียนบัญชีไม่เจอ — ดูว่ามีตกหล่นไหม */
  const miss = await sql`select count(*)::int c from public.audit_log l
      where (l.action like 'decide_%' or l.action like 'undo_%')
        and not exists (select 1 from public.user_accounts a where a.user_id = l.actor)`;
  console.log(`\n   รายการที่หาบัญชีผู้กดไม่เจอ ${miss[0].c} รายการ (เทียบบทบาทไม่ได้)`);

  await sql.end();
})();
