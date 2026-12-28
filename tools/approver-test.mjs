#!/usr/bin/env node
/*
 * ชุดทดสอบถอยหลังของ my_approver — "ใบของคนนี้ไปถึงใคร"
 *
 * ใช้ก่อนลง migration ทุกรอบที่แตะสายอนุมัติ และใช้ใน CI ได้
 *   node tools/approver-test.mjs --url <ที่อยู่ฐานข้อมูล>
 *   node tools/approver-test.mjs --url <...> --write-snapshot   (บันทึกตารางอ้างอิงใหม่)
 *
 * สามชุด
 *   1. ใบเบิกที่ยังเป็นร่าง มีค่ารับรองลูกค้า   → ต้องไปถึงผู้บริหาร   (รอบที่ 269)
 *   2. ใบเบิกที่ยังเป็นร่าง ไม่มีแถวเลย         → ต้องไปตามตำแหน่ง     (รอบที่ 269)
 *   3. ใบลาและโอทีของทุกคน                     → ต้องตรงกับตารางอ้างอิงที่เก็บไว้
 *   4. สิทธิ์ยื่นใบ ทุกบทบาท × ทุกประเภทใบ      → ต้องยื่นได้หรือถูกปฏิเสธตามตาราง request_rights
 *      และตาราง request_rights ต้องตรงกับ src/lib/request-rights.json ตัวต่อตัว (รอบที่ 270)
 *
 * ไม่เขียนอะไรลงฐานข้อมูล ทุกคำสั่งเป็นการอ่านและเรียกฟังก์ชันเท่านั้น
 * จบแล้วคืนรหัส 0 เมื่อผ่านครบ และ 1 เมื่อมีข้อไหนพลาด
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { tryInsert } from "./ci/try-insert.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SNAP = path.join(HERE, "approver-snapshot.json");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const WRITE = process.argv.includes("--write-snapshot");
const IN_CI = !!process.env.CI && process.env.CI !== "false";

/* ตารางอ้างอิงต้องแก้ด้วยมือแล้ว commit แยก ไม่ใช่ให้เครื่องเขียนทับเองตอน deploy */
if (WRITE && IN_CI) {
  console.error("ปฏิเสธ: ห้ามใช้ --write-snapshot ใน CI — อัปเดตตารางอ้างอิงด้วยมือแล้ว commit แยก");
  process.exit(2);
}
const URL_IN = arg("--url") || process.env.DB_URL;
const SNAP = arg("--snapshot") ? path.resolve(arg("--snapshot")) : DEFAULT_SNAP;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

/* เรียกฟังก์ชันในฐานะผู้ใช้คนนั้น ๆ ถ้าคำสั่งพังให้ savepoint ถอยเอง ธุรกรรมจะได้ไม่ค้าง */
async function asUser(tx, userId, stmt) {
  let out;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(
        `select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`,
      );
      out = { ok: true, r: (await sp.unsafe(stmt))[0].r };
      await sp.unsafe(`reset role`);
    });
  } catch (e) {
    out = { ok: false, err: `${e.code || ""} ${e.message}`.trim() };
  }
  return out;
}

const lines = [];
let failed = 0;
const say = (s) => { lines.push(s); console.log(s); };
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  say(`${ok ? "ผ่าน " : "ไม่ผ่าน"} ${name}  ได้ ${got} · ต้องได้ ${want}`);
  return ok;
};

