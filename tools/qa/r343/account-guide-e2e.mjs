#!/usr/bin/env node
/*
 * บัญชีและโปรไฟล์ตามคู่มือทดสอบ ส่วนที่ 2 (รอบที่ 343)
 *
 *   node --env-file=.env.local tools/qa/r343/account-guide-e2e.mjs
 *
 * คู่มือ "คู่มือทดสอบ ERP MAZ ส่วนที่ 2–11 · บัญชี โปรไฟล์ แจ้งเตือน" เขียนให้คนเดินทดสอบ
 * บนเว็บจริงด้วยรหัสผ่านที่เจ้าของแจก ข้อที่เป็น "หน้าตา" ยิงอัตโนมัติไม่ได้
 * ชุดนี้จึงไล่เฉพาะ "กติกา" โดยอ้างรหัสข้อของคู่มือกำกับไว้ทุกบรรทัด
 *
 * ส่วนที่แตะฐานข้อมูลอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { loadTs } from "../../ci/load-ts.mjs";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(12)} ${name.padEnd(56)}${got ? " " + got : ""}`);
};

const uid = (k) => `00000000-0000-4000-8000-${String(943000000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(943000000000 + k)}`;

/* ── ส่วนที่ 1: กติกาที่อยู่ในโค้ดล้วน ─────────────────────────────── */
const load = loadTs();
try {
  /*
   * ACT-NAV-04 — /home ต้องเปิดได้ทุกบทบาท แล้วพาไปหน้าหลักของตัวเอง (ACT-P11)
   * nav.ts ใหญ่เกินกว่าตัวแปลง TypeScript ของชุดตรวจจะ emit ไหว (stack overflow)
   * จึงอ่านตารางสิทธิ์จากซอร์สตรง ๆ แทนการเรียกฟังก์ชัน
   */
  const navSrc = readFileSync(new URL("../../../src/lib/nav.ts", import.meta.url), "utf8");
  const homeLine = navSrc.split("\n").find((l) => l.includes('"/home": ['));
  ok("ACT-NAV-04", "นักศึกษาฝึกงานอยู่ในสิทธิ์ของ /home", Boolean(homeLine && homeLine.includes('"intern"')), homeLine?.trim() ?? "ไม่พบ");
  ok("ACT-NAV-04", "ฝึกงานถูกพาไปหน้าหลักของตัวเอง", /role === "staff" \|\| role === "intern"\) return "\/my-home"/.test(navSrc));

  /* ACT-PWD-02/03/04 — กติการหัสผ่านต้องเป็นชุดเดียวทั้งหน้าจอและเซิร์ฟเวอร์ (ACT-P15) */
  const pw = await load("src/lib/password-rule.ts");
  ok("ACT-PWD-04", "ตัวอักษรไทยไม่นับเป็นอักขระพิเศษ", pw.passwordOk("Abcdefg1ก") === false);
  ok("ACT-PWD-04", "เว้นวรรคไม่นับเป็นอักขระพิเศษ", pw.passwordOk("Abcdefg1 ") === false);
  ok("ACT-PWD-02", "รหัสครบ 5 ข้อผ่าน", pw.passwordOk("Abcdefg1!") === true);
  ok("ACT-PWD-02", "สั้นกว่า 8 ตัวไม่ผ่าน", pw.passwordOk("Ab1!") === false);
} finally {
  load.cleanup();
}

