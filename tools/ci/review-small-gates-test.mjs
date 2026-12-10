#!/usr/bin/env node
/*
 * ชุดทดสอบจุดย่อยของการตรวจงานและลิงก์ลูกค้า (#52 · รอบที่ 304)
 *
 *   node tools/ci/review-small-gates-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 *   1. คนที่ล็อกอินอยู่ (ไม่ใช่ PM) ส่งผลตรวจลิงก์ลูกค้าได้
 *   2. ผู้ตรวจเปิดไฟล์ของรอบที่ส่งตรวจได้
 *   3. คนทำแก้หรือลบหลักฐานรอบเก่าไม่ได้
 *   4. กฎของลิงก์ลูกค้าอยู่ที่ฐานข้อมูล — อายุไม่เกิน 30 วัน ตั้งรหัสพร้อมสร้าง ไม่แก้ตารางตรง
 *   5. คำของานเกิดเป็น "รออนุมัติ" เท่านั้น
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

/* ทำในฐานะผู้ใช้คนนั้น — คืนจำนวนแถว / ค่าของคอลัมน์เดียว / "ถูกกัน:<code>" */
async function asUser(tx, userId, stmt) {
  try {
    let out;
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      out = r.length === 1 && Object.keys(r[0]).length === 1 ? Object.values(r[0])[0] : r.length;
      await sp.unsafe(`reset role`);
      await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}
const blocked = (v) => (String(v).startsWith("ถูกกัน") ? "ถูกกัน" : "ผ่านได้");

const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const newToken = () => Array.from(crypto.getRandomValues(new Uint32Array(20)), (n) => ABC[n % ABC.length]).join("");

try {
  await sql.begin(async (tx) => {
    const who = async (role) => (await tx`select a.user_id, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and ${role} = any(a.roles)
         and not a.roles && array['hr','ceo','gm']::text[] order by a.username limit 1`)[0];
    const pm = await who("pm");
    const sales = await who("sales");
    const staff = await who("maid");
    if (!pm || !sales || !staff) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm/sales/พนักงานทั่วไปให้ทดสอบ");

    const mkProject = async (label) => (await tx`insert into public.projects (pj, name)
      values (${"PJ-SG-" + newToken().slice(0, 5)}, ${label}) returning id, pj`)[0];
    const pj = await mkProject("งานทดสอบจุดย่อย");
    const other = await mkProject("อีกโปรเจค");

    const mkFile = async (projectId, name) => {
      const path = `project/${projectId}/${newToken()}-${name}`;
      await tx`insert into public.attachments (owner_kind, owner_id, path, name, uploaded_by)
        values ('project', ${projectId}, ${path}, ${name}, ${staff.employee_id})`;
      await tx`insert into storage.objects (bucket_id, name) values ('docs', ${path})`;
      return path;
    };
    const kept = await mkFile(pj.id, "รอบหนึ่ง.png");
    const loose = await mkFile(pj.id, "ยังไม่ได้ส่ง.png");
    const foreign = await mkFile(other.id, "ของคนอื่น.png");

    const sub1 = { at: "2026-12-01 10:00", by: staff.emp_no, files: ["รอบหนึ่ง.png"], note: "รอบแรก",
      /* ใส่ที่อยู่ไฟล์ของโปรเจคอื่นมาด้วย — ต้องไม่เปิดทางให้ใคร */
      refs: [{ name: "รอบหนึ่ง.png", path: kept }, { name: "แอบอ้าง", path: foreign }] };
    const [t] = await tx`insert into public.project_tasks (project_id, idx, name, status, whos, reviewers, subs)
      values (${pj.id}, 0, 'ส่งตรวจ', 'sent', ${[staff.emp_no]}, ${[sales.emp_no]}, ${tx.json([sub1])}) returning id`;

    /* ── 2. ผู้ตรวจเปิดไฟล์ ── */
    const seeRow = (u, p) => asUser(tx, u.user_id, `select count(*)::int n from public.attachments where path = '${p}'`);
    const seeObj = (u, p) => asUser(tx, u.user_id,
      `select count(*)::int n from storage.objects where bucket_id = 'docs' and name = '${p}'`);
    check("ผู้ตรวจเห็นแถวไฟล์ของรอบที่ส่ง", await seeRow(sales, kept), 1);
    check("ผู้ตรวจเปิดไฟล์ในถังได้", await seeObj(sales, kept), 1);
    check("ผู้ตรวจไม่เห็นไฟล์อื่นของโปรเจค", await seeObj(sales, loose), 0);
    check("ที่อยู่ไฟล์ข้ามโปรเจคในรอบส่งไม่เปิดสิทธิ์", await seeObj(sales, foreign), 0);
    const mine = await asUser(tx, sales.user_id, `select public.my_review_tasks()`);
    const row = (Array.isArray(mine) ? mine : []).find((x) => x.task === t.id);
    check("รายการรอตรวจบอกไฟล์ของรอบล่าสุด", row?.files?.[0]?.path === kept, true);

    /* ── 3. หลักฐานรอบเก่า ── */
    const setSubs = (subs) => asUser(tx, staff.user_id,
      `update public.project_tasks set subs = '${JSON.stringify(subs)}'::jsonb, status = 'sent' where id = '${t.id}'`);
    check("คนทำเขียนรอบเก่าใหม่ไม่ได้", blocked(await setSubs([{ ...sub1, refs: [] }])), "ถูกกัน");
    check("คนทำสลับรอบเก่าด้วยรอบใหม่ไม่ได้",
      blocked(await setSubs([{ ...sub1, note: "แก้ย้อนหลัง" }, sub1])), "ถูกกัน");
    check("ต่อรอบใหม่ได้ตามเดิม",
      blocked(await setSubs([sub1, { ...sub1, note: "รอบสอง", refs: [] }])), "ผ่านได้");
    const delObj = (p) => asUser(tx, staff.user_id,
      `delete from storage.objects where bucket_id = 'docs' and name = '${p}' returning 1 x`);
    const delRow = (p) => asUser(tx, staff.user_id, `delete from public.attachments where path = '${p}' returning 1 x`);
    check("คนทำลบไฟล์หลักฐานในถังไม่ได้", await delObj(kept), 0);
    check("คนทำลบแถวไฟล์หลักฐานไม่ได้", await delRow(kept), 0);
    check("ไฟล์ที่ไม่ได้ส่งตรวจยังลบได้", `${await delObj(loose)}/${await delRow(loose)}`, "1/1");

    /* ── 1. คนล็อกอินอยู่ส่งผลของลูกค้า ── */
    await tx`update public.project_tasks set reviewers = '{}', status = 'wait' where id = ${t.id}`;
    const token = newToken();
    await tx`insert into public.review_rounds (token, project_id, task_name, round, expires_at)
      values (${token}, ${pj.id}, 'ส่งตรวจ', 1, (now() at time zone 'Asia/Bangkok')::date + 7)`;
    const sent = await asUser(tx, staff.user_id, `select public.review_submit('${token}', true)`);
    check("พนักงานที่ล็อกอินอยู่ส่งผลลิงก์ลูกค้าได้", sent.status ?? sent, "approved");
    const [after] = await tx`select status from public.project_tasks where id = ${t.id}`;
    check("ใบงานเป็นเสร็จ", after.status, "done");

    /* ── 4. กฎของลิงก์ ── */
    const create = (u, o, pass = "") => asUser(tx, u.user_id,
      `select public.review_round_create('${JSON.stringify(o)}'::jsonb, '${pass}')`);
    const day = async (n) => (await tx`select ((now() at time zone 'Asia/Bangkok')::date + ${n}::int)::text d`)[0].d;
    const base = { pj: pj.pj, taskName: "ส่งตรวจ", round: 2, createdBy: "PM", message: "", contact: "", project: "x" };
    const body = async (over = {}) => ({ ...base, token: newToken(), expiresAt: await day(30), ...over });
    const countRounds = async () =>
      (await tx`select count(*)::int n from public.review_rounds where project_id = ${pj.id}`)[0].n;

    check("พนักงานสร้างรอบไม่ได้", (await create(staff, await body())).reason, "denied");
    const first = await body();
    const made = await create(pm, first, "abcd1234");
    check("ฝ่ายโครงการสร้างรอบพร้อมรหัสได้", made.ok, true);
    const [r] = await tx`select id, pass_hash is not null locked from public.review_rounds where token = ${first.token}`;
    check("รอบมีรหัสตั้งแต่เกิด", r?.locked, true);
    const n0 = await countRounds();
    check("รหัสอ่อนถูกปฏิเสธ", (await create(pm, await body({ round: 3 }), "12345678")).reason, "pass_weak");
    check("รหัสไม่ผ่านต้องไม่มีรอบค้าง", await countRounds(), n0);
    const [still] = await tx`select expires_at::text e from public.review_rounds where id = ${r.id}`;
    check("และรอบเดิมไม่ถูกปิด", still.e, first.expiresAt);
    check("ลิงก์อายุเกิน 30 วันสร้างไม่ได้",
      (await create(pm, await body({ round: 4, expiresAt: await day(31) }))).reason, "too_long");
    check("โทเคนสั้นเกินใช้ไม่ได้", (await create(pm, await body({ token: "abc" }))).reason, "bad_token");
    check("insert รอบตรง ๆ ไม่ได้", await asUser(tx, pm.user_id,
      `insert into public.review_rounds (token, project_id, task_name, round, expires_at)
       values ('${newToken()}', '${pj.id}', 'x', 1, current_date)`), "ถูกกัน:42501");
    const upd = (set) => asUser(tx, pm.user_id, `update public.review_rounds set ${set} where id = '${r.id}'`);
    check("แก้สถานะรอบตรง ๆ ไม่ได้", await upd("status = 'approved'"), "ถูกกัน:42501");
    check("แก้รหัสของลิงก์ตรง ๆ ไม่ได้", await upd("pass_hash = null"), "ถูกกัน:42501");
    check("ยืดอายุลิงก์ตรง ๆ ไม่ได้", await upd("expires_at = current_date + 90"), "ถูกกัน:42501");
    check("ประทับส่งต่อ/ปิดงานยังทำได้", blocked(await upd("forwarded_at = now(), closed_at = now()")), "ผ่านได้");
    await tx`insert into public.review_files (round_id, name) values (${r.id}, 'a.png')`;
    check("กดอนุมัติไฟล์แทนลูกค้าตรง ๆ ไม่ได้",
      await asUser(tx, pm.user_id, `update public.review_files set approved = true where round_id = '${r.id}'`),
      "ถูกกัน:42501");

    /* ── 5. คำของาน ── */
    const ask = (cols, vals) => asUser(tx, staff.user_id,
      `insert into public.task_asks (name${cols}) values ('งานที่เสนอ'${vals}) returning no`);
    check("เสนองานที่อนุมัติแล้วไม่ได้", await ask(", status", ", 'ok'"), "ถูกกัน:42501");
    check("เสนองานพร้อมชื่อคนปิดไม่ได้", await ask(", closed_by", ", 'ผู้จัดการ'"), "ถูกกัน:42501");
    const no = await ask(", no", ", 'TA-0000-9999'");
    check("เลขที่ใบเสนอฐานข้อมูลออกให้เอง", no !== "TA-0000-9999" && String(no).startsWith("TA-"), true);

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK")) {
    console.error("ล้มกลางคัน →", e.message);
    failed += 1;
  }
} finally {
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