try {
  await sql.begin(async (tx) => {
    const people = await tx`
      select e.emp_no, e.id as emp, a.username, a.user_id,
             coalesce(nullif(e.pos_key,''), e.position) as pos
        from public.employees e
        join public.user_accounts a on a.employee_id = e.id
       where e.status='active' and a.status='active' and a.user_id is not null
       order by a.username`;
    if (!people.length) throw new Error("ไม่พบพนักงานที่มีบัญชีในฐานข้อมูลนี้");

    /* ── ชุดที่ 1 และ 2: ใบเบิกที่ยังเป็นร่างของฝ่ายขาย ── */
    /* หาคนที่ตำแหน่งเป็นฝ่ายขาย — ใช้ได้ทั้งทะเบียนจริงและข้อมูลจำลองของ CI */
    const sales = people.find((p) => p.pos === "sales") || people[0];
    say(`ใบเบิกที่ยังไม่ได้ยื่น — บัญชี ${sales.username} ตำแหน่ง ${sales.pos} เดือน 2026-12`);

    const withKinds = await asUser(tx, sales.user_id,
      `select public.my_approver('expense','2026-12', array['ค่ารับรองลูกค้า']) r`);
    if (!withKinds.ok) {
      failed += 1;
      say(`ไม่ผ่าน มีค่ารับรองลูกค้า  เรียกฟังก์ชันไม่ได้ → ${withKinds.err}`);
    } else {
      check("มีค่ารับรองลูกค้า", withKinds.r.role, "ceo");
    }

    const noKinds = await asUser(tx, sales.user_id,
      `select public.my_approver('expense','2026-12', array[]::text[]) r`);
    if (!noKinds.ok) {
      failed += 1;
      say(`ไม่ผ่าน ไม่มีแถวเลย      เรียกฟังก์ชันไม่ได้ → ${noKinds.err}`);
    } else {
      check("ไม่มีแถวเลย     ", noKinds.r.role, "gm");
    }

    /* ── ชุดที่ 2.5: ใบร่างค้างในระบบมีค่ารับรองลูกค้า แต่หน้าจอลบออกหมดแล้วส่ง [] (รายงานปัญหา APV-P26) ──
       ต้องไปตามตำแหน่ง (gm) ไม่ใช่ย้อนไปอ่านแถวเดิมในระบบแล้วเด้งเป็นผู้บริหาร
       ใช้เดือน 2024-06 (อยู่ในหน้าต่างที่ตัวกันเดือนยอม ย้อนหลังไม่เกินสามปี)
       ลบใบเดิมของเดือนนี้ก่อนกันชนกับข้อมูลจำลอง · insert แล้วถอยคืนตอนจบ tx */
    await tx`delete from public.expense_claims where employee_id = ${sales.emp} and month = '2024-06'`;
    const [staleClaim] = await tx`
      insert into public.expense_claims (employee_id, month, status)
      values (${sales.emp}, '2024-06', 'draft') returning id`;
    await tx`
      insert into public.expense_other_rows (claim_id, kind, amount)
      values (${staleClaim.id}, 'ค่ารับรองลูกค้า', 100)`;

    const staleEmpty = await asUser(tx, sales.user_id,
      `select public.my_approver('expense','2024-06', array[]::text[]) r`);
    if (!staleEmpty.ok) {
      failed += 1;
      say(`ไม่ผ่าน ใบค้าง ส่ง []   เรียกฟังก์ชันไม่ได้ → ${staleEmpty.err}`);
    } else {
      check("ใบค้าง ส่ง []   ", staleEmpty.r.role, "gm");
    }

    const staleNull = await asUser(tx, sales.user_id,
      `select public.my_approver('expense','2024-06') r`);
    if (!staleNull.ok) {
      failed += 1;
      say(`ไม่ผ่าน ใบค้าง ไม่ส่งลิสต์ เรียกฟังก์ชันไม่ได้ → ${staleNull.err}`);
    } else {
      check("ใบค้าง ไม่ส่งลิสต์", staleNull.r.role, "ceo");
    }

    /* ── ชุดที่ 3: ใบลาและโอทีของทุกคน เทียบกับตารางอ้างอิง ── */
    say("");
    const now = {};
    for (const w of people) {
      const lv = await asUser(tx, w.user_id, `select public.my_approver('leave') r`);
      const ot = await asUser(tx, w.user_id, `select public.my_approver('ot') r`);
      now[w.username] = {
        pos: w.pos,
        leave: lv.ok ? lv.r.role ?? lv.r.reason : "เรียกไม่ได้",
        ot: ot.ok ? ot.r.role ?? ot.r.reason : "เรียกไม่ได้",
      };
    }

    if (WRITE) {
      fs.writeFileSync(SNAP, JSON.stringify(now, null, 2) + "\n");
      say(`บันทึกตารางอ้างอิงใหม่แล้ว ${Object.keys(now).length} บัญชี → ${SNAP}`);
    } else if (!fs.existsSync(SNAP)) {
      failed += 1;
      say(`ไม่ผ่าน ไม่มีตารางอ้างอิงที่ ${SNAP} — สร้างด้วย --write-snapshot ก่อน`);
    } else {
      const want = JSON.parse(fs.readFileSync(SNAP, "utf8"));
      const names = [...new Set([...Object.keys(want), ...Object.keys(now)])].sort();
      say("ใบลาและโอทีของแต่ละบัญชี เทียบกับตารางอ้างอิง");
      for (const u of names) {
        const a = want[u];
        const bNow = now[u];
        if (!a) { failed += 1; say(`ไม่ผ่าน ${u.padEnd(13)} มีบัญชีเพิ่มเข้ามา ไม่มีในตารางอ้างอิง`); continue; }
        if (!bNow) { failed += 1; say(`ไม่ผ่าน ${u.padEnd(13)} หายไปจากฐานข้อมูล`); continue; }
        const ok = a.leave === bNow.leave && a.ot === bNow.ot;
        if (!ok) failed += 1;
        say(`${ok ? "ผ่าน " : "ไม่ผ่าน"} ${u.padEnd(13)} ตำแหน่ง ${String(bNow.pos).padEnd(8)} ` +
          `ลา=${bNow.leave} โอที=${bNow.ot}${ok ? "" : `  ← อ้างอิงไว้ ลา=${a.leave} โอที=${a.ot}`}`);
      }
    }

    /* ── ชุดที่ 4: สิทธิ์ยื่นใบ ทุกบทบาท × ทุกประเภทใบ ── */
    say("");
    say("สิทธิ์ยื่นใบ — ตาราง request_rights ต้องตรงกับ src/lib/request-rights.json");
    const wantRights = JSON.parse(fs.readFileSync(path.join(HERE, "..", "src", "lib", "request-rights.json"), "utf8"));
    const haveRights = await tx`select kind, role, allowed from public.request_rights order by kind, role`;
    const inDb = new Map(haveRights.map((r) => [`${r.kind}|${r.role}`, r.allowed]));
    let mismatch = 0;
    for (const kind of Object.keys(wantRights)) {
      if (kind.startsWith("_")) continue;
      for (const [role, want] of Object.entries(wantRights[kind])) {
        const got = inDb.get(`${kind}|${role}`);
        if (got !== want) {
          mismatch += 1;
          say(`ไม่ผ่าน ${kind} × ${role} ในไฟล์ ${want} · ในฐานข้อมูล ${got === undefined ? "ไม่มีแถว" : got}`);
        }
        inDb.delete(`${kind}|${role}`);
      }
    }
    for (const extra of inDb.keys()) {
      mismatch += 1;
      say(`ไม่ผ่าน ฐานข้อมูลมีแถวเกินมา ${extra}`);
    }
    failed += mismatch;
    if (mismatch === 0) say(`ผ่าน  ตรงกันครบ ${haveRights.length} แถว`);

    say("");
    say("ทดลองยื่นใบจริงทุกบทบาท (ใส่แล้วถอยคืนทุกใบ)");
    /*
     * วันที่ของใบทดสอบต้องเป็น "วันทำการ" ไม่ใช่ current_date + 30 เฉย ๆ
     * ของเดิมพอวันที่ + 30 ไปตกเสาร์อาทิตย์หรือวันหยุดบริษัท ตัวกันของระบบจะตอบ
     * no_workday แล้วชุดนี้แดงทั้งที่สิทธิ์ถูกต้อง (แดงเองประมาณ 2 วันใน 7 วัน)
     */
    const WORKDAY = "(select min(d) from public.workdays_in((current_date + 30)::date, (current_date + 60)::date) d)";
    const FORMS = [
      ["leave", "leave_requests",
        (emp) => `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status)
                  values ('${emp}', 'ลากิจ', ${WORKDAY}, ${WORKDAY}, 1, 'ตรวจสิทธิ์', 'pending')`],
      ["ot", "ot_requests",
        (emp) => `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
                  values ('${emp}', ${WORKDAY}, 1080, 1200, 2, 'ตรวจสิทธิ์', 'pending')`],
      ["expense", "expense_claims",
        (emp) => `insert into public.expense_claims (employee_id, month, status)
                  values ('${emp}', to_char(current_date, 'YYYY-MM'), 'draft')`],
    ];
    for (const w of people) {
      const [acct] = await tx`select roles from public.user_accounts where username = ${w.username}`;
      const line = [];
      for (const [kind, , mk] of FORMS) {
        const want = acct.roles.some((r) => wantRights[kind]?.[r] === true);
        const r = await tryInsert(tx, w.user_id, mk(w.emp));

        if (r.broken) {
          /* ไม่ใช่การกันสิทธิ์ แต่เป็นเทสต์พัง — ห้ามนับว่าถูกกันเด็ดขาด */
          failed += 1;
          line.push(`${kind}=** เทสต์พัง SQLSTATE=${r.code || "-"} ${r.message} **`);
          continue;
        }
        if (r.ok !== want) failed += 1;
        line.push(`${kind}=${r.ok ? "ยื่นได้" : "ถูกกัน"}${r.ok === want ? "" : ` ← ต้อง ${want ? "ยื่นได้" : "ถูกกัน"}`}`);
      }
      const ok = !line.some((x) => x.includes("←") || x.includes("เทสต์พัง"));
      say(`${ok ? "ผ่าน " : "ไม่ผ่าน"} ${w.username.padEnd(13)} บทบาท ${acct.roles.join("+").padEnd(8)} ${line.join("  ")}`);
    }

    /* ไม่ให้เหลืออะไรไว้ แม้จะไม่ได้เขียนอะไรเลยก็ตาม */
    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") {
    failed += 1;
    say(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.message}`);
  }
} finally {
  await sql.end();
}

say("");
say(failed === 0 ? "ผลรวม: ผ่านทั้งหมด" : `ผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
