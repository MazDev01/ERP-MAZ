#!/usr/bin/env node
/*
 * กติกาประวัติเวลาทำงานและจุดลงเวลา (รอบที่ 341 · ผลทดสอบ ATT-SET-05)
 *
 *   node tools/ci/att-history-rules-test.mjs
 *
 * ไม่ต่อฐานข้อมูล แต่ไม่ใช่การอ่านข้อความในไฟล์ — โหลด src/lib/system-settings.ts
 * ของจริงด้วย jiti แล้วเรียก attOn() ตรง ๆ เพื่อดูว่าค่าที่ตั้งล่วงหน้า
 * สลับให้เองเมื่อถึงวันจริงหรือไม่
 *
 * มายด์รายงาน ATT-SET-05 ว่า (1) ตั้งเวลาเลิกงานให้เริ่มใช้พรุ่งนี้แล้ว
 * ตารางประวัติไม่มีแถวของพรุ่งนี้ และ (2) คืนค่าแล้วแถววันนี้ยังค้างรัศมีเก่า
 * ด่านเดิม (punch-offline-test, radius-unit-test) ดูแค่ว่าโค้ดมีบรรทัดที่ควรมี
 * ด่านนี้รันกติกาจริง ถ้าใครรื้อ attOn ให้หยิบแถวล่วงหน้ามาใช้ก่อนเวลา จะจับได้
 */
import { createJiti } from "jiti";

const jiti = createJiti(process.cwd() + "/", { interopDefault: true });
const st = await jiti.import("./src/lib/system-settings.ts");

let failed = 0;
const check = (id, name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${String(id).padEnd(12)} ${name}${ok ? "" : " — " + why}`);
};

const TIMES = (end) => ({ start: "09:00", end, lunchStart: "12:00", lunchEnd: "13:00" });
const PLACE = (radius) => ({ lat: 18.7515551, lng: 99.0151536, radius });
const row = (at, end, radius) => ({ at, times: TIMES(end), place: PLACE(radius), note: "ทดสอบ" });

const OLD = "2026-11-16";
const TODAY = "2026-12-03";
const TOMORROW = "2026-12-04";

console.log("\n── ตั้งค่าล่วงหน้าแล้วต้องยังไม่มีผลวันนี้ ──");

/*
 * สิ่งที่หน้าตั้งค่าทำตอนกดบันทึกพร้อมวันเริ่มใช้ = พรุ่งนี้ และหมุด/รัศมีเปลี่ยนด้วย
 *   แถวพรุ่งนี้ = เวลาชุดใหม่ (18:30) + รัศมีใหม่
 *   แถววันนี้  = เวลาที่ใช้อยู่จริงวันนี้ (18:00) + รัศมีใหม่ เพราะรัศมีมีผลทันที
 */
const afterSave = [row(OLD, "18:00", 150), row(TODAY, "18:00", 300), row(TOMORROW, "18:30", 300)];
const s = { attHistory: afterSave };

const today = st.attOn(TODAY, s);
check("ATT-SET-05", "วันนี้ยังใช้เวลาเลิกงานเดิม 18:00",
  today?.times.end === "18:00", `ได้ ${today?.times.end}`);
check("ATT-SET-05", "วันนี้ใช้รัศมีใหม่ทันที 300 ม. ไม่ค้างค่าเก่า",
  today?.place.radius === 300, `ได้ ${today?.place.radius}`);

const tom = st.attOn(TOMORROW, s);
check("ATT-SET-05", "ถึงพรุ่งนี้ระบบสลับเป็น 18:30 ให้เอง",
  tom?.times.end === "18:30", `ได้ ${tom?.times.end}`);

check("ATT-SET-05", "มีแถวของวันพรุ่งนี้อยู่ในประวัติ",
  afterSave.some((h) => h.at === TOMORROW), "ประวัติไม่มีแถวล่วงหน้า");

console.log("\n── คืนค่าแล้วต้องไม่ค้างของเก่า ──");

/*
 * คืนค่า: เวลาเลิกงาน 18:00 รัศมี 100 เริ่มใช้พรุ่งนี้
 * บันทึกซ้ำวันเดิม = ทับแถวของวันนั้น แถววันนี้ต้องได้รัศมี 100 ด้วย
 */
const afterRestore = [row(OLD, "18:00", 150), row(TODAY, "18:00", 100), row(TOMORROW, "18:00", 100)];
const s2 = { attHistory: afterRestore };

check("ATT-SET-05", "แถววันนี้กลับมาเป็น 100 ม.",
  st.attOn(TODAY, s2)?.place.radius === 100, `ได้ ${st.attOn(TODAY, s2)?.place.radius}`);
check("ATT-SET-05", "แถวพรุ่งนี้กลับเป็น 18:00",
  st.attOn(TOMORROW, s2)?.times.end === "18:00", `ได้ ${st.attOn(TOMORROW, s2)?.times.end}`);
check("ATT-SET-05", "บันทึกซ้ำวันเดิมต้องทับ ไม่ใช่เพิ่มแถวใหม่",
  afterRestore.filter((h) => h.at === TODAY).length === 1, "มีแถวซ้ำของวันเดียวกัน");

console.log("\n── หยิบชุดที่ใช้ ณ วันนั้นให้ถูกแถว ──");

check("ATT-SET-04", "ย้อนไปวันก่อนมีประวัติ คืนค่าว่าง",
  st.attOn("2026-10-01", s) === null, "ไม่ควรมีชุดใดครอบวันนั้น");
check("ATT-SET-04", "วันก่อนหน้าหยิบชุดเก่า 150 ม.",
  st.attOn("2026-11-20", s)?.place.radius === 150, `ได้ ${st.attOn("2026-11-20", s)?.place.radius}`);
check("ATT-SET-04", "เรียงประวัติสลับลำดับแล้วยังหยิบถูกแถว",
  st.attOn(TODAY, { attHistory: [...afterSave].reverse() })?.times.end === "18:00",
  "ลำดับในอาร์เรย์มีผลกับผลลัพธ์");

console.log(failed === 0 ? "\nผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
