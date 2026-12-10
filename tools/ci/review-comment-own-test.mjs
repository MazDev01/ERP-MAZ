#!/usr/bin/env node
/*
 * ชุดทดสอบ "ลิงก์ตรวจงานแก้ได้แค่คอมเมนต์ของตัวเอง" (รอบที่ 291)
 *
 *   node tools/ci/review-comment-own-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา (รอบสำรวจที่ 290): review_comment_edit / review_comment_del ตรวจแค่ว่า
 * คอมเมนต์อยู่ในรอบเดียวกับโทเคน ไม่ได้ดูว่าใครเขียน คนถือลิงก์จึงเขียนทับ
 * และลบคอมเมนต์ที่ไม่ใช่ของตัวเองได้ทั้งรอบ
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 *   - คนถือลิงก์แก้คอมเมนต์ที่ไม่ได้มาจากลิงก์  → ต้องได้ not_yours (เดิมได้ ok)
 *   - คนถือลิงก์ลบคอมเมนต์ที่ไม่ได้มาจากลิงก์   → ต้องได้ not_yours (เดิมได้ ok แล้วหายจริง)
 *   - คอมเมนต์ของตัวเอง แก้และลบได้ตามเดิม     (กันของเดิมพัง)
 *   - คอมเมนต์ที่ไม่มีอยู่                      → not_found
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};
const why = (r) => (r?.ok === true ? "ok" : (r?.reason ?? "ไม่รู้"));

/* โทเคนแบบเดียวกับที่หน้าจอสร้าง (client-review-store.ts · newToken) */
const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const token = Array.from(crypto.getRandomValues(new Uint32Array(20)), (n) => ABC[n % ABC.length]).join("");

try {
  await sql.begin(async (tx) => {
    const [pj] = await tx`insert into public.projects (pj, name)
      values (${"PJ-RC-" + token.slice(0, 5)}, 'งานทดสอบลิงก์ตรวจงาน') returning id`;
    const [rd] = await tx`insert into public.review_rounds
      (token, project_id, task_name, round, created_by, expires_at, message, contact, project, status)
      values (${token}, ${pj.id}, 'งานทดสอบ', 1, 'ชุดทดสอบ',
              (now() at time zone 'Asia/Bangkok')::date + 7, '', '', 'ทดสอบ', 'open') returning id`;
    const [fl] = await tx`insert into public.review_files (round_id, name, kind, size_text, idx)
      values (${rd.id}, 'ภาพส่งมอบ.png', 'image', '1 KB', 0) returning id`;

    /* คอมเมนต์ที่ไม่ได้มาจากลิงก์ — เขียนตรงเข้าตาราง เหมือนงานย้ายข้อมูลหรือฝั่งพนักงาน */
    const [other] = await tx`insert into public.review_comments (round_id, file_id, author, tx)
      values (${rd.id}, ${fl.id}, 'ทีมงาน', 'ข้อความของทีมงาน') returning id`;

    /* ลูกค้าไม่มีบัญชี — PostgREST เรียกด้วยบทบาท anon */
    const asAnon = async (stmt, ...args) => {
      await tx`set local role anon`;
      const r = await tx.unsafe(stmt, args);
      await tx`reset role`;
      return r[0] && Object.values(r[0])[0];
    };

    /* ── 1. คอมเมนต์ของคนอื่น ── */
    check("แก้คอมเมนต์ที่ไม่ได้มาจากลิงก์",
      why(await asAnon("select public.review_comment_edit($1, $2, $3)", token, other.id, "ถูกเขียนทับ")),
      "not_yours");
    const [kept] = await tx`select tx from public.review_comments where id = ${other.id}`;
    check("ข้อความของทีมงานต้องไม่ถูกเขียนทับ", kept?.tx, "ข้อความของทีมงาน");
    check("ลบคอมเมนต์ที่ไม่ได้มาจากลิงก์",
      why(await asAnon("select public.review_comment_del($1, $2)", token, other.id)),
      "not_yours");
    const [still] = await tx`select count(*)::int n from public.review_comments where id = ${other.id}`;
    check("คอมเมนต์ของทีมงานต้องยังอยู่", still.n, 1);

    /* ── 2. คอมเมนต์ของลิงก์เอง ยังทำได้ทุกอย่าง ── */
    const addRes = await asAnon(
      "select public.review_comment_add($1, $2, $3, $4)", token, fl.id, "ลูกค้า", "จุดที่หนึ่ง");
    check("ลูกค้าคอมเมนต์ในลิงก์ของตัวเองได้", why(addRes), "ok");
    const mine = addRes?.id;
    check("ลูกค้าแก้คอมเมนต์ของตัวเองได้",
      why(await asAnon("select public.review_comment_edit($1, $2, $3)", token, mine, "จุดที่หนึ่ง (แก้)")),
      "ok");
    const [edited] = await tx`select tx from public.review_comments where id = ${mine}`;
    check("ข้อความของตัวเองเปลี่ยนตามที่แก้", edited?.tx, "จุดที่หนึ่ง (แก้)");
    check("ลูกค้าลบคอมเมนต์ของตัวเองได้",
      why(await asAnon("select public.review_comment_del($1, $2)", token, mine)),
      "ok");
    const [gone] = await tx`select count(*)::int n from public.review_comments where id = ${mine}`;
    check("ลบแล้วหายจริง", gone.n, 0);

    /* ── 3. คอมเมนต์ที่ไม่มีอยู่ ── */
    check("แก้คอมเมนต์ที่ไม่มีอยู่",
      why(await asAnon("select public.review_comment_edit($1, $2, $3)",
        token, "00000000-0000-0000-0000-000000000000", "อะไรก็ได้")),
      "not_found");
    check("ลบคอมเมนต์ที่ไม่มีอยู่",
      why(await asAnon("select public.review_comment_del($1, $2)",
        token, "00000000-0000-0000-0000-000000000000")),
      "not_found");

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
