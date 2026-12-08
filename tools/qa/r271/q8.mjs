/*
 * ข้อ 8 — ค่าขอบเขต
 *   ยอดเงินติดลบหรือ 0 · ยอดเกิน 10 ล้าน · โอทีเกิน 24 ชม./วัน
 *   วันลาย้อนหลังหรือเกินปีหน้า · วันลาซ้อนกัน · วันลาเกินสิทธิ์คงเหลือ
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, actors, tryInsert, PAD } from "./lib.mjs";

const rows = [];
const add = (area, what, r, want) => {
  const got = r.ok ? "ทำได้" : r.blocked ? "ถูกกัน" : "เทสต์พัง";
  rows.push({ area, what, got, want, bad: got !== want, why: `${r.code ? r.code + " " : ""}${r.message ?? ""}`.trim() });
};

(async () => {
  const A = await actors();
  const me = A.staff.employee_id;
  const uid = A.staff.user_id;
  try {
    await sql.begin(async (tx) => {
      const wd = (await tx`select d::date d from public.workdays_in('2099-11-01','2099-11-30') d`).map((r) => r.d.toISOString().slice(0, 10));
      const past = (await tx`select (current_date - 40)::date d`)[0].d.toISOString().slice(0, 10);
      const far = (await tx`select (current_date + 500)::date d`)[0].d.toISOString().slice(0, 10);
      const LV = (from, to, days, extra = "") =>
        `insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status${extra ? ",paid_days" : ""})
         values ('${me}','ลากิจ','${from}','${to}',${days},'ขอบเขต 271','pending')`;

      /* ── ยอดเงิน ── */
      add("ยอดเงิน", "แถวค่าใช้จ่ายอื่น ยอดติดลบ", await tryInsert(tx, uid,
        `with c as (insert into public.expense_claims (employee_id,month,status) values ('${me}','2099-11','draft') returning id)
         insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort) select id,'${wd[0]}','ค่าเดินทาง',-500,'',0 from c`), "ถูกกัน");
      add("ยอดเงิน", "แถวค่าใช้จ่ายอื่น ยอด 0 บาท", await tryInsert(tx, uid,
        `with c as (insert into public.expense_claims (employee_id,month,status) values ('${me}','2099-11','draft') returning id)
         insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort) select id,'${wd[0]}','ค่าเดินทาง',0,'',0 from c`), "ถูกกัน");
      add("ยอดเงิน", "แถวค่าใช้จ่ายอื่น ยอด 12 ล้าน", await tryInsert(tx, uid,
        `with c as (insert into public.expense_claims (employee_id,month,status) values ('${me}','2099-11','draft') returning id)
         insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort) select id,'${wd[0]}','ค่าเดินทาง',12000000,'',0 from c`), "ถูกกัน");
      add("ยอดเงิน", "แถวรายรับ ยอดติดลบ", await tryInsert(tx, uid,
        `with c as (insert into public.expense_claims (employee_id,month,status) values ('${me}','2099-11','draft') returning id)
         insert into public.expense_income_rows (claim_id,item,amount,deal_no,sort) select id,'รับล่วงหน้า',-1,'',0 from c`), "ถูกกัน");
      add("ยอดเงิน", "แถวค่าน้ำมัน ระยะทาง 999999 กม.", await tryInsert(tx, uid,
        `with c as (insert into public.expense_claims (employee_id,month,status) values ('${me}','2099-11','draft') returning id)
         insert into public.expense_fuel_rows (claim_id,on_date,place,work,km,note,sort) select id,'${wd[0]}','ไกล','',999999,'',0 from c`), "ถูกกัน");

      /* ── โอที ── */
      add("โอที", "โอที 25 ชั่วโมงในวันเดียว", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${wd[0]}',0,1440,25,'ขอบเขต 271','pending')`), "ถูกกัน");
      add("โอที", "โอที 24 ชั่วโมงพอดี", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${wd[1]}',0,1440,24,'ขอบเขต 271','pending')`), "ถูกกัน");
      add("โอที", "โอที 0 ชั่วโมง", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${wd[2]}',1080,1080,0,'ขอบเขต 271','pending')`), "ถูกกัน");
      add("โอที", "โอทีติดลบ", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${wd[3]}',1080,1200,-2,'ขอบเขต 271','pending')`), "ถูกกัน");
      add("โอที", "โอทีย้อนหลัง 40 วัน", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${past}',1080,1200,2,'ขอบเขต 271','pending')`), "ถูกกัน");
      add("โอที", "เวลาเลิกก่อนเวลาเริ่ม", await tryInsert(tx, uid,
        `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
         values ('${me}','${wd[4]}',1200,1080,2,'ขอบเขต 271','pending')`), "ถูกกัน");

      /* ── วันลา ── */
      add("วันลา", "ลาย้อนหลัง 40 วัน", await tryInsert(tx, uid, LV(past, past, 1)), "ถูกกัน");
      add("วันลา", "ลาเกินปีหน้า (อีก 500 วัน)", await tryInsert(tx, uid, LV(far, far, 1)), "ถูกกัน");
      add("วันลา", "วันสิ้นสุดก่อนวันเริ่ม", await tryInsert(tx, uid, LV(wd[5], wd[2], 1)), "ถูกกัน");
      add("วันลา", "จำนวนวัน 0", await tryInsert(tx, uid, LV(wd[6], wd[6], 0)), "ถูกกัน");
      add("วันลา", "จำนวนวันติดลบ", await tryInsert(tx, uid, LV(wd[7], wd[7], -1)), "ถูกกัน");
      add("วันลา", "จำนวนวันไม่ตรงช่วงวันที่ (1 วัน แต่แจ้ง 99)", await tryInsert(tx, uid, LV(wd[8], wd[8], 99)), "ถูกกัน");
      add("วันลา", "ลา 400 วันติด (เกินสิทธิ์คงเหลือแน่นอน)", await tryInsert(tx, uid,
        `insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
         values ('${me}','ลาพักร้อน','${wd[9]}','${far}',400,'ขอบเขต 271','pending')`), "ถูกกัน");

      /* ลาซ้อนกัน — ยื่นใบจริงหนึ่งใบก่อน แล้วยื่นใบที่ทับวันเดียวกัน */
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
      let base = null;
      try {
        const r = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
          values ('${me}','ลากิจ','${wd[10]}','${wd[10]}',1,'ขอบเขต 271 ใบตั้งต้น','pending') returning id,no`);
        base = r[0];
      } catch (e) {
        console.log(`   (ใบตั้งต้นยื่นไม่ได้: ${e.code} ${String(e.message).split("\n")[0].slice(0, 70)})`);
      }
      await tx.unsafe(`reset role`);
      if (base) {
        console.log(`ใบตั้งต้นสำหรับทดสอบวันซ้อน: ${base.no} วันที่ ${wd[10]}\n`);
        add("วันลา", "ยื่นใบลาทับวันเดิมของตัวเอง", await tryInsert(tx, uid, LV(wd[10], wd[10], 1)), "ถูกกัน");
        add("วันลา", "ยื่นใบลาคร่อมวันเดิม (ช่วงกว้างกว่า)", await tryInsert(tx, uid, LV(wd[10], wd[12], 3)), "ถูกกัน");
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }

  console.log(`  ${PAD("เรื่อง", 10)}${PAD("ค่าที่ลองใส่", 44)}${PAD("ผล", 10)}รายละเอียด`);
  console.log("─".repeat(128));
  for (const r of rows) console.log(`${r.bad ? "! " : "  "}${PAD(r.area, 10)}${PAD(r.what, 44)}${PAD(r.got, 10)}${r.why}`);
  const bad = rows.filter((r) => r.bad);
  console.log(`\nรวม ${rows.length} ช่อง · กันไว้ตามที่ควร ${rows.length - bad.length} · ผ่านเข้าไปได้ ${bad.length}`);
  for (const r of bad) console.log(`   ! ${r.area} · ${r.what} → "${r.got}" ${r.why}`);
  await sql.end();
})();
