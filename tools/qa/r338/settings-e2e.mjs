#!/usr/bin/env node
/*
 * ตั้งค่าระบบและตารางอ้างอิง — ใครแก้ได้ และประวัติครบไหม (รอบที่ 338)
 *
 *   node --env-file=.env.local tools/qa/r338/settings-e2e.mjs
 *
 * เส้นนี้ยังไม่เคยไล่ ค่าพวกนี้คุมทั้งระบบ — สายอนุมัติ เวลาทำงาน วันหยุด
 * โควตาลา อัตราภาษี ใครแก้ได้โดยไม่มีใครเห็น ก็เปลี่ยนผลของทุกฝ่ายได้
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)}${got ? " " + got : ""}`);
};

const ROLES = ["hr", "ceo", "gm", "acc", "staff"];
const uid = (i) => `00000000-0000-4000-8000-${String(938000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(938000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));
/* คนนอกทะเบียน — ล็อกอินได้แต่ไม่มีแถวพนักงาน */
const OUT = "00000000-0000-4000-8000-938000000099";

try {
  await sql.begin(async (tx) => {
    if (process.env.SET_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.SET_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.SET_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-set-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZS${i}', 'ทดสอบ', '${ROLES[i]}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-set-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', '${OUT}', 'authenticated', 'authenticated',
              'zz-set-out@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
    ok("ตั้งคนทำงาน 5 บทบาท + คนนอกทะเบียน", true, ROLES.join(" "));

    const asUid = async (u, stmt, params = []) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
          out = await sp.unsafe(stmt, params);
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { err = `${e.code ?? "-"} ${String(e.message).slice(0, 70)}`; }
      return err ? { err } : out;
    };
    const as = (role, stmt, params = []) => asUid(uid(R[role]), stmt, params);
    const denied = (got) => Boolean(got.err) || got.length === 0;
    const why = (got) => got.err ? `กันไว้ ${got.err}`
      : got.length === 0 ? "RLS กรองทิ้ง ไม่โดนสักแถว" : `แก้ได้ ${got.length} แถว`;

    /* ── 1. ใครแก้ค่าตั้งค่าระบบได้ ── */
    console.log("\n— ค่าตั้งค่าระบบ (system_settings) —");
    const row = (await tx.unsafe(`select id, version from public.system_settings limit 1`))[0];
    ok("มีแถวค่าตั้งค่าระบบอยู่หนึ่งแถว", Boolean(row?.id), `รุ่นที่ ${row?.version}`);

    const poke = (role) => as(role, `update public.system_settings
      set data = jsonb_set(data, '{zzTest338}', '"แก้โดย ${role}"') where id = $1 returning version`, [row.id]);
    for (const role of ["ceo", "gm", "acc", "staff"]) {
      const got = await poke(role);
      ok(`${role.padEnd(5)} แก้ค่าตั้งค่าระบบไม่ได้`, denied(got), why(got));
    }
    const outPoke = await asUid(OUT, `update public.system_settings
      set data = jsonb_set(data, '{zzTest338}', '"คนนอก"') where id = $1 returning version`, [row.id]);
    ok("คนนอกทะเบียนแก้ค่าตั้งค่าระบบไม่ได้", denied(outPoke), why(outPoke));
    const outRead = await asUid(OUT, `select count(*) n from public.system_settings`);
    ok("คนนอกทะเบียนอ่านค่าตั้งค่าระบบไม่ได้",
       Boolean(outRead.err) || Number(outRead[0].n) === 0, outRead.err ?? `อ่านได้ ${outRead[0].n} แถว`);

    const logBefore = Number((await tx.unsafe(`select count(*) n from public.setting_log`))[0].n);
    const hrPoke = await poke("hr");
    ok("ฝ่ายบุคคลแก้ค่าตั้งค่าระบบได้", !hrPoke.err && hrPoke.length === 1,
       hrPoke.err ?? `เป็นรุ่นที่ ${hrPoke[0]?.version}`);
    ok("เลขรุ่นเดินขึ้นเอง", Number(hrPoke[0]?.version) === Number(row.version) + 1,
       `${row.version} → ${hrPoke[0]?.version}`);
    const logAfter = Number((await tx.unsafe(`select count(*) n from public.setting_log`))[0].n);
    ok("แก้แล้วมีประวัติเพิ่มเองทันที", logAfter === logBefore + 1, `${logBefore} → ${logAfter}`);
    const last = (await tx.unsafe(`select by, area, before, after from public.setting_log order by at desc limit 1`))[0];
    ok("ประวัติบันทึกคนแก้และค่าก่อน/หลัง",
       last?.by === eid(R.hr) && last?.before !== null && last?.after !== null, last?.area ?? "-");

    /* ── 2. ประวัติการตั้งค่าแก้ย้อนหลังไม่ได้ ── */
    console.log("\n— ประวัติการตั้งค่า (setting_log) —");
    const editLog = await as("hr", `update public.setting_log set detail = 'ไม่ได้แก้อะไร'
      where id = (select id from public.setting_log order by at desc limit 1) returning id`);
    ok("ฝ่ายบุคคลแก้ประวัติย้อนหลังไม่ได้", denied(editLog), why(editLog));
    const dropLog = await as("hr", `delete from public.setting_log
      where id = (select id from public.setting_log order by at desc limit 1) returning id`);
    ok("ฝ่ายบุคคลลบประวัติทิ้งไม่ได้", denied(dropLog), why(dropLog));
    const fakeLog = await as("hr", `insert into public.setting_log (by, area, detail)
      values ($1::uuid, 'ตั้งค่าระบบ', 'ใส่ประวัติเอง') returning id`, [eid(R.hr)]);
    ok("ยิงประวัติปลอมเข้าตารางตรง ๆ ไม่ได้", denied(fakeLog), why(fakeLog));
    const seeLog = await as("staff", `select count(*) n from public.setting_log`);
    ok("พนักงานทั่วไปอ่านประวัติการตั้งค่าไม่ได้",
       Boolean(seeLog.err) || Number(seeLog[0].n) === 0, seeLog.err ?? `อ่านได้ ${seeLog[0].n} แถว`);

    /* ── 3. ตารางอ้างอิงที่คุมทั้งระบบ ── */
    console.log("\n— ตารางอ้างอิง (ใครแก้ได้) —");
    const WRITES = {
      holidays: `insert into public.holidays (on_date, name) values (date '2099-01-01', 'วันหยุดทดสอบ 338') returning on_date`,
      leave_types: `insert into public.leave_types (code, label, paid) values ('zz338', 'ลาทดสอบ', true) returning code`,
      work_hours: `update public.work_hours set grace_min = grace_min + 5 returning position`,
      approval_routes: `update public.approval_routes set approver_role = 'ceo' returning kind`,
      expense_kind_routes: `update public.expense_kind_routes set approver = 'ceo' returning kind`,
      request_rights: `update public.request_rights set allowed = not allowed returning kind`,
      work_areas: `update public.work_areas set radius_m = radius_m + 100 returning id`,
      ss_wage_bands: `update public.ss_wage_bands set wage_ceiling = wage_ceiling returning from_date`,
      salary_steps: `update public.salary_steps set salary = salary returning id`,
    };

    for (const [table, stmt] of Object.entries(WRITES)) {
      const staff = await as("staff", stmt);
      const ceo = await as("ceo", stmt);
      ok(`${table.padEnd(20)} พนักงานทั่วไปแก้ไม่ได้`, denied(staff), why(staff));
      ok(`${table.padEnd(20)} ซีอีโอแก้ไม่ได้ (เป็นงานฝ่ายบุคคล)`, denied(ceo), why(ceo));
    }

    /* ── 4. แก้ตารางอ้างอิงแล้วต้องมีร่องรอยในฐานข้อมูลเสมอ ── */
    console.log("\n— ร่องรอยของการแก้ตารางอ้างอิง —");
    const [fn] = await tx.unsafe(`select pg_get_functiondef(p.oid) d from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'audit_ref_change'`);
    const fixed = Boolean(fn?.d);
    console.log(fixed ? "(ด่านของรอบที่ 338 อยู่บนฐานแล้ว)" : "(ยังไม่มีด่านของรอบที่ 338 บนฐาน)");

    for (const [table, stmt] of Object.entries(WRITES)) {
      const n0 = Number((await tx.unsafe(
        `select count(*) n from public.audit_log where action = 'ref_change' and detail->>'table' = $1`, [table]))[0].n);
      const got = await as("hr", stmt);
      if (got.err || got.length === 0) {
        console.log(`  ${table.padEnd(20)} ฝ่ายบุคคลแก้ตรง ๆ ไม่ได้ (${why(got)})`);
        continue;
      }
      const n1 = Number((await tx.unsafe(
        `select count(*) n from public.audit_log where action = 'ref_change' and detail->>'table' = $1`, [table]))[0].n);
      ok(fixed ? `${table.padEnd(20)} แก้แล้วมีร่องรอยในฐานข้อมูล`
               : `${table.padEnd(20)} (ก่อนแก้) ไม่มีร่องรอยในฐานข้อมูล`,
         fixed ? n1 > n0 : n1 === n0, `${n0} → ${n1}`);
    }

    if (fixed) {
      const last = (await tx.unsafe(`select actor, detail from public.audit_log
        where action = 'ref_change' order by at desc, id desc limit 1`))[0];
      ok("ร่องรอยเก็บคนแก้และค่าก่อน/หลังครบ",
         last?.actor === uid(R.hr) && last?.detail?.before !== undefined && last?.detail?.after !== undefined,
         `${last?.detail?.table} ${last?.detail?.op}`);
      const seeAudit = await as("staff", `select count(*) n from public.audit_log where action = 'ref_change'`);
      ok("พนักงานทั่วไปอ่านร่องรอยไม่ได้",
         Boolean(seeAudit.err) || Number(seeAudit[0].n) === 0,
         seeAudit.err ? `กันไว้ ${seeAudit.err}` : `อ่านได้ ${seeAudit[0].n} แถว`);
      const fakeAudit = await as("hr", `insert into public.audit_log (actor, action, detail)
        values ($1::uuid, 'ref_change', '{}'::jsonb) returning id`, [uid(R.hr)]);
      ok("ใส่ร่องรอยปลอมเองไม่ได้", denied(fakeAudit), why(fakeAudit));
      const dropAudit = await as("hr", `delete from public.audit_log
        where action = 'ref_change' returning id`);
      ok("ลบร่องรอยทิ้งไม่ได้", denied(dropAudit), why(dropAudit));
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (!String(e.message).includes("__rollback__")) {
    console.error("พัง:", e.message);
    bad += 1;
  }
}
await sql.end();
console.log(bad === 0 ? "\nครบทุกข้อ (ถอยคืนธุรกรรมแล้ว)" : `\nไม่ผ่าน ${bad} ข้อ (ถอยคืนธุรกรรมแล้ว)`);
process.exit(bad === 0 ? 0 : 1);
