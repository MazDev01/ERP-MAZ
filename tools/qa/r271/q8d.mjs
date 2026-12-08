/* ข้อ 8 รอบสี่ — ยื่นใบย้อนหลังเข้าไปในงวดเวลา/งวดเงินเดือนที่ปิดแล้ว ได้ไหม */
import { sql, actors, PAD } from "./lib.mjs";

(async () => {
  const A = await actors();
  const me = A.staff.employee_id, uid = A.staff.user_id;
  console.log("งวดเวลาที่มีอยู่:");
  for (const p of await sql`select * from public.pay_periods order by 1 desc limit 6`)
    console.log("   " + JSON.stringify(p));
  console.log("\nงวดเงินเดือนที่ปิดแล้ว:");
  for (const p of await sql`select month, pay_group, closed, closed_at from public.payruns order by month desc limit 6`)
    console.log("   " + JSON.stringify(p));

  const rows = [];
  try {
    await sql.begin(async (tx) => {
      const closed = await tx`select month from public.payruns where closed order by month desc limit 1`;
      const lockedMonth = closed[0]?.month;
      const dates = [];
      if (lockedMonth) dates.push([`ในงวดเงินเดือนที่ปิดแล้ว (${lockedMonth})`, `${lockedMonth}-15`]);
      dates.push(["เดือนนี้ ย้อนหลัง 40 วัน", (await tx`select (current_date-40)::date d`)[0].d.toISOString().slice(0, 10)]);
      dates.push(["ปี 2020", "2020-01-06"]);
      for (const [label, d] of dates) {
        for (const [kind, stmt] of [
          ["โอที", `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
             values ('${me}','${d}',1080,1200,2,'ขอบเขต 271','pending')`],
          ["ใบลา", `insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
             values ('${me}','ลากิจ','${d}','${d}',1,'ขอบเขต 271','pending')`],
        ]) {
          let got = "?", why = "";
          try {
            await tx.savepoint(async (sp) => {
              await sp.unsafe(`set local role authenticated`);
              await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
              await sp.unsafe(stmt);
              got = "รับเข้า";
              await sp.unsafe(`reset role`);
              throw new Error("__undo__");
            });
          } catch (e) {
            if (!String(e.message).includes("__undo__")) {
              const c = e.code || "-";
              got = c === "P0001" ? "ถูกกัน (ด่านระบบ)" : c === "42501" ? "ถูกกัน (กติกาแถว)" : "ผิดพลาด";
              why = `${c} ${String(e.message).split("\n")[0].slice(0, 46)}`;
            }
          }
          rows.push({ label: `${kind} ${label} = ${d}`, got, why });
        }
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  console.log("");
  for (const r of rows) console.log(`${r.got === "รับเข้า" ? " !" : "  "} ${PAD(r.label, 52)}${PAD(r.got, 20)}${r.why}`);
  await sql.end();
})();
