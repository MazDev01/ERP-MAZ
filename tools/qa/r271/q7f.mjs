/*
 * ข้อ 7 เพิ่ม 5 — ฟังก์ชันที่ anon เรียกได้และต้องใส่ค่า ลองด้วยรหัสจริงจากฐานข้อมูล
 * เพื่อดูว่ารั่วข้อมูลธุรกิจออกไปให้คนไม่ได้ login ไหม
 */
import { sql, PAD } from "./lib.mjs";

(async () => {
  const one = async (q) => (await sql.unsafe(q))[0] ?? {};
  const inv = await one(`select id from public.invoices limit 1`);
  const qt = await one(`select id from public.quotations limit 1`);
  const pj = await one(`select id from public.projects limit 1`);
  const tk = await one(`select id from public.project_tasks limit 1`);
  const cl = await one(`select id from public.expense_claims limit 1`);
  const CALLS = [
    ["invoice_outstanding(ใบแจ้งหนี้)", `select public.invoice_outstanding('${inv.id}')`],
    ["quotation_grand(ใบเสนอราคา)", `select public.quotation_grand('${qt.id}')`],
    ["project_closable(โครงการ)", `select public.project_closable('${pj.id}')`],
    ["task_blockers(โครงการ, ลำดับ)", `select public.task_blockers('${pj.id}',1)`],
    ["my_project(โครงการ)", `select public.my_project('${pj.id}')`],
    ["my_review_turn(งาน)", `select public.my_review_turn('${tk.id}')`],
    ["claim_route(ใบเบิก, base)", `select public.claim_route('${cl.id}','gm')`],
    ["hours_on(ตำแหน่ง, วันที่)", `select public.hours_on('พนักงาน',current_date)`],
    ["leave_pool_types(ประเภท)", `select public.leave_pool_types('ลากิจ')`],
    ["wht_min_base(true)", `select public.wht_min_base(true)`],
    ["setting_notices(365)", `select count(*)::text from public.setting_notices(365)`],
    ["commission_base(2026-12)", `select count(*)::text from public.commission_base('2026-12')`],
    ["commission_base(2026-11) ยอดรวม", `select sum(paid)::text from public.commission_base('2026-11')`],
  ];
  try {
    await sql.begin(async (tx) => {
      for (const [label, q] of CALLS) {
        let got = "", code = "";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role anon`);
            const r = await sp.unsafe(q);
            got = JSON.stringify(r[0] ? Object.values(r[0])[0] : null);
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) { code = e.code || "-"; got = String(e.message).split("\n")[0].slice(0, 60); }
        }
        const empty = code || got === "null" || got === "[]" || got === '"0"' || got === "0";
        console.log(`   ${empty ? " " : "!"} ${PAD(label, 36)} ${code ? "กัน " + code + " " : ""}${got.slice(0, 90)}`);
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  await sql.end();
})();
