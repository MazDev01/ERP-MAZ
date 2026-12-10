#!/usr/bin/env node
/*
 * ชุดทดสอบ "ทีมคอมเมนต์และปักหมุดบนไฟล์ของรอบตรวจงานได้ แต่ลูกค้าไม่เห็น" (รอบที่ 295)
 *
 *   node tools/ci/team-notes-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ของเดิมตาราง review_comments ไม่เปิด insert ให้คนที่ล็อกอินเลย
 * PM จึงปักหมุดหรือเขียนคอมเมนต์บนไฟล์ตอนตีกลับงานไม่ได้ (เทียบกับ ERP_Test · Issue #1)
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 *   - ฝ่ายโครงการเขียนบันทึกของทีมพร้อมหมุดได้
 *   - ปลอมเป็นคอมเมนต์ของลูกค้า (by_client = true) ไม่ได้
 *   - เขียนในชื่อคนอื่นไม่ได้
 *   - พนักงานที่ไม่ได้ดูแลงานโครงการเขียนไม่ได้
 *   - แก้และลบได้เฉพาะบันทึกของตัวเอง · ของลูกค้าแตะไม่ได้
 *   - ลิงก์ลูกค้าอ่านไม่เห็นบันทึกของทีม (review_open คัดออก)
 *   - คนถือลิงก์ลูกค้าแก้หรือลบบันทึกของทีมไม่ได้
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

/* ทำในฐานะผู้ใช้คนนั้น — พังแล้ว savepoint ถอยเอง */
async function asUser(tx, userId, stmt) {
  try {
    let out = "ทำได้";
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      if (r.length && r[0] && Object.keys(r[0]).length === 1) out = String(Object.values(r[0])[0]);
      await sp.unsafe(`reset role`);
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}

const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const token = Array.from(crypto.getRandomValues(new Uint32Array(20)), (n) => ABC[n % ABC.length]).join("");

try {
  await sql.begin(async (tx) => {
    const who = async (role) => (await tx`select a.user_id, a.username from public.user_accounts a
       where a.status = 'active' and ${role} = any(a.roles) order by a.username limit 1`)[0];
    const pm = await who("pm");
    const staff = await who("maid");
    if (!pm || !staff) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm หรือพนักงานทั่วไปให้ทดสอบ");

    const [pj] = await tx`insert into public.projects (pj, name)
      values (${"PJ-TN-" + token.slice(0, 5)}, 'งานทดสอบบันทึกของทีม') returning id`;
    const [rd] = await tx`insert into public.review_rounds
      (token, project_id, task_name, round, created_by, expires_at, message, contact, project, status)
      values (${token}, ${pj.id}, 'งานทดสอบ', 1, 'ชุดทดสอบ',
              (now() at time zone 'Asia/Bangkok')::date + 7, '', '', 'ทดสอบ', 'open') returning id`;
    const [fl] = await tx`insert into public.review_files (round_id, name, kind, size_text, idx)
      values (${rd.id}, 'ภาพส่งมอบ.png', 'image', '1 KB', 0) returning id`;

    /* คอมเมนต์ของลูกค้าหนึ่งข้อ (ผ่านฟังก์ชันฝั่งลูกค้า เหมือนของจริง) */
    await tx`set local role anon`;
    const cust = await tx`select public.review_comment_add(${token}, ${fl.id}, 'ลูกค้า', 'ขอแก้สีหน้าแรก') r`;
    await tx`reset role`;
    const custId = cust[0].r.id;
    check("ลูกค้าคอมเมนต์ได้ตามเดิม", cust[0].r.ok, true);

    /* ── ทีมเขียนบันทึกพร้อมหมุด ── */
    const note = (by, extra = "") =>
      `insert into public.review_comments (round_id, file_id, author, tx, pin, by_client, by_id${extra ? ", " + extra.split("=")[0] : ""})
       values ('${rd.id}', '${fl.id}', 'ฝ่ายโครงการ', 'ตรงนี้ขอให้ทีมแก้ก่อนส่งลูกค้า',
               '{"x":40,"y":55,"n":9}'::jsonb, false, '${by}'${extra ? ", " + extra.split("=")[1] : ""}) returning id`;
    check("ฝ่ายโครงการเขียนบันทึกของทีมพร้อมหมุดได้",
      (await asUser(tx, pm.user_id, note(pm.user_id))).startsWith("ถูกกัน") ? "ถูกกัน" : "ทำได้", "ทำได้");

    check("ปลอมเป็นคอมเมนต์ของลูกค้าไม่ได้",
      await asUser(tx, pm.user_id,
        `insert into public.review_comments (round_id, file_id, author, tx, by_client, by_id)
         values ('${rd.id}', '${fl.id}', 'ลูกค้า', 'ปลอมเป็นลูกค้า', true, '${pm.user_id}')`),
      "ถูกกัน:42501");

    check("เขียนในชื่อคนอื่นไม่ได้",
      await asUser(tx, pm.user_id,
        `insert into public.review_comments (round_id, file_id, author, tx, by_client, by_id)
         values ('${rd.id}', '${fl.id}', 'ฝ่ายโครงการ', 'สวมชื่อคนอื่น', false, '${staff.user_id}')`),
      "ถูกกัน:42501");

    check("พนักงานที่ไม่ได้ดูแลงานโครงการเขียนไม่ได้",
      await asUser(tx, staff.user_id,
        `insert into public.review_comments (round_id, file_id, author, tx, by_client, by_id)
         values ('${rd.id}', '${fl.id}', 'แม่บ้าน', 'ขอเขียนด้วย', false, '${staff.user_id}')`),
      "ถูกกัน:42501");

    const [mine] = await tx`select id from public.review_comments
      where round_id = ${rd.id} and by_client = false limit 1`;

    /* ── แก้และลบ ── */
    check("แก้บันทึกของตัวเองได้",
      await asUser(tx, pm.user_id,
        `update public.review_comments set tx = 'แก้ข้อความของตัวเอง' where id = '${mine.id}'`),
      "ทำได้");
    check("แก้ข้อความของลูกค้าไม่ได้",
      await asUser(tx, pm.user_id,
        `update public.review_comments set tx = 'เขียนทับของลูกค้า' where id = '${custId}'`),
      "ถูกกัน:23514");
    check("ติ๊กแก้แล้วบนคอมเมนต์ลูกค้ายังทำได้",
      await asUser(tx, pm.user_id, `update public.review_comments set done = true where id = '${custId}'`),
      "ทำได้");
    check("ย้ายเจ้าของบันทึกไม่ได้",
      await asUser(tx, pm.user_id,
        `update public.review_comments set by_id = '${staff.user_id}' where id = '${mine.id}'`),
      "ถูกกัน:23514");
    /* RLS กรองแถวออกเฉย ๆ คำสั่งลบจึงไม่ error แต่ต้องไม่มีแถวไหนหาย */
    await asUser(tx, pm.user_id, `delete from public.review_comments where id = '${custId}'`);
    const [still] = await tx`select count(*)::int n from public.review_comments where id = ${custId}`;
    check("ลบคอมเมนต์ของลูกค้าไม่ได้ (แถวต้องยังอยู่)", still.n, 1);

    /* ── ลูกค้าไม่เห็นบันทึกของทีม ── */
    const [open] = await tx`select public.review_open(${token}, '', '') r`;
    const seen = (open.r.comments ?? []).length;
    check("ลิงก์ลูกค้าเห็นคอมเมนต์กี่ข้อ (เฉพาะของลูกค้า)", seen, 1);
    check("ไม่มีบันทึกของทีมหลุดไปในลิงก์ลูกค้า",
      (open.r.comments ?? []).some((c) => String(c.text).includes("ของตัวเอง")) ? "หลุด" : "ไม่หลุด",
      "ไม่หลุด");

    /* ── คนถือลิงก์แตะบันทึกของทีมไม่ได้ (ด่านของรอบที่ 291) ── */
    await tx`set local role anon`;
    const ed = await tx`select public.review_comment_edit(${token}, ${mine.id}, 'ลิงก์ลูกค้าเขียนทับ') r`;
    const dl = await tx`select public.review_comment_del(${token}, ${mine.id}) r`;
    await tx`reset role`;
    check("ลิงก์ลูกค้าแก้บันทึกของทีม", ed[0].r.reason ?? "ok", "not_yours");
    check("ลิงก์ลูกค้าลบบันทึกของทีม", dl[0].r.reason ?? "ok", "not_yours");

    check("ลบบันทึกของตัวเองได้",
      await asUser(tx, pm.user_id, `delete from public.review_comments where id = '${mine.id}'`),
      "ทำได้");

    /* ── บันทึกของทีมไม่ใช่คอมเมนต์ลูกค้า (#43) ──
       ลูกค้ากดผ่านทีละไฟล์จนครบแล้วส่ง ต้องเป็น "อนุมัติ" ไม่ใช่ "ขอแก้" เพราะหมุดของทีม */
    const token2 = token.split("").reverse().join("");
    await tx`insert into public.project_tasks (project_id, idx, name, status, pct)
      values (${pj.id}, 0, 'งานรอลูกค้า', 'wait', 90)`;
    const [rd2] = await tx`insert into public.review_rounds
      (token, project_id, task_name, round, created_by, expires_at, project, status)
      values (${token2}, ${pj.id}, 'งานรอลูกค้า', 1, 'ชุดทดสอบ',
              (now() at time zone 'Asia/Bangkok')::date + 7, 'ทดสอบ', 'open') returning id`;
    const [fl2] = await tx`insert into public.review_files (round_id, name, kind, size_text, idx)
      values (${rd2.id}, 'ภาพ.png', 'image', '1 KB', 0) returning id`;
    await asUser(tx, pm.user_id,
      `insert into public.review_comments (round_id, file_id, author, tx, pin, by_client, by_id)
       values ('${rd2.id}', '${fl2.id}', 'ฝ่ายโครงการ', 'หมุดภายใน', '{"x":1,"y":1,"n":1}'::jsonb, false, '${pm.user_id}')`);

    await tx`set local role anon`;
    await tx`select public.review_file_approve(${token2}, ${fl2.id}, true)`;
    const [sent] = await tx`select public.review_submit(${token2}, false) r`;
    await tx`reset role`;
    check("มีแต่หมุดของทีม ลูกค้าอนุมัติครบแล้วส่ง", sent.r.status, "approved");
    check("จำนวนคอมเมนต์ที่ตอบกลับนับเฉพาะของลูกค้า", sent.r.comments, 0);
    const [tk2] = await tx`select status from public.project_tasks where project_id = ${pj.id} and name = 'งานรอลูกค้า'`;
    check("ใบงานปิดเป็นเสร็จ ไม่ถูกตีกลับ", tk2.status, "done");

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
