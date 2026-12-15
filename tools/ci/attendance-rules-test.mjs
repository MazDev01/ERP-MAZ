#!/usr/bin/env node
/*
 * กติกาเวลาทำงานตามคู่มือทดสอบ ส่วนที่ 1 (รอบที่ 340)
 *
 *   node tools/ci/attendance-rules-test.mjs
 *
 * ไม่แตะฐานข้อมูล — โหลดโค้ดจริงของหน้าเว็บ (work-schedule.ts, attendance.ts) มาเรียกตรง ๆ
 * แล้วเทียบกับตัวเลขที่คู่มือเขียนไว้ว่าผู้ใช้ต้องเห็น เช่น "เข้า 09:07 น. สาย 7 นาที"
 * "แม่บ้านเลิก 17:00 น." "ลาครึ่งเช้าแล้วเริ่มงาน 13:00 น." "8 ชม. 12 นาที = 8.2 ชม."
 *
 * รหัสข้อของคู่มือกำกับไว้ทุกบรรทัด ใครแก้สูตรแล้วตัวเลขเพี้ยน ด่านนี้จะดักไว้ก่อนขึ้นระบบ
 */
import { createJiti } from "jiti";

const jiti = createJiti(process.cwd() + "/", { interopDefault: true });
const ws = await jiti.import("./src/lib/work-schedule.ts");
const at = await jiti.import("./src/lib/attendance.ts");
const st = await jiti.import("./src/lib/system-settings.ts");