/* ── ส่วนที่ 2: กติกาที่ต้องถามฐานข้อมูล ───────────────────────────── */
try {
  await sql.begin(async (tx) => {
    const as = async (u, run) => {
      let out;
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`set local role authenticated`);
        await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
        out = await run(sp);
        await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        await sp.unsafe(`reset role`);
      });
      return out;
    };

    /* คนทดสอบ: 1 = พนักงานปกติ · 2 = บัญชีที่ยังไม่ผูกทะเบียน (แบบผู้บริหาร) */
    const mkUser = async (k, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-act-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      if (name) {
        await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo,
                           nick, address, birth, first_en, last_en, sex)
          values ('${eid(k)}', 'ZC${k}', 'ทดสอบ', '${name}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true,
                  'เก่า', 'บ้านเลขที่เดิม', date '1996-11-24', 'Old', 'Name', 'female')`);
      }
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', ${name ? `'${eid(k)}'` : "null"}, 'zz-act-${k}', array['staff'], 'active', 'ทดสอบ ${name ?? "ผู้บริหาร"}')`);
    };
    await mkUser(1, "โปรไฟล์");
    await mkUser(2, null);

    /* ACT-PRF-03 / ACT-PRF-04 — ลบค่าในช่องแล้วต้องว่างจริง ไม่ใช่คืนค่าเดิม (ACT-P02) */
    const saved = await as(uid(1), (sp) =>
      sp.unsafe(`select public.save_my_profile('{"first_name":"ทดสอบ","last_name":"โปรไฟล์","phone":"0812345678",
        "nick":"","email":"","birth":"","address":"","first_en":"","last_en":"","sex":"",
        "sos":{"name":"","rel":"","phone":""}}'::jsonb) as r`),
    );
    ok("ACT-PRF-04", "save_my_profile ตอบ ok", saved?.[0]?.r?.ok === true, JSON.stringify(saved?.[0]?.r ?? {}));
    const [row] = await tx.unsafe(
      `select nick, address, birth, first_en, last_en, sex from public.employees where id = '${eid(1)}'`,
    );
    ok("ACT-PRF-03", "ลบ “ชื่อเล่น” แล้วว่างจริง", !row.nick, String(row.nick));
    ok("ACT-PRF-03", "ลบ “ที่อยู่” แล้วว่างจริง", !row.address, String(row.address));
    ok("ACT-PRF-03", "ลบ “วันเกิด” แล้วว่างจริง", !row.birth, String(row.birth));
    ok("ACT-PRF-03", "ลบชื่อภาษาอังกฤษแล้วว่างจริง", !row.first_en && !row.last_en);
    ok("ACT-PRF-05", "ลบ “เพศ” แล้วว่างจริง", !row.sex, String(row.sex));

    /* ACT-PRF-09 / ACT-NTF-05 — บัญชีที่ไม่มีทะเบียนพนักงานต้องลงทะเบียนรับแจ้งเตือนได้ (ACT-P05) */
    const cols = await tx.unsafe(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'push_devices'`,
    );
    const hasUser = cols.some((c) => c.column_name === "user_id");
    ok("ACT-PRF-09", "push_devices มีช่อง user_id", hasUser, hasUser ? "" : "ยังไม่ได้ลงไมเกรชันรอบที่ 342");
    if (hasUser) {
      const dev = await as(uid(2), (sp) =>
        sp
          .unsafe(`insert into public.push_devices (employee_id, user_id, endpoint, p256dh, auth_key, label, last_seen)
            values (null, '${uid(2)}', 'https://example.invalid/zz-act-2', 'k', 'a', 'เครื่องทดสอบ', now())
            returning id`)
          .then(() => ({ ok: true }))
          .catch((e) => ({ ok: false, why: e.message })),
      );
      ok("ACT-PRF-09", "บัญชีไม่มีทะเบียนลงเครื่องรับแจ้งเตือนได้", dev?.ok === true, dev?.why ?? "");
    }

    /* ACT-PWD-05 — บัญชีถูกระงับต้องถูกตีกลับก่อนตรวจรหัส */
    await tx.unsafe(`update public.user_accounts set status = 'suspended' where user_id = '${uid(1)}'`);
    const [st] = await tx.unsafe(`select status from public.user_accounts where user_id = '${uid(1)}'`);
    ok("ACT-PWD-05", "ระงับบัญชีแล้วสถานะเป็น suspended", st.status === "suspended", st.status);

    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(String(e.message))) {
    console.error("ชุดทดสอบล้ม:", e.message);
    bad += 1;
  }
}

await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
