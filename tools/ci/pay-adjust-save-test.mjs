#!/usr/bin/env node
/*
 * บันทึกกล่องค่าตอบแทนโดยไม่ได้แก้อะไร ต้องไม่ล้างลายเซ็นของ CEO (#29 · รอบที่ 306)
 *
 *   node tools/ci/pay-adjust-save-test.mjs
 *
 * ฐานข้อมูลถือว่าการลบหรือเพิ่มรายการปรับปรุงหลังส่งยอดคือการแก้ยอด (รอบที่ 301)
 * หน้าเว็บเดิมลบแล้วใส่ใหม่ทั้งชุดทุกครั้งที่กดบันทึก การอนุมัติจึงโมฆะทั้งที่ไม่มีอะไรเปลี่ยน
 */
import { loadApp } from "./lib-fake-supabase.mjs";

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(60)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

const stored = [
  { id: "a1", amount: 500, why: "ค่าเดินทาง" },
  { id: "a2", amount: -200, why: "หักของเสียหาย" },
  { id: "a3", amount: -200, why: "หักของเสียหาย" },
];
const app = loadApp({
  answer: (c) => {
    if (c.table === "employees") return { data: [{ id: "u1", emp_no: "E01", first_name: "ก", last_name: "ข" }], error: null };
    if (c.table === "pay_extras") return { data: [{ month: "2026-10" }], error: null };
    if (c.table === "pay_adjusts") return { data: stored, error: null };
  },
});
const { saveExtraRemote } = await app.load("lib/supabase/hr-review.ts");

/* บันทึกหนึ่งครั้ง แล้วบอกว่าสั่งลบแถวไหนและเพิ่มแถวไหน */
async function save(adjust) {
  const from = app.calls.length;
  const res = await saveExtraRemote("2026-10", "E01", { incentive: 0, allowance: 0, adjust });
  const mine = app.calls.slice(from).filter((c) => c.table === "pay_adjusts");
  const op = (name) => mine.flatMap((c) => c.ops.filter(([o]) => o === name));
  return {
    ok: res.ok,
    deletes: op("delete").length,
    gone: op("in").flatMap(([, , ids]) => ids).sort().join(),
    added: op("insert").flatMap(([, rows]) => rows).map((r) => `${r.amount}:${r.why}`).join(),
  };
}

const same = [
  { amt: 500, why: "ค่าเดินทาง" },
  { amt: -200, why: "หักของเสียหาย" },
  { amt: -200, why: "หักของเสียหาย" },
];

let r = await save(same);
check("ไม่ได้แก้อะไร ไม่สั่งลบรายการปรับปรุง", r.deletes, 0);
check("ไม่ได้แก้อะไร ไม่เพิ่มรายการซ้ำ", r.added, "");
r = await save([same[2], same[0], same[1]]);
check("สลับลำดับอย่างเดียวไม่ใช่การแก้", `${r.deletes}/${r.added}`, "0/");

r = await save([same[0], same[1]]);
check("ลบรายการซ้ำหนึ่งใบ ลบแถวเดียว", r.gone, "a3");
check("ลบรายการ ไม่เพิ่มของเก่ากลับเข้าไป", r.added, "");

r = await save([...same, { amt: 100, why: " โบนัส " }]);
check("เพิ่มรายการใหม่ เพิ่มเฉพาะใบใหม่", `${r.deletes}/${r.added}`, "0/100:โบนัส");

r = await save([{ amt: 600, why: "ค่าเดินทาง" }, same[1], same[2]]);
check("แก้จำนวนเงิน ลบใบเดิม", r.gone, "a1");
check("แก้จำนวนเงิน เพิ่มใบใหม่", r.added, "600:ค่าเดินทาง");

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
