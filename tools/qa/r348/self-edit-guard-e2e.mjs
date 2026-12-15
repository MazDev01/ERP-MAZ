#!/usr/bin/env node
/*
 * ฝ่ายบุคคลแก้เงินเดือน/ตำแหน่งของตัวเองไม่ได้ + ประทับชื่อคนแก้ล่าสุด
 * คู่มือทดสอบ HRM-P04 / HRM-P28 (รอบที่ 348)
 *
 *   node --env-file=.env.local tools/qa/r348/self-edit-guard-e2e.mjs
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 * ห้ามเอาไฟล์ไมเกรชันมารันในธุรกรรมนี้ — ไฟล์ไมเกรชันของโปรเจคห่อด้วย begin/commit
 * ตัวฟังก์ชันที่แก้จึงคัดมาไว้ในไฟล์นี้ตรง ๆ (ต้องตรงกับ 20261215140001_round348_self_edit_and_editor.sql)
 */
import postgres from "postgres";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(9)} ${name.padEnd(58)}${got ? " " + got : ""}`);
};

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(948300000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(948300000000 + k)}`;
const HRM = 1, OTHER = 2;

const FIXED = `
create or replace function public.guard_self_pay()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare
  v_me uuid := public.my_employee_id();
begin
  if auth.uid() is null or v_me is null then
    return new;
  end if;
  if tg_table_name = 'salary_steps' then
    if new.employee_id = v_me then
      raise exception 'own_salary' using errcode = 'P0001',
        hint = 'ปรับเงินเดือนหรือตำแหน่งของตัวเองไม่ได้ ให้ผู้บริหารเป็นคนทำให้';
    end if;
    return new;
  end if;
  if new.id = v_me
     and (new.position is distinct from old.position
          or new.pos_key is distinct from old.pos_key
          or new.pos_more is distinct from old.pos_more
          or new.emp_type is distinct from old.emp_type) then
    raise exception 'own_position' using errcode = 'P0001',
      hint = 'เปลี่ยนตำแหน่งหรือประเภทการจ้างของตัวเองไม่ได้ ให้ผู้บริหารเป็นคนทำให้';
  end if;
  return new;
end $function$;

drop trigger if exists salary_steps_self_guard on public.salary_steps;
create trigger salary_steps_self_guard
  before insert on public.salary_steps
  for each row execute function public.guard_self_pay();

drop trigger if exists employees_self_position_guard on public.employees;
create trigger employees_self_position_guard
  before update on public.employees
  for each row execute function public.guard_self_pay();

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path to '' as $function$
begin
  new.updated_at := now();
  if tg_table_name = 'employees' and auth.uid() is not null then
    new.edited_by := coalesce(public.my_employee_id(), new.edited_by);
  end if;
  return new;
end $function$;`;

/* ลองคำสั่งใน savepoint — ติดด่านแล้วธุรกรรมใหญ่จะได้ไม่พัง */
let mark = 0;
const refused = async (tx, job) => {
  const sp = `sp${(mark += 1)}`;
  await tx.unsafe(`savepoint ${sp}`);
  try {
    await job();
    await tx.unsafe(`release savepoint ${sp}`);
    return "";
  } catch (e) {
    await tx.unsafe(`rollback to savepoint ${sp}`);
    return String(e.message || e);
  }
};

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-self-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZS${k}', 'ทดสอบ', '${name}', '${role}', '${role}', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-self-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(HRM, "hr", "บุคคล");
    await mk(OTHER, "staff", "ทีมงาน");
    ok("เตรียม", "ฝ่ายบุคคลหนึ่งคน และทีมงานอีกหนึ่งคน", true);

    const beHr = async () => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(HRM)}","role":"authenticated"}', true)`);
    };
    const beOwner = async () => {
      await tx.unsafe(`reset role`);
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
    };

    /* ── ของเดิม ── */
    await beHr();
    const before = await refused(tx, () =>
      tx.unsafe(`insert into public.salary_steps (employee_id, effective, position, salary, note)
                 values ('${eid(HRM)}', date '2026-12-01', 'hr', 99999, 'ทดสอบ')`),
    );
    ok("HRM-P04", "ของเดิม: ฝ่ายบุคคลขึ้นเงินเดือนให้ตัวเองได้", before === "", before || "ไม่มีด่าน");

    await beOwner();
    await tx.unsafe(`delete from public.salary_steps where employee_id = '${eid(HRM)}'`);
    await tx.unsafe(FIXED);

    /* ── หลังแก้ ── */
    await beHr();
    const own = await refused(tx, () =>
      tx.unsafe(`insert into public.salary_steps (employee_id, effective, position, salary, note)
                 values ('${eid(HRM)}', date '2026-12-01', 'hr', 99999, 'ทดสอบ')`),
    );
    ok("HRM-P04", "ขึ้นเงินเดือนให้ตัวเองไม่ได้", /own_salary/.test(own), own.slice(0, 40));

    const pos = await refused(tx, () =>
      tx.unsafe(`update public.employees set position = 'gm', pos_key = 'gm' where id = '${eid(HRM)}'`),
    );
    ok("HRM-P04", "เปลี่ยนตำแหน่งของตัวเองไม่ได้", /own_position/.test(pos), pos.slice(0, 40));

    const type = await refused(tx, () =>
      tx.unsafe(`update public.employees set emp_type = 'probat' where id = '${eid(HRM)}'`),
    );
    /* ด่านรอบจ่าย (employees_pay_group_guard) ทำงานก่อนตามลำดับชื่อทริกเกอร์
       ติดด่านไหนก็ได้ ขอให้เปลี่ยนประเภทการจ้างของตัวเองไม่สำเร็จ */
    ok("HRM-P04", "เปลี่ยนประเภทการจ้างของตัวเองไม่ได้", /own_position|pay_group_locked/.test(type), type.slice(0, 40));

    const mine = await refused(tx, () =>
      tx.unsafe(`update public.employees set phone = '0800000000' where id = '${eid(HRM)}'`),
    );
    ok("HRM-P04", "ช่องอื่นของตัวเอง (เบอร์โทร) ยังแก้ได้เหมือนเดิม", mine === "", mine.slice(0, 40));

    const other = await refused(tx, () =>
      tx.unsafe(`insert into public.salary_steps (employee_id, effective, position, salary, note)
                 values ('${eid(OTHER)}', date '2026-12-01', 'staff', 30000, 'ทดสอบ')`),
    );
    ok("HRM-P04", "ขึ้นเงินเดือนให้คนอื่นยังทำได้เหมือนเดิม", other === "", other.slice(0, 40));

    const otherPos = await refused(tx, () =>
      tx.unsafe(`update public.employees set position = 'pm', pos_key = 'pm' where id = '${eid(OTHER)}'`),
    );
    ok("HRM-P04", "เปลี่ยนตำแหน่งให้คนอื่นยังทำได้เหมือนเดิม", otherPos === "", otherPos.slice(0, 40));

    /* ── ชื่อคนแก้ล่าสุด ── */
    const [who] = await tx.unsafe(`select edited_by, updated_at from public.employees where id = '${eid(OTHER)}'`);
    ok("HRM-P28", "ประทับชื่อคนแก้ล่าสุดให้เอง", who.edited_by === eid(HRM),
      `edited_by=${String(who.edited_by).slice(-4)} (ฝ่ายบุคคล=${eid(HRM).slice(-4)})`);

    await beOwner();
    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(String(e.message))) {
    console.error("ไม่ผ่าน  ทำงานไม่จบ:", e.message);
    bad += 1;
  }
}
await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
