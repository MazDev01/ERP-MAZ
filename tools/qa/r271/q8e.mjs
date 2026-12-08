/* ข้อ 8 รอบห้า — ยื่นใบย้อนหลังเข้าไปใน "งวดเวลา" ที่ปิดแล้ว (2026-11 กลุ่ม day) */
import { sql, PAD } from "./lib.mjs";
(async () => {
  const emps = await sql`select e.id, e.emp_no, e.first_name, e.emp_type, a.username, a.roles, a.user_id
      from public.employees e join public.user_accounts a on a.employee_id = e.id where e.status='active' order by e.emp_no`;
  console.log("พนักงานที่มีบัญชี + ชนิดการจ้าง (บอกกลุ่มจ่าย):");
  for (const e of emps) console.log(`   ${PAD(e.emp_no, 7)}${PAD(e.username, 14)}${PAD(e.emp_type, 10)}${JSON.stringify(e.roles)}`);
  const rows = [];
  try {
    await sql.begin(async (tx) => {
      for (const e of emps) {
        for (const [kind, stmt] of [
          ["โอที", `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
             values ('${e.id}','2026-11-17',1080,1200,2,'ขอบเขต 271','pending')`],
          ["ใบลา", `insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
             values ('${e.id}','ลากิจ','2026-11-17','2026-11-17',1,'ขอบเขต 271','pending')`],
        ]) {
          let got = "?", why = "";
          try {
            await tx.savepoint(async (sp) => {
              await sp.unsafe(`set local role authenticated`);
              await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${e.user_id}","role":"authenticated"}',true)`);
              await sp.unsafe(stmt);
              got = "รับเข้า";
              await sp.unsafe(`reset role`);
              throw new Error("__undo__");
            });
          } catch (err) {
            if (!String(err.message).includes("__undo__")) {
              const c = err.code || "-";
              got = c === "P0001" ? "ถูกกัน" : c === "42501" ? "ถูกกัน (กติกาแถว)" : "ผิดพลาด";
              why = `${c} ${String(err.message).split("\n")[0].slice(0, 46)}`;
            }
          }
          rows.push({ label: `${kind} ของ ${e.username} (${e.emp_type}) ในงวด 2026-11 ที่ปิดแล้ว`, got, why });
        }
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  console.log("");
  for (const r of rows) console.log(`${r.got === "รับเข้า" ? " !" : "  "} ${PAD(r.label, 62)}${PAD(r.got, 20)}${r.why}`);
  await sql.end();
})();
