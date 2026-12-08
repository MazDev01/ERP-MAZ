/*
 * PR A ข้อ 2 (ต่อ) — เจาะตัวที่น่าสงสัยจาก q10 ว่า staff เห็น "ของคนอื่น" จริงไหม
 * เทียบจำนวนแถวที่ staff เห็น กับที่ hr เห็น และกับจำนวนจริงทั้งตาราง
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, actors, PAD } from "./lib.mjs";

(async () => {
  const A = await actors();
  const other = A.staff2.employee_id;
  const pj = (await sql`select id, pj, pm_id, net from public.projects limit 1`)[0];
  const deal = (await sql`select id, seller_id from public.deals limit 1`)[0];
  /* ฐานข้อมูลทดสอบบางตู้ไม่มีดีลหรือโครงการเลย — บอกให้รู้ ไม่ใช่พังเป็น undefined */
  const miss = [!pj && "projects", !deal && "deals"].filter(Boolean);
  if (miss.length) {
    console.error(`ฐานข้อมูลนี้ไม่มีข้อมูลในตาราง ${miss.join(", ")} — ชุดนี้ทดสอบไม่ได้`);
    await sql.end();
    process.exit(3);
  }
  const WHO = [["staff", "staff"], ["sales", "sales"], ["maid", "maid"], ["intern", "intern"], ["pm", "pm"], ["hr", "hr"], ["gm", "gm"], ["ceo", "ceo"]];
  const Q = [
    ["commission_base('2026-11') กี่แถว", `select count(*)::text from public.commission_base('2026-11')`],
    ["commission_base ยอดรวม", `select coalesce(sum(paid),0)::text from public.commission_base('2026-11')`],
    ["payroll_lines('2026-11') กี่แถว", `select count(*)::text from public.payroll_lines('2026-11',null,null)`],
    ["timesheet('2026-11') กี่แถว", `select count(*)::text from public.timesheet('2026-11')`],
    ["project_money() กี่แถว", `select count(*)::text from public.project_money()`],
    ["project_money ยอดรวม", `select coalesce(sum(money),0)::text from public.project_money()`],
    ["inbox_money() กี่แถว", `select count(*)::text from public.inbox_money()`],
    ["setting_notices(365) กี่แถว", `select count(*)::text from public.setting_notices(365)`],
    [`deal_paid(ดีลของคนอื่น)`, `select public.deal_paid('${deal.id}')::text`],
    [`invoice_no_of(ดีลของคนอื่น)`, `select coalesce(public.invoice_no_of('${deal.id}'),'-')`],
    [`worked_days_of(คนอื่น, 2026-11)`, `select public.worked_days_of('${other}','2026-11')::text`],
    [`leave_quota(คนอื่น)`, `select public.leave_quota('${other}','ลากิจ',2569)::text`],
    [`pay_group_of(คนอื่น)`, `select public.pay_group_of('${other}')`],
    [`can_see_project(โครงการ)`, `select public.can_see_project('${pj.id}')::text`],
    [`sees_money()`, `select public.sees_money()::text`],
    [`check_payrun('2026-11')`, `select (public.check_payrun('2026-11',null)->>'ok')`],
  ];
  const res = new Map();
  try {
    await sql.begin(async (tx) => {
      for (const [label, who] of WHO) {
        for (const [qn, q] of Q) {
          let v = "";
          try {
            await tx.savepoint(async (sp) => {
              await sp.unsafe(`set local role authenticated`);
              await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[who].user_id}","role":"authenticated"}',true)`);
              const r = await sp.unsafe(q);
              v = String(r[0] ? Object.values(r[0])[0] : "");
              await sp.unsafe(`reset role`);
              throw new Error("__undo__");
            });
          } catch (e) {
            if (!String(e.message).includes("__undo__")) v = "กัน:" + (e.code || "-");
          }
          res.set(`${qn}|${label}`, v);
        }
      }
      /* ของจริงทั้งตาราง (สิทธิ์ระบบ) เพื่อเทียบ */
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  const all = {
    "commission_base('2026-11') กี่แถว": String((await sql`select count(*)::int c from public.commission_base('2026-11')`)[0].c),
    "payroll_lines('2026-11') กี่แถว": String((await sql`select count(*)::int c from public.payroll_lines('2026-11',null,null)`)[0].c),
    "timesheet('2026-11') กี่แถว": String((await sql`select count(*)::int c from public.timesheet('2026-11')`)[0].c),
    "project_money() กี่แถว": String((await sql`select count(*)::int c from public.project_money()`)[0].c),
    "setting_notices(365) กี่แถว": String((await sql`select count(*)::int c from public.setting_notices(365)`)[0].c),
  };
  console.log(`  ${PAD("คำถาม", 32)}${WHO.map(([l]) => PAD(l, 11)).join("")}ทั้งหมด`);
  console.log("─".repeat(136));
  for (const [qn] of Q)
    console.log(`  ${PAD(qn, 32)}${WHO.map(([l]) => PAD(res.get(`${qn}|${l}`) ?? "", 11)).join("")}${all[qn] ?? ""}`);
  await sql.end();
})();
