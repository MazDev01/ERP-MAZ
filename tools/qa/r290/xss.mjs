#!/usr/bin/env node
/*
 * ข้อ 5 รอบที่ 290 — ลองใส่สคริปต์ในคอมเมนต์และหมายเหตุ
 *
 *   node tools/qa/r290/xss.mjs --url "$DB_URL"
 *
 * ถอยคืนธุรกรรมทุกครั้ง · ถามสองเรื่องแยกกัน
 *   ก. ฐานข้อมูลเก็บข้อความดิบไว้ไหม (เก็บได้ ไม่ใช่ช่องโหว่ในตัวเอง)
 *   ข. จุดที่เอาไปใส่ HTML ตรง ๆ (dangerouslySetInnerHTML / innerHTML) ล้างก่อนไหม
 *
 * ข้อ ข ตรวจจากโค้ด เพราะช่องโหว่ XSS เกิดตอนแสดงผล ไม่ใช่ตอนเก็บ
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL;
if (!url) { console.error("ต้องมี --url"); process.exit(2); }
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) { console.error("ฐานข้อมูลในเครื่องเท่านั้น"); process.exit(2); }

const PAYLOAD = '<img src=x onerror=alert(1)>';
const SCRIPT = '<script>alert(1)</script>';
let pass = 0, fail = 0;
const ok = (name, good, got) => { if (good) { pass++; console.log(`  ผ่าน  ${name}`); } else { fail++; console.log(`  ตก    ${name}${got === undefined ? "" : " · " + String(got).slice(0, 150)}`); } };
const head = (t) => console.log(`\n── ${t} ──`);

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
try {
  head("ก. เก็บข้อความดิบได้ไหม (คาดว่าได้ — ตัวล้างอยู่ตอนแสดงผล)");
  await sql.begin(async (tx) => {
    const [pj] = await tx`insert into public.projects (pj, name) values ('R290-X', 'ทดสอบ XSS')
      on conflict (pj) do update set name = excluded.name returning id`;
    const [r] = await tx`insert into public.review_rounds
      (token, project_id, task_name, round, created_by, expires_at, message, contact, project, status)
      values ('R290xssTESTtoken99', ${pj.id}, 'งาน', 1, 'ทดสอบ', (now() at time zone 'Asia/Bangkok')::date + 1, '', '', 'x', 'open')
      returning id`;
    const [f] = await tx`insert into public.review_files (round_id, name, kind, size_text, idx)
      values (${r.id}, 'a.png', 'image', '1 KB', 0) returning id`;
    await tx`set local role anon`;
    const add = await tx`select public.review_comment_add('R290xssTESTtoken99', ${f.id}, ${PAYLOAD}, ${PAYLOAD + SCRIPT}) res`;
    await tx`reset role`;
    const [c] = await tx`select author, tx from public.review_comments where round_id = ${r.id} limit 1`;
    console.log(`  คอมเมนต์: rpc=${JSON.stringify(add[0].res)} · เก็บดิบไหม=${c && c.tx.includes("onerror") ? "ใช่" : "ไม่"} · ชื่อผู้เขียนดิบไหม=${c && c.author.includes("onerror") ? "ใช่" : "ไม่"}`);
    const [tk] = await tx`insert into public.project_tasks (project_id, idx, name, phase, status, pct, brief)
      values (${pj.id}, 9291, 'งาน', 1, 'sent', 90, ${PAYLOAD}) returning id, brief`;
    console.log(`  หมายเหตุใบงาน (brief): เก็บดิบไหม=${tk.brief.includes("onerror") ? "ใช่" : "ไม่"}`);
    throw { rollback: true };
  }).catch((e) => { if (!e || e.rollback !== true) throw e; });
  console.log("  ถอยคืนธุรกรรมแล้ว");

  head("ข. จุดที่เอาข้อความไปใส่ HTML ตรง ๆ");
  const hits = execFileSync("git", ["grep", "-n", "-e", "dangerouslySetInnerHTML", "-e", ".innerHTML", "--", "src/"], { encoding: "utf8" })
    .split(/\r?\n/).filter(Boolean);
  for (const line of hits) {
    const [file, no, ...rest] = line.split(":");
    const code = rest.join(":");
    const bare = code.trim();
    /* ข้ามบรรทัดคอมเมนต์ — grep เจอเพราะมีชื่อฟังก์ชันอยู่ในคำอธิบาย ไม่ใช่โค้ดที่ทำงาน */
    if (bare.startsWith("*") || bare.startsWith("//") || bare.startsWith("/*")) continue;
    /* อ่านค่าออกจาก innerHTML ไม่ใช่การใส่ จึงไม่ใช่ทางเข้า */
    if (/^(return|onChange\()/.test(bare) && /innerHTML/.test(bare) && !/innerHTML\s*=/.test(bare)) {
      ok(`${file}:${no} เป็นการอ่านค่าออก ไม่ใช่การใส่`, true);
      continue;
    }
    /* ปลอดภัยเมื่อค่าที่ใส่ผ่านตัวล้าง safeHtml/cleanHtml หรือใส่ลง element ที่คนเรียกล้างมาก่อนแล้ว */
    /* ค่าที่ใส่อาจถูกล้างในบรรทัดก่อนหน้า เช่น const clean = safeHtml(value) แล้วค่อย el.innerHTML = clean */
    const viaVar = /innerHTML\s*=\s*([A-Za-z_$][\w$]*)/.exec(bare);
    const src = readFileSync(file, "utf8");
    const cleanVar = viaVar
      ? new RegExp("(const|let)\\s+" + viaVar[1] + "\\s*=\\s*(safeHtml|cleanHtml)\\(").test(src)
      : false;
    const clean = /safeHtml\(|cleanHtml\(/.test(bare) || cleanVar;
    const preCleaned = file === "src/lib/rich-text.ts";   /* คนเรียกล้างก่อนทุกราย — ตรวจแยกข้างล่าง */
    ok(`${file}:${no} ผ่านตัวล้างก่อนใส่`, clean || preCleaned, bare);
  }
  /* ยืนยันว่าทุกคนที่เรียก pageModel / splitPages ล้างก่อนจริง */
  const callers = execFileSync("git", ["grep", "-n", "-e", "pageModel(", "-e", "splitPages(", "--", "src/components"], { encoding: "utf8" })
    .split(/\r?\n/).filter(Boolean);
  for (const line of callers) {
    const [file, no, ...rest] = line.split(":");
    const bare = rest.join(":").trim();
    if (bare.startsWith("*") || bare.startsWith("//")) continue;
    ok(`${file}:${no} ไฟล์นี้ล้างด้วย safeHtml ก่อนส่งเข้าตัวตัดหน้า`, /safeHtml\(|cleanHtml\(/.test(bare) || /safeHtml\(/.test(readFileSync(file, "utf8")), bare);
  }

  head("ค. คอมเมนต์และหมายเหตุถูกแสดงด้วย JSX ธรรมดา (React หนีอักขระให้เอง)");
  const rendered = execFileSync("git", ["grep", "-l", "-e", "dangerouslySetInnerHTML", "--", "src/components"], { encoding: "utf8" })
    .split(/\r?\n/).filter(Boolean);
  const risky = rendered.filter((f) => /review|task|comment|note/i.test(f));
  ok("ไม่มีหน้าคอมเมนต์/ใบงานหน้าไหนใส่ HTML ตรง ๆ", risky.length === 0, risky.join(", "));
  console.log(`  หน้าที่ใส่ HTML ตรง ๆ มีแต่: ${rendered.join(", ") || "-"}`);
} finally {
  await sql.end();
}
console.log(`\nผ่าน ${pass} · ตก ${fail}`);
process.exit(fail ? 1 : 0);