/* ค่าจริงของผู้ดูแลถูกเปิดใช้หลัง hydrate — กะรายบทบาท (แม่บ้าน) มีผลหลังบรรทัดนี้ */
st.goLive();

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(12)} ${name.padEnd(54)}${got ? " " + got : ""}`);
};
const eq = (id, name, got, want) =>
  ok(id, name, String(got) === String(want), `ได้ ${got} ต้องได้ ${want}`);

/* เวลาไทยของวันทำงานวันหนึ่ง (จันทร์ 7 ธ.ค. 2569) เป็นชั่วขณะจริง */
const T = (hh, mm, day = 7) => new Date(Date.UTC(2026, 11, day, hh - 7, mm, 0));
const MIN = (h, m = 0) => h * 60 + m;

console.log("── เวลาทำงานของบริษัทและของแม่บ้าน ──");

/* ATT-CLK-01 · ATT-REC-01: กะบริษัท 09:00–18:00 พักเที่ยง 12:00–13:00 */
eq("ATT-CLK-01", "กะของบริษัทเริ่ม 09:00", ws.WORK_SCHEDULE.start, "09:00");
eq("ATT-CLK-01", "กะของบริษัทเลิก 18:00", ws.WORK_SCHEDULE.end, "18:00");
eq("ATT-CLK-07", "พักเที่ยง 12:00–13:00", `${ws.WORK_SCHEDULE.lunchStart}-${ws.WORK_SCHEDULE.lunchEnd}`, "12:00-13:00");
/* ATT-DAY-01: ไม่มีเวลาผ่อนผัน — 09:01 ก็สาย 1 นาที */
eq("ATT-DAY-01", "ไม่มีเวลาผ่อนผันสาย", ws.WORK_SCHEDULE.lateGraceMinutes, 0);
/* ATT-CLK-12 · ATT-REC-10: แม่บ้านใช้กะ 08:00–17:00 */
const maid = ws.roleShift("maid");
eq("ATT-REC-10", "กะของแม่บ้านคือ 08:00–17:00", `${maid.start}-${maid.end}`, "08:00-17:00");

console.log("\n── มาสาย ──");

/* ATT-DAY-01: 09:00 ตรงยังไม่สาย · 09:01 สาย 1 นาที · 09:07 สาย 7 นาที */
eq("ATT-DAY-01", "เข้า 09:00 ตรง ไม่นับว่าสาย", ws.lateMinutes(T(9, 0)), 0);
eq("ATT-DAY-01", "เข้า 08:55 ไม่นับว่าสาย", ws.lateMinutes(T(8, 55)), 0);
eq("ATT-DAY-01", "เข้า 09:01 สาย 1 นาที", ws.lateMinutes(T(9, 1)), 1);
eq("ATT-DAY-01", "เข้า 09:07 สาย 7 นาที", ws.lateMinutes(T(9, 7)), 7);
/* ATT-REC-06: ข้อมูลจริงของคู่มือ — เข้า 15:03 สาย 363 นาที */
eq("ATT-REC-06", "เข้า 15:03 สาย 363 นาที", ws.lateMinutes(T(15, 3)), 363);
/* ATT-DAY-20 · ATT-P15: สายของแม่บ้านนับจาก 08:00 ไม่ใช่ 09:00 ของคนเปิดดู */
eq("ATT-DAY-20", "แม่บ้านเข้า 08:12 สาย 12 นาที", ws.lateMinutes(T(8, 12), "maid"), 12);
eq("ATT-DAY-20", "คนทั่วไปเข้า 08:12 ไม่สาย", ws.lateMinutes(T(8, 12), "staff"), 0);

console.log("\n── ออกก่อนเวลา ──");

/* ATT-CLK-07 · ATT-DAY-05: ออก 16:45 น. = เร็วกว่ากำหนด 1 ชม. 15 นาที */
eq("ATT-DAY-05", "ออก 16:45 เร็วกว่ากำหนด 75 นาที", ws.earlyLeaveMinutes(T(16, 45)), 75);
eq("ATT-DAY-05", "ข้อความบอกเวลาเป็น 1 ชม. 15 นาที", ws.formatMinutes(75), "1 ชม. 15 นาที");
eq("ATT-CLK-11", "ออก 18:00 ไม่ถือว่าออกก่อนเวลา", ws.earlyLeaveMinutes(T(18, 0)), 0);
eq("ATT-DAY-06", "ออก 17:30 ขาดไป 30 นาที", ws.earlyLeaveMinutes(T(17, 30)), 30);
/* ATT-CLK-13 · ATT-DAY-21: แม่บ้านออก 17:00 ไม่ใช่ออกก่อนเวลา แม้ยังไม่ถึง 18:00 */
ws.setShiftRole("maid");
eq("ATT-DAY-21", "แม่บ้านออก 17:00 ไม่ถือว่าออกก่อนเวลา", ws.earlyLeaveMinutes(T(17, 0)), 0);
eq("ATT-CLK-12", "แม่บ้านออก 15:00 เร็วกว่ากำหนด 2 ชม.", ws.formatMinutes(ws.earlyLeaveMinutes(T(15, 0))), "2 ชม. 0 นาที");
ws.setShiftRole("");

console.log("\n── ชั่วโมงทำงาน ──");

/* ATT-REC-07: ข้อมูลจริงของคู่มือ — เข้า 08:48 ออก 18:00
   หน้าตอกบัตรนับเฉพาะในกะได้ 8 ชม. ส่วนหน้าบันทึกเวลานับตามจริง 8 ชม. 12 นาที = 8.2 ชม. */
eq("ATT-REC-07", "ในกะได้ 8 ชม. พอดี (480 นาที)", ws.workedMinutesOf(MIN(8, 48), MIN(18, 0), null), 480);
eq("ATT-REC-07", "อยู่จริง 8 ชม. 12 นาที (492 นาที)", ws.actualMinutesOf(MIN(8, 48), MIN(18, 0)), 492);
eq("ATT-REC-07", "แสดงเป็น 8.2 ชม.", ws.hoursText(492), "8.2 ชม.");
/* ATT-P18 ข้อ 11: ทำงาน 1 นาทีต้องไม่ขึ้น "0.0 ชม." */
eq("ATT-P18", "ทำงาน 1 นาทีขึ้นเป็นนาที ไม่ใช่ 0.0 ชม.", ws.hoursText(1), "1 นาที");
/* ATT-CLK-01: กะเต็มหักพักเที่ยงแล้วได้ 8 ชม. */
eq("ATT-CLK-01", "กะ 09:00–18:00 หักพักเที่ยงได้ 8 ชม.", ws.workedMinutesOf(MIN(9), MIN(18), null), 480);
/* ATT-P16: ตอกออกหลังเที่ยงคืน เวลาออกน้อยกว่าเวลาเข้า ต้องนับต่อจากวันที่เข้างาน */
eq("ATT-P16", "เข้า 18:30 ออก 00:30 นับได้ 6 ชม.", ws.actualMinutesOf(MIN(18, 30), MIN(0, 30)), 360);

console.log("\n── เข้า-ออกหลายรอบในวันเดียว ──");

/* ATT-DAY-04: เข้า 14:00 ออก 14:15 · เข้า 14:45 ออก 15:00 — อยู่ในรอบรวม 30 นาที */
const twice = [
  { id: "1", type: "in", at: T(14, 0).toISOString(), note: "" },
  { id: "2", type: "out", at: T(14, 15).toISOString(), note: "" },
  { id: "3", type: "in", at: T(14, 45).toISOString(), note: "" },
  { id: "4", type: "out", at: T(15, 0).toISOString(), note: "" },
];
eq("ATT-DAY-04", "ชั่วโมงในกะไม่นับช่วงที่ออกไประหว่างรอบ",
  at.workedMsOfDay(twice, T(15, 0).getTime()) / 60_000, 30);
/* ATT-P17: ช่องของหน้าบันทึกเวลาคิดแบบ "อยู่จริง" จึงนับช่วงที่ออกไปด้วย — ต่างกันโดยตั้งใจ */
eq("ATT-P17", "ช่องอยู่จริงนับจากเข้าครั้งแรกถึงออกครั้งสุดท้าย",
  ws.actualMinutesOf(MIN(14, 0), MIN(15, 0)), 60);
/* ATT-DAY-03: รอบที่ 2 ไม่ทำให้ "มาสาย" เพิ่ม เพราะนับจากรอบแรกของวันเท่านั้น */
eq("ATT-DAY-03", "สายนับจากการเข้างานรอบแรกของวัน", ws.lateMinutes(new Date(twice[0].at)), 300);

console.log("\n── วันลาขยับเวลาเข้า-ออก ──");

/* ATT-DAY-07: ลาทั้งวัน ไม่ต้องมาทำงาน */
const full = ws.leaveWindowOf({ days: 1 });
ok("ATT-DAY-07", "ลาเต็มวันคลุมทั้งกะ", ws.isFullDayLeave(full) === true, JSON.stringify(full));
eq("ATT-DAY-07", "ลาเต็มวันไม่ต้องทำงานสักนาที", ws.requiredMinutes(full), 0);
/* ATT-DAY-08: ลาครึ่งวันเช้า → เริ่มงาน 13:00 */
const am = ws.leaveWindowOf({ days: 0.5, half: "morning" });
eq("ATT-DAY-08", "ลาครึ่งเช้าแล้วเริ่มงาน 13:00", ws.formatMinutesOfDay(ws.expectedInMinutes(am)), "13:00");
eq("ATT-DAY-08", "กะของวันนั้นเป็น 13:00–18:00",
  `${ws.formatMinutesOfDay(ws.shiftOf(am).in)}-${ws.formatMinutesOfDay(ws.shiftOf(am).out)}`, "13:00-18:00");
eq("ATT-DAY-08", "เข้า 12:50 วันลาครึ่งเช้าไม่นับว่าสาย",
  Math.max(0, MIN(12, 50) - ws.expectedInMinutes(am)), 0);
/* ATT-DAY-09: ลาครึ่งวันบ่าย → เลิกงาน 12:00 และออกตอน 12:00 ไม่ใช่ออกก่อนเวลา */
const pm = ws.leaveWindowOf({ days: 0.5, half: "afternoon" });
eq("ATT-DAY-09", "ลาครึ่งบ่ายแล้วเลิกงาน 12:00", ws.formatMinutesOfDay(ws.expectedOutMinutes(pm)), "12:00");
eq("ATT-DAY-09", "กะของวันนั้นเป็น 09:00–12:00",
  `${ws.formatMinutesOfDay(ws.shiftOf(pm).in)}-${ws.formatMinutesOfDay(ws.shiftOf(pm).out)}`, "09:00-12:00");
/* ATT-DAY-10: ลาด่วนรายชั่วโมง 09:00–10:00 → เริ่มงาน 10:00 */
const hour = ws.leaveWindowOf({ days: 0.125, startMin: MIN(9), endMin: MIN(10) });
eq("ATT-DAY-10", "ลาด่วน 09:00–10:00 แล้วเริ่มงาน 10:00", ws.formatMinutesOfDay(ws.expectedInMinutes(hour)), "10:00");
eq("ATT-DAY-10", "กะของวันนั้นเป็น 10:00–18:00",
  `${ws.formatMinutesOfDay(ws.shiftOf(hour).in)}-${ws.formatMinutesOfDay(ws.shiftOf(hour).out)}`, "10:00-18:00");
/* ATT-DAY-10 หมายเหตุ: ลาด่วนช่วงกลางวันไม่เลื่อนเวลาเข้า-ออก */
const noon = ws.leaveWindowOf({ days: 0.125, startMin: MIN(14), endMin: MIN(15) });
eq("ATT-DAY-10", "ลาด่วน 14:00–15:00 ยังเริ่มงาน 09:00", ws.formatMinutesOfDay(ws.expectedInMinutes(noon)), "09:00");
/* ลาคาบพักเที่ยง — กลับเข้างานหลังพัก ไม่ใช่ตอนลาหมดพอดี */
const toLunch = ws.leaveWindowOf({ days: 0.5, startMin: MIN(9), endMin: MIN(12, 30) });
eq("ATT-DAY-08", "ลาจบกลางคาบพักเที่ยง เริ่มงาน 13:00", ws.formatMinutesOfDay(ws.expectedInMinutes(toLunch)), "13:00");

console.log("\n── งานข้ามคืนและลืมตอกออก ──");

/* ATT-DAY-14/15: เข้างาน 18:30 เมื่อวาน ตอนตี 1 ยังถือว่ากำลังทำงาน (ไม่เกิน 12 ชม.) */
eq("ATT-DAY-14", "เพดานงานข้ามคืนคือ 12 ชั่วโมง", at.OVERNIGHT_MS / 3_600_000, 12);
const night = [{ id: "n1", type: "in", at: T(18, 30, 7).toISOString(), note: "", workDate: "2026-12-07" }];
const s1 = at.currentStatus(night, "2026-12-08", T(1, 0, 8));
ok("ATT-DAY-14", "ตี 1 ยังขึ้นว่ากำลังทำงานข้ามคืน", s1.isWorking === true && Boolean(s1.overnight),
  `กำลังทำงาน ${s1.isWorking}`);
/* ATT-DAY-16: เลย 12 ชม. = ลืมตอกออก ปุ่มต้องกลับเป็น "เข้างาน" */
const s2 = at.currentStatus(night, "2026-12-08", T(8, 0, 8));
ok("ATT-DAY-16", "เลย 12 ชม. ปุ่มกลับเป็นเข้างาน และบอกว่าค้างไว้",
  s2.isWorking === false && Boolean(s2.forgotIn), `กำลังทำงาน ${s2.isWorking} · ค้าง ${Boolean(s2.forgotIn)}`);
/* ATT-CLK-14: ใบตอกของเมื่อวานต้องไม่ทำให้วันนี้ค้างเป็น "ออกงาน" ตลอดไป */
const closed = [
  { id: "y1", type: "in", at: T(9, 0, 1).toISOString(), note: "", workDate: "2026-12-01" },
  { id: "y2", type: "out", at: T(18, 0, 1).toISOString(), note: "", workDate: "2026-12-01" },
];
eq("ATT-CLK-14", "วันใหม่เริ่มจากปุ่มเข้างานเสมอ",
  at.currentStatus(closed, "2026-12-08", T(9, 0, 8)).isWorking, false);
/* ATT-P16: ใบออกหลังเที่ยงคืนยังเป็นของวันที่เข้างาน */
eq("ATT-P16", "ใบออกหลังเที่ยงคืนผูกกับวันที่เข้างาน",
  at.workDayOf({ id: "x", type: "out", at: T(1, 0, 8).toISOString(), note: "", workDate: "2026-12-07" }),
  "2026-12-07");

console.log("\n── นับชั่วโมงเฉพาะในกะ ──");

/* ATT-CLK-09 หมายเหตุ: เข้าก่อน 09:00 เริ่มนับที่ 09:00 · อยู่เลย 18:00 นับถึงแค่ 18:00 */
eq("ATT-CLK-09", "มาถึง 08:00 เริ่มนับที่ 09:00",
  at.countableMs(T(8, 0), T(12, 0).getTime()) / 60_000, 180);
eq("ATT-CLK-09", "อยู่ถึง 20:00 นับถึงแค่ 18:00",
  at.countableMs(T(13, 0), T(20, 0).getTime()) / 60_000, 300);
eq("ATT-CLK-09", "คร่อมพักเที่ยงหักออก 1 ชั่วโมง",
  at.countableMs(T(11, 0), T(14, 0).getTime()) / 60_000, 120);

console.log();
console.log(bad ? `ไม่ผ่าน ${bad} ข้อ` : "ผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
