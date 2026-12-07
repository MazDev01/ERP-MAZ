/*
 * ทดลองยื่นใบในฐานะผู้ใช้คนหนึ่ง แล้วถอยคืนเสมอ — ใช้ร่วมกันทั้งชุดทดสอบและสคริปต์พิสูจน์
 *
 * แยกผลเป็นสามอย่าง ห้ามรวมกัน
 *   ok      ใส่ได้ (แถวที่ใส่ถูกถอยคืนด้วย rollback to savepoint ทุกครั้ง ไม่เคย release)
 *   blocked ถูกกันด้วยกติกาแถว — นับได้เฉพาะ SQLSTATE 42501 เท่านั้น
 *   broken  error อย่างอื่นทั้งหมด = เทสต์พัง เช่น
 *             42703 ชื่อคอลัมน์ผิด · 25P02 ธุรกรรมเสียมาก่อน · 25006 ธุรกรรมอ่านอย่างเดียว
 *             P0001 ทริกเกอร์ raise · 23503 FK · 23514 check
 *           ต้องรายงานว่าพัง ห้ามนับว่าถูกกัน
 *
 * ที่ต้องเข้มขนาดนี้เพราะ 7 ธ.ค. 2569 เคยนับ error อื่นเป็น "ถูกกัน" แล้วรายงานผิดไปแล้ว
 */
export const BLOCKED_BY_RLS = "42501";

export async function tryInsert(tx, userId, stmt) {
  let inserted = false;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(
        `select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`,
      );
      await sp.unsafe(stmt);
      inserted = true;
      await sp.unsafe(`reset role`);
      throw new Error("__undo__");
    });
  } catch (e) {
    if (!String(e.message).includes("__undo__")) {
      const code = e.code || "";
      const message = String(e.message).split("\n")[0].slice(0, 90);
      if (code === BLOCKED_BY_RLS) return { ok: false, blocked: true, code, message };
      return { ok: false, broken: true, code, message };
    }
  }
  return { ok: inserted, blocked: false };
}
