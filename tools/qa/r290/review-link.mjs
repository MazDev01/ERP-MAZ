#!/usr/bin/env node
/*
 * ข้อ 2 รอบที่ 290 — ลิงก์ตรวจงานลูกค้า
 *
 *   node tools/qa/r290/review-link.mjs --url "$DB_URL"
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวที่ถอยคืนตอนจบเสมอ (ROLLBACK) จึงไม่ทิ้งอะไรไว้
 * สวมบทเป็น anon เพราะลูกค้าไม่มีบัญชี — ตรงกับที่ PostgREST ใช้เวลาเปิดลิงก์
 *
 * ถาม 4 ข้อ
 *   ก. token ยาวและสุ่มพอไหม มีวันหมดอายุไหม
 *   ข. เอา token ของโปรเจกต์ A ไปแตะงานของโปรเจกต์ B ได้ไหม
 *   ค. แก้หรือลบคอมเมนต์ของคนอื่นในลิงก์เดียวกันได้ไหม
 *   ง. ส่งงานหรืออนุมัติซ้ำหลังส่งไปแล้วได้ไหม
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องมี --url"); process.exit(2); }
if (/supabase\.co|pooler\.supabase\.com/.test(url) && !process.argv.includes("--allow-cloud")) {
  console.error("ชุดนี้สร้างข้อมูลจำลอง — ใส่ --allow-cloud ถ้าจะรันบนคลาวด์ (ยังถอยคืนทุกครั้ง)");
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let pass = 0, fail = 0;
const ok = (name, good, got) => {
  if (good) { pass++; console.log(`  ผ่าน  ${name}`); }
  else { fail++; console.log(`  ตก    ${name}${got === undefined ? "" : " · ได้ " + JSON.stringify(got).slice(0, 170)}`); }
};
const head = (t) => console.log(`\n── ${t} ──`);

/** token แบบเดียวกับที่หน้าจอสร้าง (client-review-store.ts · newToken) */
const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const newToken = (len = 20) => Array.from(crypto.getRandomValues(new Uint32Array(len)), (n) => ABC[n % ABC.length]).join("");

