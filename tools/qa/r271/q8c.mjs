/*
 * ข้อ 8 รอบสาม — วันลาเกินสิทธิ์คงเหลือ และช่วงวันที่ยาว
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, actors, PAD } from "./lib.mjs";

(async () => {
  const A = await actors();
  const me = A.staff.employee_id;
  const uid = A.staff.user_id;
  const q = await sql`select t.code as name, public.leave_quota(${me}::uuid, t.code, 2569) quota,
                             public.leave_balance(${me}::uuid, t.code, 2569) bal
       from public.leave_types t where t.active order by t.code`;
  console.log("สิทธิ์วันลาปี 2569 ของบัญชีที่ใช้ทดสอบ:");
  for (const r of q) console.log(`   ${PAD(r.name, 18)} สิทธิ์ ${PAD(String(r.quota), 8)} คงเหลือ ${r.bal}`);

  const rows = [];
  try {
    await sql.begin(async (tx) => {
      const wd = (await tx`select d::date d from public.workdays_in('2099-11-01','2100-02-28') d`).map((r) => r.d.toISOString().slice(0, 10));
      const probe = async (label, type, from, to, days) => {
        let got = "?", kept = "";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
            const r = await sp.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
              values ('${me}','${type}','${from}','${to}',${days},'ขอบเขต 271','pending') returning no, days`);
            got = "รับเข้า"; kept = JSON.stringify(r[0]);
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) {
            const c = e.code || "-";
            got = c === "P0001" ? "ถูกกัน (ด่านระบบ)" : c === "42501" ? "ถูกกัน (กติกาแถว)" : "ผิดพลาด";
            kept = `${c} ${String(e.message).split("\n")[0].slice(0, 50)}`;
          }
        }
        rows.push({ label, got, kept });
      };
      for (const [type, n] of [["ลาพักร้อน", 10], ["ลาพักร้อน", 30], ["ลากิจ", 10], ["ลาป่วย", 40]])
        await probe(`${type} ${n} วันทำงานติดกัน`, type, wd[0], wd[n - 1], n);
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  console.log("");
  for (const r of rows) console.log(`${r.got === "รับเข้า" ? " !" : "  "} ${PAD(r.label, 34)}${PAD(r.got, 20)}${r.kept}`);
  await sql.end();
})();
