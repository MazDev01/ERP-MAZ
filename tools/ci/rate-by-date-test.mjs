#!/usr/bin/env node
/*
 * ชุดทดสอบ "การคิดเงินอ่านอัตราตามวันของแต่ละรายการ" (รอบที่ 508 · ADM-P04)
 *
 *   node tools/ci/rate-by-date-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * helper rate_on(key, date, default) ต้องอ่านอัตราจาก rateHistory ชุดล่าสุด
 * ที่ "วันเริ่มใช้" (at) ไม่เกิน date; ไม่มีถึงวันนั้นให้ถอยไปใช้ชุดปัจจุบัน (pay_num)
 * จึงรับประกันว่าถ้าไม่เคยเปลี่ยนอัตรา ยอดทุกคนเท่าเดิมเป๊ะ (ไม่ใช่ค่าตั้งต้น)
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).padEnd(8)} ต้องได้ ${want}`);
};

try {
  await sql.begin(async (tx) => {
    /* ตั้งอัตราปัจจุบัน + ประวัติอัตราสองช่วง (otWeekday เปลี่ยน 2 ครั้ง · fuelCar ไม่เคยเปลี่ยน) */
    await tx`update public.system_settings set data = data || ${tx.json({
      rates: { otWeekday: 3.0, fuelCar: 12 },
      rateHistory: [
        { at: "2026-01-01", rates: { otWeekday: 1.5 } },
        { at: "2026-06-01", rates: { otWeekday: 2.0 } },
      ],
    })}`;

    const rateOn = async (key, date, def) =>
      Number((await tx`select public.rate_on(${key}, ${date}::date, ${def}::numeric) r`)[0].r);

    /* ── อ่านอัตราตามวันของรายการ ── */
    check("ก่อนช่วงแรก → ถอยไปใช้อัตราปัจจุบัน", await rateOn("otWeekday", "2025-12-01", 0), 3);
    check("ในช่วงแรก (ตั้งแต่ 1 ม.ค.) ใช้ 1.5", await rateOn("otWeekday", "2026-03-01", 0), 1.5);
    check("วันเริ่มใช้ช่วงสอง (1 มิ.ย.) นับรวม ใช้ 2.0", await rateOn("otWeekday", "2026-06-01", 0), 2);
    check("หลังช่วงสอง ใช้ 2.0", await rateOn("otWeekday", "2026-07-01", 0), 2);

    /* ── คีย์ที่ไม่เคยเปลี่ยนอัตรา → ได้ค่าปัจจุบันทุกวัน (รับประกันยอดเท่าเดิม) ── */
    check("คีย์ไม่มีประวัติ ใช้ค่าปัจจุบันแม้วันในอดีต", await rateOn("fuelCar", "2026-03-01", 0), 12);
    check("คีย์ไม่มีประวัติ ใช้ค่าปัจจุบันในวันปัจจุบัน", await rateOn("fuelCar", "2026-07-01", 0), 12);

    /* ── คีย์ที่ไม่มีทั้งในประวัติและค่าปัจจุบัน → ใช้ค่าตั้งต้นที่ส่งมา ── */
    check("คีย์ที่ไม่รู้จัก ใช้ค่าตั้งต้นที่ส่งเข้ามา", await rateOn("ghostKey", "2026-07-01", 9.9), 9.9);

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK_ON_PURPOSE")) {
    console.log("ไม่ผ่าน ชุดทดสอบล้ม →", String(e.message).slice(0, 200));
    failed += 1;
  }
}

console.log(failed === 0 ? "\nครบทุกข้อ · ถอยคืนธุรกรรมแล้ว" : `\nไม่ผ่าน ${failed} ข้อ · ถอยคืนธุรกรรมแล้ว`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
