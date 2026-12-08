/*
 * ข้อ 8 รอบสอง — ช่องที่ "ผ่านเข้าไปได้" ในรอบแรก ต้องดูว่าเก็บค่าอะไรไว้จริง
 * เพราะ trigger อาจคิดค่าให้ใหม่ (ไม่ใช่ช่องโหว่) หรือรับค่าเพี้ยนไปตรง ๆ (เป็นช่องโหว่)
 * P0001 = ด่านของระบบตั้งใจกัน นับเป็น "ถูกกัน"
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, actors, PAD } from "./lib.mjs";

const rows = [];
(async () => {
  const A = await actors();
  const me = A.staff.employee_id;
  const uid = A.staff.user_id;

  try {
    await sql.begin(async (tx) => {
      const wd = (await tx`select d::date d from public.workdays_in('2099-11-01','2099-11-30') d`).map((r) => r.d.toISOString().slice(0, 10));
      const past = (await tx`select (current_date - 40)::date d`)[0].d.toISOString().slice(0, 10);
      const far = (await tx`select (current_date + 500)::date d`)[0].d.toISOString().slice(0, 10);

      /* ใส่แล้วอ่านค่าที่เก็บจริงกลับมา */
      const probe = async (label, stmt, show) => {
        let res = { got: "?", kept: "" };
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
            const r = await sp.unsafe(stmt + ` returning ${show}`);
            res = { got: "รับเข้า", kept: JSON.stringify(r[0]) };
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) {
            const code = e.code || "-";
            res = { got: code === "42501" ? "ถูกกัน (กติกาแถว)" : code === "P0001" ? "ถูกกัน (ด่านระบบ)" : "ผิดพลาด", kept: `${code} ${String(e.message).split("\n")[0].slice(0, 50)}` };
          }
        }
        rows.push({ label, ...res });
      };

      const OT = (d, s, e, h) => `insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
        values ('${me}','${d}',${s},${e},${h},'ขอบเขต 271','pending')`;
      const LV = (f, t, days, type = "ลากิจ") => `insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
        values ('${me}','${type}','${f}','${t}',${days},'ขอบเขต 271','pending')`;

      await probe("โอที 25 ชม. (0–1440 น.)", OT(wd[0], 0, 1440, 25), "no, work_date, start_min, end_min, hours");
      await probe("โอที 24 ชม. พอดี", OT(wd[1], 0, 1440, 24), "no, hours");
      await probe("โอที แจ้งชั่วโมงติดลบ (-2)", OT(wd[3], 1080, 1200, -2), "no, start_min, end_min, hours");
      await probe("โอที ย้อนหลัง 40 วัน", OT(past, 1080, 1200, 2), "no, work_date, hours");
      await probe("โอที เวลาเลิกก่อนเวลาเริ่ม", OT(wd[4], 1200, 1080, 2), "no, start_min, end_min, hours");
      await probe("โอที วันในอดีตไกล (ปี 2020)", OT("2020-01-06", 1080, 1200, 2), "no, work_date, hours");
      await probe("วันลา ย้อนหลัง 40 วัน", LV(past, past, 1), "no, from_date, to_date, days");
      await probe("วันลา เกินปีหน้า (อีก 500 วัน)", LV(far, far, 1), "no, from_date, days");
      await probe("วันลา จำนวนวัน 0", LV(wd[6], wd[6], 0), "no, from_date, to_date, days");
      await probe("วันลา จำนวนวันติดลบ", LV(wd[7], wd[7], -1), "no, days");
      await probe("วันลา 1 วัน แต่แจ้ง 99 วัน", LV(wd[8], wd[8], 99), "no, from_date, to_date, days");
      await probe("วันลา ลาพักร้อนเกินสิทธิ์ (20 วันติด)", LV(wd[14], wd[22], 20, "ลาพักร้อน"), "no, from_date, to_date, days, leave_type");
      await probe("วันลา ลาป่วย 60 วันติด", LV(wd[14], wd[22], 7, "ลาป่วย"), "no, days, leave_type");
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }

  console.log(`  ${PAD("ค่าที่ลองใส่", 40)}${PAD("ผล", 20)}ค่าที่เก็บไว้จริง / เหตุที่กัน`);
  console.log("─".repeat(140));
  for (const r of rows) console.log(`${r.got === "รับเข้า" ? "! " : "  "}${PAD(r.label, 40)}${PAD(r.got, 20)}${r.kept}`);
  await sql.end();
})();
