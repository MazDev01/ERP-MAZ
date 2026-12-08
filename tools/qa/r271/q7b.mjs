/*
 * ข้อ 7 เพิ่ม — ลองจริง: anon เรียกฟังก์ชัน security definer ที่ดูน่าห่วงได้ผลอะไร
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, PAD } from "./lib.mjs";

const rows = [];
(async () => {
  const [e] = await sql`select id from public.employees where status='active' order by emp_no limit 1`;
  const [d] = await sql`select id from public.deals limit 1`;
  const CALLS = [
    ["bank_list()", `select public.bank_list()`],
    ["bank_of(พนักงาน)", `select public.bank_of('${e.id}')`],
    ["bank_set(พนักงาน, ธนาคาร, เลขบัญชี)", `select public.bank_set('${e.id}','กสิกรไทย','9999999999')`],
    ["photo_list()", `select public.photo_list()`],
    ["photo_set_for(พนักงาน, path)", `select public.photo_set_for('${e.id}','x/y.png')`],
    ["prefs_all()", `select public.prefs_all()`],
    ["pref_set(key, value)", `select public.pref_set('theme','"dark"'::jsonb)`],
    ["save_my_profile(jsonb)", `select public.save_my_profile('{"nick":"anon"}'::jsonb)`],
    ["commission_base(เดือน)", `select public.commission_base('2026-11')`],
    ["commission_build(เดือน)", `select public.commission_build('2026-11')`],
    ["perf_attendance(ช่วงวัน)", `select public.perf_attendance('2026-11-01','2026-11-30')`],
    ["perf_tasks(ช่วงวัน)", `select public.perf_tasks('2026-11-01','2026-11-30')`],
    ["leave_clashes(ช่วงวัน)", `select public.leave_clashes('2026-11-01','2026-11-30')`],
    ["leave_quota(พนักงาน, ประเภท, ปี)", `select public.leave_quota('${e.id}','ลากิจ',2569)`],
    ["my_approver(kind, เดือน)", `select public.my_approver('leave', null)`],
    ["may_file(kind, พนักงาน)", `select public.may_file('leave','${e.id}')`],
    ["billing_request_add(...)", `select public.billing_request_add('PJ-0001','ทดสอบ','271','')`],
    ["bill_scan_import(...)", `select public.bill_scan_import('BR-0001','x',null)`],
    ["wfh_notice(วันนี้, เหตุผล)", `select public.wfh_notice(current_date,'anon','271')`],
    ["project_money()", `select public.project_money()`],
    ["inbox_money()", `select public.inbox_money()`],
    ["sees_money()", `select public.sees_money()`],
    ["can_see_perf()", `select public.can_see_perf()`],
    ["my_review_tasks()", `select public.my_review_tasks()`],
    ["setting_notices(30)", `select public.setting_notices(30)`],
    ...(d ? [["deal_paid(ดีล)", `select public.deal_paid('${d.id}')`]] : []),
  ];
  try {
    await sql.begin(async (tx) => {
      for (const [label, q] of CALLS) {
        let got = "?";
        let note = "";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role anon`);
            const r = await sp.unsafe(q);
            got = "ทำได้";
            const v = r[0] ? Object.values(r[0])[0] : null;
            note = `คืนค่า ${JSON.stringify(v ?? null).slice(0, 70)}`;
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (err) {
          if (!String(err.message).includes("__undo__")) {
            got = err.code === "42501" ? "ถูกกัน" : err.code === "P0001" ? "ถูกกัน" : "ผิดพลาด";
            note = `${err.code} ${String(err.message).split("\n")[0].slice(0, 70)}`;
          }
        }
        rows.push({ label, got, note });
      }
      throw new Error("__rollback__");
    });
  } catch (err) {
    if (err.message !== "__rollback__") console.error("หยุดกลางทาง", err.code, err.message);
  }
  console.log(`  ${PAD("ฟังก์ชันที่ anon เรียก", 40)}${PAD("ผล", 10)}รายละเอียด`);
  console.log("─".repeat(120));
  for (const r of rows) console.log(`${r.got === "ทำได้" ? "! " : "  "}${PAD(r.label, 40)}${PAD(r.got, 10)}${r.note}`);
  const ok = rows.filter((r) => r.got === "ทำได้");
  console.log(`\nรวม ${rows.length} ช่อง · anon เรียกสำเร็จ ${ok.length} ช่อง`);
  await sql.end();
})();
