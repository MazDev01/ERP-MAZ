#!/usr/bin/env node
/*
 * ทุกบทบาท "กดทำ" อะไรได้บ้าง — ตรวจบนฐานจริงในธุรกรรมที่ถอยคืน (รอบที่ 323)
 *
 *   node --env-file=.env.local tools/qa/r323/role-actions-db.mjs
 *
 * รอบที่ 318 ตรวจว่าใคร "เห็น" อะไรได้ (กติกาแถว)
 * รอบที่ 322 ตรวจว่าใคร "เข้าหน้าไหน" ได้ (เมนูบนหน้าจอ)
 * รอบนี้ตรวจชั้นที่เหลือ คือใคร "สั่งงานอะไร" ได้ — ด่านในตัวฟังก์ชันเอง
 * ชั้นนี้สำคัญที่สุด เพราะคนที่ยิง API ตรงไม่ผ่านหน้าจอจะเจอด่านนี้เป็นด่านเดียว
 *
 * สร้างบัญชีชั่วคราวของทุกบทบาทในธุรกรรมเดียวแล้วถอยคืนทั้งหมด
 * จึงไม่ต้องใช้รหัสผ่านของใคร และไม่เหลืออะไรในระบบ
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(62)}${pass ? "" : " — " + why}`);
};

const ROLES = ["hr", "sales", "acc", "pm", "staff", "ceo", "gm", "ps", "intern", "maid"];
const uid = (i) => `00000000-0000-4000-8000-${String(910000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(910000000000 + i)}`;

/* ข้อความที่ฟังก์ชันตอบเมื่อ "ไม่มีสิทธิ์" — ไม่ผูกกับคำใดคำเดียว เผื่อฟังก์ชันใช้คำต่างกัน */
const DENIED = new Set(["not_hr", "denied", "not_gm", "not_ceo", "not_pm", "no_right", "forbidden"]);

/*
 * งานที่ตรวจ · ใครสั่งได้ตามที่ตั้งใจ (อ่านจากตัวฟังก์ชันบนฐานจริง)
 * อาร์กิวเมนต์ทุกตัวเลือกให้ "ไม่มีผลจริง" ไว้แล้ว — ชี้ไปที่ข้อมูลที่ไม่มีอยู่
 * บทบาทที่สั่งได้จึงจะตกไปที่เหตุผลอื่น เช่น not_pending หรือ empty ซึ่งไม่ใช่เรื่องสิทธิ์
 */
const ACTIONS = [
  /*
   * ใช้เดือนในอนาคตกับกลุ่มจริง ('month') — บทบาทที่สั่งได้จะตกที่ not_due ไม่ใช่ปิดรอบจริง
   * pay_periods.pay_group รับแค่ month กับ day ถ้าใส่ชื่อมั่วฟังก์ชันจะพังด้วย 23514
   */
  ["ปิดรอบเงินเดือน", ["hr"],
   (t, o) => t.unsafe(`select public.close_period('2027-12', 'month', '{}'::jsonb) r`)],
  ["เปิดรอบที่ปิดไปแล้ว", ["hr"],
   (t, o) => t.unsafe(`select public.reopen_period('2027-12', 'month', 'เหตุผลทดสอบสิทธิ์') r`)],
  ["แก้ตารางค่าประกันสังคม", ["hr"],
   (t, o) => t.unsafe(`select public.ss_bands_set('[]'::jsonb) r`)],
  ["เติมเวลาตอกบัตรให้คนอื่น", ["hr"],
   (t, o) => t.unsafe(`select public.hr_fill_punch('${o}', 'in', date '2026-11-10', '08:00', 'เหตุผลทดสอบสิทธิ์') r`)],
  ["ลบเวลาตอกบัตร", ["hr", "ceo"],
   (t, o) => t.unsafe(`select public.hr_remove_punch('00000000-0000-4000-a000-910000000000', 'เหตุผลทดสอบสิทธิ์') r`)],
  ["บันทึกวันลาแทนพนักงาน", ["hr"],
   (t, o) => t.unsafe(`select public.hr_record_leave('${o}', 'ลาพักร้อน', date '2026-11-10', date '2026-11-10', 1, 'เหตุผลทดสอบสิทธิ์') r`)],
  ["เซ็นค่าคอมมิชชัน", ["gm", "ceo"],
   (t, o) => t.unsafe(`select public.commission_decide('00000000-0000-4000-a000-910000000001', true, 'ทดสอบสิทธิ์') r`)],
  ["เปิดโปรเจคใหม่", ["pm", "gm", "ceo"],
   (t, o) => t.unsafe(`select public.pm_project_create('{}'::jsonb) r`)],
];

try {
  await sql.begin(async (tx) => {
    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-act-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZA${i}', 'ทดสอบ', 'สั่งงาน', '${ROLES[i]}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-act-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("สร้างบัญชีทดสอบครบทุกบทบาท",
       String((await tx.unsafe(`select count(*) n from public.user_accounts where username like 'zz-act-%'`))[0].n) === String(ROLES.length));

    /* เรียกฟังก์ชันในนามบทบาทหนึ่ง แล้วคืนค่า reason ที่ฟังก์ชันตอบ */
    const reasonAs = async (i, call) => {
      let reason = null;
      const other = eid((i + 1) % ROLES.length);
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(i)}","role":"authenticated"}', true)`);
          const rows = await call(sp, other);
          const r = rows?.[0]?.r ?? {};
          reason = r.ok === false ? String(r.reason ?? "") : "__ok__";
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { reason = `__error__:${e.code ?? e.message}`; }
      return reason;
    };

    for (const [label, allowed, call] of ACTIONS) {
      console.log(`\n— ${label} · ตั้งใจให้สั่งได้เฉพาะ ${allowed.join(" ")} —`);
      for (let i = 0; i < ROLES.length; i += 1) {
        const reason = await reasonAs(i, call);
        const blocked = DENIED.has(reason);
        const mayDo = allowed.includes(ROLES[i]);
        /* ฟังก์ชันพังกลางคันไม่นับว่าผ่าน ไม่ว่าบทบาทไหน — กันผลลวงจาก error ที่ไม่ใช่เรื่องสิทธิ์ */
        if (reason.startsWith("__error__")) {
          ok(`${ROLES[i].padEnd(7)} เรียกแล้วไม่พังกลางคัน`, false, `ฟังก์ชันพัง ${reason}`);
        } else if (mayDo) {
          /* บทบาทที่สั่งได้ต้องไม่โดนด่านสิทธิ์ · จะตกที่เหตุผลอื่นหรือทำสำเร็จก็ได้ */
          ok(`${ROLES[i].padEnd(7)} สั่งได้ (ไม่โดนด่านสิทธิ์) · ตอบ ${reason}`, !blocked, `โดนด่านสิทธิ์ตอบ ${reason}`);
        } else {
          ok(`${ROLES[i].padEnd(7)} ถูกกัน`, blocked, `ไม่ถูกกัน ตอบ ${reason}`);
        }
      }
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = (await sql`select count(*) n from public.user_accounts where username like 'zz-act-%'`)[0].n;
ok("\nถอยคืนแล้วไม่มีบัญชีทดสอบค้าง", String(left) === "0", `เหลือ ${left}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: ด่านสิทธิ์ในตัวฟังก์ชันเป็นไปตามที่ตั้งใจทุกข้อ" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
