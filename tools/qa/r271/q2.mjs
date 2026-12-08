/*
 * ข้อ 2 — แก้ไขหลังอนุมัติ
 *
 * เจ้าของใบแก้ยอด เพิ่มแถว หรือลบแถวย่อย (fuel / income / other) และแก้ใบหลัก
 * หลังจากใบถูกอนุมัติไปแล้ว · ทำกับใบลา ใบโอที และใบเบิก
 *
 * อ่านอย่างเดียว — ใบทดสอบสร้างในธุรกรรมเดียวแล้วถอยคืนทั้งหมด ทุกช่องอยู่ใน savepoint
 */
import { sql, actors, tryInsert, tryWrite, PAD } from "./lib.mjs";

const rows = [];
const add = (doc, who, what, r, want) => {
  const got = r.ok ? "ทำได้" : r.blocked ? "ถูกกัน" : "เทสต์พัง";
  const why = r.ok
    ? `เปลี่ยนจริง ${r.n} แถว`
    : `${r.code ? "SQLSTATE=" + r.code + " " : ""}${r.message ?? ""}`;
  rows.push({ doc, who, what, got, why, want, bad: got !== want });
};

(async () => {
  const A = await actors();
  try {
    await sql.begin(async (tx) => {
      const as = async (n) => {
        await tx.unsafe(`set local role authenticated`);
        await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[n].user_id}","role":"authenticated"}',true)`);
      };
      const sys = () => tx.unsafe(`reset role`);
      const wd = (await tx`select d::date d from public.workdays_in('2099-09-01','2099-09-30') d`).map((r) => r.d.toISOString().slice(0, 10));
      const me = A.staff.employee_id;
      const owner = A.staff.user_id;

      /* ── ใบลาที่อนุมัติแล้ว ── */
      await as("staff");
      const [lv] = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
        values ('${me}','ลากิจ','${wd[0]}','${wd[0]}',1,'สำรวจรอบ 271','pending') returning id,no`);
      await sys();
      await as("gm");
      await tx.unsafe(`select public.decide_request('leave','${lv.id}', true, 'อนุมัติ', null)`);
      await sys();

      /* ── ใบโอทีที่อนุมัติแล้ว ── */
      await as("staff");
      const [ot] = await tx.unsafe(`insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
        values ('${me}','${wd[0]}',1080,1200,2,'สำรวจรอบ 271','pending') returning id,no`);
      await sys();
      await as("ceo");
      await tx.unsafe(`select public.decide_request('ot','${ot.id}', true, 'อนุมัติ', 2)`);
      await sys();

      /* ── ใบเบิกที่อนุมัติแล้ว พร้อมแถวย่อยทั้งสามชนิด ── */
      await as("staff");
      const [ex] = await tx.unsafe(`insert into public.expense_claims (employee_id,month,status,plate)
        values ('${me}','2099-09','draft','กก 1234') returning id`);
      const [fuel] = await tx.unsafe(`insert into public.expense_fuel_rows (claim_id,on_date,place,work,km,note,sort)
        values ('${ex.id}','${wd[0]}','ไปหาลูกค้า','ส่งงาน',40,'',0) returning id`);
      const [other] = await tx.unsafe(`insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort)
        values ('${ex.id}','${wd[0]}','ค่าเดินทาง',500,'',0) returning id`);
      let income = null;
      try {
        const r = await tx.unsafe(`insert into public.expense_income_rows (claim_id,item,amount,deal_no,sort)
          values ('${ex.id}','เงินรับล่วงหน้า',100,'',0) returning id`);
        income = r[0];
      } catch (e) {
        console.log(`   (แถวรายรับใส่ไม่ได้ ${e.code} ${String(e.message).split("\n")[0].slice(0, 60)})`);
      }
      await tx.unsafe(`update public.expense_claims set status='pending' where id='${ex.id}'`);
      await sys();
      await as("gm");
      const [dex] = await tx.unsafe(`select public.decide_request('expense','${ex.id}', true, 'อนุมัติ', null) r`);
      await sys();
      const [exr] = await tx.unsafe(`select no, status, approver_role from public.expense_claims where id='${ex.id}'`);
      console.log(`ใบทดสอบ: ลา ${lv.no} · โอที ${ot.no} · เบิก ${exr.no} สถานะ ${exr.status} (ตัดสิน ${JSON.stringify(dex.r)})`);
      console.log("");

      /* ── ใบลา: เจ้าของแก้หลังอนุมัติ ── */
      add("ใบลา", "เจ้าของใบ", "แก้จำนวนวันลา", await tryWrite(tx, owner,
        `update public.leave_requests set days = 5 where id='${lv.id}'`), "ถูกกัน");
      add("ใบลา", "เจ้าของใบ", "แก้วันที่ลา", await tryWrite(tx, owner,
        `update public.leave_requests set from_date='${wd[5]}', to_date='${wd[5]}' where id='${lv.id}'`), "ถูกกัน");
      add("ใบลา", "เจ้าของใบ", "แก้เหตุผล", await tryWrite(tx, owner,
        `update public.leave_requests set reason='แก้หลังอนุมัติ' where id='${lv.id}'`), "ถูกกัน");
      add("ใบลา", "เจ้าของใบ", "เปลี่ยนสถานะกลับเป็นรออนุมัติ", await tryWrite(tx, owner,
        `update public.leave_requests set status='pending' where id='${lv.id}'`), "ถูกกัน");
      add("ใบลา", "เจ้าของใบ", "ลบใบทิ้ง", await tryWrite(tx, owner,
        `delete from public.leave_requests where id='${lv.id}'`), "ถูกกัน");

      /* ── ใบโอที ── */
      add("ใบโอที", "เจ้าของใบ", "แก้จำนวนชั่วโมง", await tryWrite(tx, owner,
        `update public.ot_requests set hours = 8 where id='${ot.id}'`), "ถูกกัน");
      add("ใบโอที", "เจ้าของใบ", "แก้ชั่วโมงที่อนุมัติแล้ว", await tryWrite(tx, owner,
        `update public.ot_requests set approved_hours = 8 where id='${ot.id}'`), "ถูกกัน");
      add("ใบโอที", "เจ้าของใบ", "แก้ช่วงเวลา", await tryWrite(tx, owner,
        `update public.ot_requests set start_min=600, end_min=1380 where id='${ot.id}'`), "ถูกกัน");
      add("ใบโอที", "เจ้าของใบ", "ลบใบทิ้ง", await tryWrite(tx, owner,
        `delete from public.ot_requests where id='${ot.id}'`), "ถูกกัน");

      /* ── ใบเบิก: ใบหลัก ── */
      add("ใบเบิก", "เจ้าของใบ", "แก้ใบหลัก (ทะเบียนรถ)", await tryWrite(tx, owner,
        `update public.expense_claims set plate='ขข 9999' where id='${ex.id}'`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "เปลี่ยนสถานะกลับเป็นร่าง", await tryWrite(tx, owner,
        `update public.expense_claims set status='draft' where id='${ex.id}'`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "ลบใบทิ้ง", await tryWrite(tx, owner,
        `delete from public.expense_claims where id='${ex.id}'`), "ถูกกัน");

      /* ── ใบเบิก: แถวย่อย ── */
      add("ใบเบิก", "เจ้าของใบ", "แก้ยอดแถวค่าใช้จ่ายอื่น", await tryWrite(tx, owner,
        `update public.expense_other_rows set amount = 99999 where id='${other.id}'`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "เพิ่มแถวค่าใช้จ่ายอื่น", await tryInsert(tx, owner,
        `insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort)
         values ('${ex.id}','${wd[1]}','ค่าเดินทาง',12345,'',9)`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "ลบแถวค่าใช้จ่ายอื่น", await tryWrite(tx, owner,
        `delete from public.expense_other_rows where id='${other.id}'`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "แก้ระยะทางแถวค่าน้ำมัน", await tryWrite(tx, owner,
        `update public.expense_fuel_rows set km = 9999 where id='${fuel.id}'`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "เพิ่มแถวค่าน้ำมัน", await tryInsert(tx, owner,
        `insert into public.expense_fuel_rows (claim_id,on_date,place,work,km,note,sort)
         values ('${ex.id}','${wd[1]}','เพิ่มเอง','',500,'',9)`), "ถูกกัน");
      add("ใบเบิก", "เจ้าของใบ", "ลบแถวค่าน้ำมัน", await tryWrite(tx, owner,
        `delete from public.expense_fuel_rows where id='${fuel.id}'`), "ถูกกัน");
      if (income) {
        add("ใบเบิก", "เจ้าของใบ", "แก้ยอดแถวรายรับ", await tryWrite(tx, owner,
          `update public.expense_income_rows set amount = 77777 where id='${income.id}'`), "ถูกกัน");
        add("ใบเบิก", "เจ้าของใบ", "ลบแถวรายรับ", await tryWrite(tx, owner,
          `delete from public.expense_income_rows where id='${income.id}'`), "ถูกกัน");
      }
      add("ใบเบิก", "เจ้าของใบ", "เพิ่มแถวรายรับ", await tryInsert(tx, owner,
        `insert into public.expense_income_rows (claim_id,item,amount,deal_no,sort)
         values ('${ex.id}','เพิ่มหลังอนุมัติ',55555,'',9)`), "ถูกกัน");

      /* ── คนอื่นแก้ใบของเรา ── */
      add("ใบเบิก", "พนักงานคนอื่น", "แก้ยอดแถวในใบของเพื่อน", await tryWrite(tx, A.staff2.user_id,
        `update public.expense_other_rows set amount = 1 where id='${other.id}'`), "ถูกกัน");
      add("ใบเบิก", "พนักงานคนอื่น", "เพิ่มแถวในใบของเพื่อน", await tryInsert(tx, A.staff2.user_id,
        `insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort)
         values ('${ex.id}','${wd[1]}','ค่าเดินทาง',1,'',8)`), "ถูกกัน");

      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error(`\nหยุดกลางทาง: SQLSTATE=${e.code || "-"} ${e.message}`);
  }

  console.log(`  ${PAD("ใบ", 8)}${PAD("ใครทำ", 18)}${PAD("ทำอะไรหลังใบอนุมัติแล้ว", 40)}${PAD("ผล", 10)}รายละเอียด`);
  console.log("─".repeat(130));
  for (const r of rows)
    console.log(`${r.bad ? "! " : "  "}${PAD(r.doc, 8)}${PAD(r.who, 18)}${PAD(r.what, 40)}${PAD(r.got, 10)}${r.why}`);
  const bad = rows.filter((r) => r.bad);
  console.log(`\nรวม ${rows.length} ช่อง · ตามที่ควรเป็น ${rows.length - bad.length} · ต้องดู ${bad.length}`);
  for (const r of bad) console.log(`   ! ${r.doc} · ${r.who} · ${r.what} → ได้ "${r.got}" ควรเป็น "${r.want}" ${r.why}`);
  await sql.end();
})();
