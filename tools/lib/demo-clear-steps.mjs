/*
 * ลำดับการล้างคนสาธิตออกจากฐานข้อมูล (รอบที่ 328)
 *
 * แยกไฟล์ไว้เพราะใช้สองที่ ต้องตรงกันเสมอ
 *   tools/golive-clear-demo.mjs             เครื่องมือล้างจริงตอนขึ้นระบบ
 *   tools/qa/r328/clear-demo-rehearsal.mjs  ชุดซ้อมที่ถอยคืนทุกครั้ง
 *
 * seed.sql เขียนทางล้างไว้ว่า  delete from public.employees where is_demo
 * สั่งแบบนั้นบนฐานที่มีการใช้งานแล้วล้มทันที เพราะมีตารางอ้างถึง employees
 * แบบ no action / restrict อยู่สามสิบกว่าช่อง
 *
 * แบ่งเป็นสองแบบตามว่าช่องนั้นเป็น null ได้ไหม
 *   ช่องที่ null ไม่ได้ = แถวนั้นเป็นของคนคนนั้นเอง เช่นรอยตอกบัตร ใบลา  → ลบทิ้ง
 *   ช่องที่ null ได้    = แค่บอกว่าใครเป็นคนทำรายการ เช่นใครอนุมัติ      → ล้างชื่อคนทำ
 * เลือกล้างชื่อแทนลบทิ้ง เพราะแถวพวกนั้นอาจเป็นของพนักงานจริง ลบไปจะพาของคนอื่นหายด้วย
 */

/* แถวที่เป็นของคนสาธิตเอง — ลบทิ้ง เรียงปลายทางก่อนต้นทางทีหลัง */
export const STEPS = [
  { t: "punch_sent",     c: "employee_id" },
  { t: "punches",        c: "employee_id" },
  { t: "wfh_notices",    c: "employee_id" },
  { t: "time_reviews",   c: "employee_id" },
  { t: "time_edits",     c: "employee_id" },
  { t: "payslip_lines",  c: "employee_id" },
  { t: "ot_requests",    c: "employee_id" },
  { t: "leave_requests", c: "employee_id" },
  { t: "expense_claims", c: "employee_id" },
  { t: "commissions",    c: "employee_id" },
];
/* user_accounts ลบทีหลังเสมอ จึงไม่อยู่ในรายการนี้ */

/* ช่อง "ใครเป็นคนทำรายการ" ที่ชี้มาหาทะเบียนพนักงานของคนสาธิต — ล้างชื่อคนทำ */
export const DETACH_EMP = [
  { t: "announcements",   c: "created_by" },
  { t: "attachments",     c: "uploaded_by" },
  { t: "bill_scans",      c: "by_id" },
  { t: "billing_requests", c: "by_id" },
  { t: "commissions",     c: "decided_by" },
  { t: "expense_claims",  c: "decided_by" },
  { t: "expense_claims",  c: "filed_by" },
  { t: "leave_requests",  c: "decided_by" },
  { t: "leave_requests",  c: "filed_by" },
  { t: "ot_requests",     c: "decided_by" },
  { t: "ot_requests",     c: "filed_by" },
  { t: "pay_approvals",   c: "decided_by" },
  { t: "pay_approvals",   c: "sent_by" },
  { t: "pay_periods",     c: "closed_by" },
  { t: "pay_reopens",     c: "by" },
  { t: "payruns",         c: "closed_by" },
  { t: "payslips",        c: "published_by" },
  /* ใบเสนอราคาเก็บไว้ แต่ช่องผู้ขายจะว่าง — ตอนขึ้นระบบยังไม่มีใบจริง */
  { t: "quotations",      c: "seller_id" },
  { t: "setting_log",     c: "by" },
  { t: "system_settings", c: "updated_by" },
  { t: "task_asks",       c: "by_id" },
  { t: "time_edits",       c: "edited_by" },
  { t: "time_reviews",    c: "decided_by" },
];

/* ช่องที่ชี้มาหา "บัญชีเข้าระบบ" ของคนสาธิต ทุกช่องเป็น on delete restrict */
export const DETACH_ACC = [
  { t: "audit_log",       c: "actor" },
  { t: "punches",         c: "created_by" },
  { t: "wfh_notices",     c: "created_by" },
  { t: "salary_steps",    c: "created_by" },
  { t: "review_comments", c: "by_id" },
  { t: "user_accounts",   c: "created_by" },
];

/*
 * ล้างทั้งหมดภายในธุรกรรมที่ผู้เรียกเปิดไว้
 * คืนรายการว่าแตะตารางไหนไปกี่แถว ให้ผู้เรียกเอาไปแสดงหรือตรวจเอง
 */
export async function clearDemo(tx, ids, accounts, say = () => {}) {
  const done = [];
  const hit = (name, n, word) => { if (n) { done.push([name, n]); say(`  ${word} ${name.padEnd(28)} ${n}`); } };

  /* 1. แถวที่เป็นของคนสาธิตเอง */
  for (const s of STEPS) {
    const r = await tx.unsafe(`delete from public.${s.t} where ${s.c} = any($1::uuid[])`, [ids]);
    hit(s.t, r.count, "ลบ      ");
  }

  /* 2. ปล่อยช่องผู้ทำรายการที่ชี้มาหาทะเบียนพนักงาน */
  for (const s of DETACH_EMP) {
    const r = await tx.unsafe(
      `update public.${s.t} set ${s.c} = null where ${s.c} = any($1::uuid[])`, [ids]);
    hit(`${s.t}.${s.c}`, r.count, "ล้างชื่อ");
  }

  /* 3. ปล่อยช่องผู้ทำรายการที่ชี้มาหาบัญชีเข้าระบบ แล้วลบบัญชี */
  const users = accounts.map((a) => a.user_id);
  if (users.length) {
    for (const s of DETACH_ACC) {
      const r = await tx.unsafe(
        `update public.${s.t} set ${s.c} = null where ${s.c} = any($1::uuid[])`, [users]);
      hit(`${s.t}.${s.c}`, r.count, "ล้างชื่อ");
    }
  }
  if (ids.length) {
    const r = await tx.unsafe(
      `delete from public.user_accounts where employee_id = any($1::uuid[])`, [ids]);
    hit("user_accounts", r.count, "ลบ      ");
  }
  for (const a of accounts) {
    /* บัญชีใน auth.users ต้องไปพร้อมกัน ไม่งั้นล็อกอินได้แต่ไม่มีทะเบียน */
    await tx.unsafe(`delete from auth.users where id = $1::uuid`, [a.user_id]);
    say(`  ลบบัญชี ${a.username}`);
  }

  /* 4. หัวหน้าที่ชี้มาหาคนสาธิต ต้องปล่อยก่อน แล้วค่อยลบทะเบียน */
  await tx.unsafe(`update public.employees set boss_id = null
    where boss_id = any($1::uuid[])`, [ids]);
  const r = await tx.unsafe(`delete from public.employees where id = any($1::uuid[])`, [ids]);
  hit("employees", r.count, "ลบ      ");
  return done;
}