try {
  await sql.begin(async (tx) => {
    const tokenA = "r290A-" + newToken(14);
    const tokenB = "r290B-" + newToken(14);

    head("ก. token");
    const bits = 20 * Math.log2(ABC.length);
    ok(`ยาว 20 ตัวจากชุดอักขระ ${ABC.length} ตัว ≈ ${bits.toFixed(0)} บิต (เดาไม่ไหว)`, bits >= 80, bits);
    const [col] = await tx`select is_nullable, data_type from information_schema.columns
      where table_schema='public' and table_name='review_rounds' and column_name='expires_at'`;
    ok(`review_rounds มีช่องวันหมดอายุ (${col?.data_type}) และห้ามว่าง`, col && col.is_nullable === "NO", col);

    /* ── ฟิกซ์เจอร์: สองโปรเจกต์ สองรอบตรวจ ── */
    const [pa] = await tx`insert into public.projects (pj, name) values ('R290-A', 'โปรเจกต์ทดสอบ ก')
      on conflict (pj) do update set name = excluded.name returning id`;
    const [pb] = await tx`insert into public.projects (pj, name) values ('R290-B', 'โปรเจกต์ทดสอบ ข')
      on conflict (pj) do update set name = excluded.name returning id`;
    const mk = async (token, pid, task) => {
      const [r] = await tx`insert into public.review_rounds
        (token, project_id, task_name, round, created_by, expires_at, message, contact, project, status)
        values (${token}, ${pid}, ${task}, 1, 'ชุดทดสอบ', (now() at time zone 'Asia/Bangkok')::date + 7,
                '', '', 'ทดสอบ', 'open') returning id`;
      const [f] = await tx`insert into public.review_files (round_id, name, kind, size_text, idx)
        values (${r.id}, 'ภาพส่งมอบ.png', 'image', '1 KB', 0) returning id`;
      return { round: r.id, file: f.id };
    };
    const A = await mk(tokenA, pa.id, "งาน ก");
    const B = await mk(tokenB, pb.id, "งาน ข");

    /* ลูกค้าไม่มีบัญชี — PostgREST เรียกด้วยบทบาท anon */
    await tx`set local role anon`;

    head("ข. ใช้ token ข้ามโปรเจกต์");
    const x1 = await tx`select public.review_comment_add(${tokenA}, ${B.file}, 'ลูกค้า ก', 'ขอแก้') r`;
    ok("คอมเมนต์ใส่ไฟล์ของโปรเจกต์อื่นด้วย token ของตัวเอง ไม่ได้", x1[0].r.ok === false, x1[0].r);
    const x2 = await tx`select public.review_file_approve(${tokenA}, ${B.file}, true) r`;
    ok("อนุมัติไฟล์ของโปรเจกต์อื่น ไม่ได้", x2[0].r.ok === false, x2[0].r);

    head("ค. แก้/ลบคอมเมนต์ของคนอื่นในลิงก์เดียวกัน");
    const mine = await tx`select public.review_comment_add(${tokenA}, ${A.file}, 'ลูกค้า', 'จุดที่หนึ่ง') r`;
    ok("ลูกค้าคอมเมนต์ในลิงก์ของตัวเองได้", mine[0].r.ok === true, mine[0].r);
    await tx`reset role`;
    /* คอมเมนต์ของฝั่งเรา (ทีมงาน) ในรอบเดียวกัน */
    const [staffC] = await tx`insert into public.review_comments (round_id, file_id, author, tx)
      values (${A.round}, ${A.file}, 'ทีมงาน (ไม่ใช่ลูกค้า)', 'ข้อความของทีมงาน') returning id`;
    await tx`set local role anon`;
    const ed = await tx`select public.review_comment_edit(${tokenA}, ${staffC.id}, 'ถูกเขียนทับโดยคนถือลิงก์') r`;
    await tx`reset role`;
    const [after] = await tx`select tx, author from public.review_comments where id = ${staffC.id}`;
    await tx`set local role anon`;
    ok("คนถือลิงก์แก้ข้อความของทีมงานในรอบเดียวกัน ไม่ได้",
      !(ed[0].r.ok === true && after && after.tx === "ถูกเขียนทับโดยคนถือลิงก์"),
      { rpc: ed[0].r, ข้อความหลังแก้: after?.tx });
    const del = await tx`select public.review_comment_del(${tokenA}, ${staffC.id}) r`;
    await tx`reset role`;
    const [gone] = await tx`select count(*)::int n from public.review_comments where id = ${staffC.id}`;
    await tx`set local role anon`;
    ok("คนถือลิงก์ลบข้อความของทีมงานในรอบเดียวกัน ไม่ได้", gone.n === 1, { rpc: del[0].r, เหลืออยู่: gone.n });

    head("ง. ส่งงาน/อนุมัติซ้ำ");
    const s1 = await tx`select public.review_submit(${tokenA}, true) r`;
    ok("ส่งผลตรวจครั้งแรกได้", s1[0].r.ok === true, s1[0].r);
    const s2 = await tx`select public.review_submit(${tokenA}, true) r`;
    ok("ส่งผลตรวจซ้ำ ไม่ได้", s2[0].r.ok === false, s2[0].r);
    const a3 = await tx`select public.review_file_approve(${tokenA}, ${A.file}, false) r`;
    ok("กลับมาแก้ผลอนุมัติหลังส่งแล้ว ไม่ได้", a3[0].r.ok === false, a3[0].r);
    const c4 = await tx`select public.review_comment_add(${tokenA}, ${A.file}, 'ลูกค้า', 'เพิ่มทีหลัง') r`;
    ok("คอมเมนต์เพิ่มหลังส่งแล้ว ไม่ได้", c4[0].r.ok === false, c4[0].r);

    head("จ. ลิงก์หมดอายุ");
    await tx`reset role`;
    await tx`update public.review_rounds set status = 'open',
      expires_at = (now() at time zone 'Asia/Bangkok')::date - 1 where token = ${tokenB}`;
    await tx`set local role anon`;
    const e1 = await tx`select public.review_comment_add(${tokenB}, ${B.file}, 'ลูกค้า', 'หลังหมดอายุ') r`;
    ok("คอมเมนต์หลังลิงก์หมดอายุ ไม่ได้", e1[0].r.ok === false, e1[0].r);

    await tx`reset role`;
    console.log(`\nผ่าน ${pass} · ตก ${fail}`);
    /* ถอยคืนทุกครั้ง ไม่ว่าผลเป็นอะไร */
    throw { rollback: true };
  }).catch((e) => { if (!e || e.rollback !== true) throw e; });
  console.log("ถอยคืนธุรกรรมแล้ว ไม่มีอะไรค้างในฐานข้อมูล");
} finally {
  await sql.end();
}
process.exit(fail ? 1 : 0);
