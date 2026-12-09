#!/usr/bin/env node
/*
 * กู้ข้อมูลกลับจากไฟล์สำรองของ /api/backup (QA Round 7 · ด่านความปลอดภัยรอบ 7.2)
 *
 * ทำไมต้องมีเครื่องมือนี้ — ไฟล์สำรองเป็น JSON ซึ่งแยกไม่ออกเองว่าช่องไหนเป็น
 * "รายการของฐานข้อมูล" (text[]) และช่องไหนเป็น "ก้อน JSON" (jsonb)
 * ถ้าโหลดกลับแบบตรงไปตรงมา ตารางพนักงานกับบัญชีผู้ใช้จะเข้าไม่ได้เลยสักแถว
 * (พิสูจน์แล้วตอนซ้อมกู้คืนครั้งแรก — ได้ระบบที่ไม่มีพนักงานและไม่มีใครล็อกอินได้)
 *
 * ตัวนี้อ่านโครงของฐานข้อมูลปลายทางก่อน แล้วแปลงค่าตามชนิดจริงของแต่ละช่อง
 *
 * วิธีใช้
 *   node tools/restore.mjs --file backup.json --url "postgresql://...localhost..." --check
 *   node tools/restore.mjs --file backup.json --url "postgresql://...localhost..."
 *
 *   --check               ซ้อมกู้จริงแล้วถอยคืน ฐานข้อมูลกลับเป็นเหมือนเดิม (ทำอันนี้ก่อนเสมอ)
 *                         ตรวจความสมบูรณ์ของไฟล์ด้วยด่านชุดเดียวกับการกู้จริงทุกข้อ
 *   --force-broken-file --yes-i-accept-data-loss
 *                         ข้ามด่านความสมบูรณ์ของไฟล์ ต้องสั่งทั้งสองอย่างพร้อมกัน
 *                         ใช้เมื่อยอมรับแล้วว่าจะได้ระบบที่ข้อมูลบางตารางขาดไป
 *   --allow-target <host> อนุญาตปลายทางที่ไม่ใช่เครื่องตัวเอง ต้องพิมพ์ชื่อโฮสต์ให้ตรงเป๊ะ
 *   --wipe                ล้างตารางที่อยู่ในไฟล์ก่อนใส่ของเก่ากลับ (ใช้ตอนกู้ลงฐานข้อมูลใหม่
                        ที่เพิ่งลง migration เสร็จ ซึ่งมีข้อมูลตั้งต้นติดมาด้วย)
  --tables a,b          จำกัดเฉพาะบางตาราง
 *   --keep-going          ตารางที่ไม่มีใครอ้างถึง ถ้าพลาดให้ข้ามไปแทนการหยุดทั้งงาน
 *   --replica-role        ยอมให้ใช้ session_replication_role = replica ถ้าปิดทริกเกอร์รายตารางไม่ได้
 *
 * --check ไม่ใช่การอ่านเฉย ๆ — มันใส่ข้อมูลจริงทุกแถวในธุรกรรมที่ถอยคืนตอนจบ
 * ของเดิมนับแถวแล้วข้าม จึงขึ้นว่า "ตรวจผ่าน" ทั้งที่กู้จริงล้มทุกครั้ง (BUG-01)
 *
 * ── ทริกเกอร์ ─────────────────────────────────────────────────
 * ตารางงานมีทริกเกอร์กฎธุรกิจอยู่ เช่น ใบลาต้องมีสายอนุมัติ ใบเสนอราคาต้องมีรายการ
 * กฎพวกนี้ถูกต้องตอนคนกรอกของใหม่ แต่ตอนกู้ของเก่ากลับทำให้ใส่ไม่ได้เลยสักแถว
 *
 * ทางที่เลือก: ปิดเฉพาะทริกเกอร์ของผู้ใช้รายตาราง (alter table ... disable trigger user)
 *   - ปิดแค่กฎธุรกิจ ทริกเกอร์ของ foreign key ยังทำงาน ความสัมพันธ์จึงยังถูกตรวจตลอด
 *   - เป็น DDL ซึ่งอยู่ในธุรกรรม ถอยคืนเมื่อไรทริกเกอร์กลับมาเองทันที
 *   - ต้องเป็นเจ้าของตาราง (บน Supabase บทบาท postgres เป็นเจ้าของตารางใน public)
 *
 * ทางสำรอง session_replication_role = replica ต้องสั่ง --replica-role เองเท่านั้น
 *   - ปิด "ทุก" ทริกเกอร์รวมทั้งของ foreign key ความสัมพันธ์จึงไม่ถูกตรวจระหว่างใส่
 *     ไฟล์ที่ข้อมูลพังอยู่แล้วจะเข้าไปได้เงียบ ๆ และกลายเป็นข้อมูลลอยถาวร
 *   - ต้องการสิทธิ์ superuser หรือสิทธิ์ SET บนค่านี้ ซึ่งบทบาท postgres ของ Supabase
 *     อาจไม่มี ถ้าสั่งไม่ผ่านจะหยุดพร้อมบอกเหตุ ไม่กู้ต่อแบบเปิดทริกเกอร์ทิ้งไว้
 *   - เพราะปิดการตรวจ FK ไปด้วย จึงบังคับตรวจความสัมพันธ์ทุกเส้นซ้ำก่อน commit เสมอ
 *
 * ── ตรวจก่อนแตะฐานข้อมูล (R4-01 · ทุกโหมด) ────────────────────
 *   ok === true · complete === true · trouble เป็นรายการว่าง
 *   รายชื่อตารางครบตาม counts · จำนวนแถวทุกตารางตรงกับ counts
 *   rows เท่ากับผลบวกของ counts · ทุกแถวเป็นวัตถุจริง
 *   ลายนิ้วมือ sha256 ตรงกับเนื้อไฟล์ (ไฟล์รุ่น 3 ขึ้นไป)
 * ข้อไหนไม่ผ่าน = หยุดก่อนต่อฐานข้อมูล ไม่มีการเขียนอะไรเลย
 *
 * ── ตรวจก่อน commit (ทุกโหมด) ─────────────────────────────────
 *   1. จำนวนแถวแต่ละตารางต้องเท่ากับในไฟล์
 *   2. foreign key ทุกเส้นต้องไม่มีแถวที่ชี้ไปหาของที่ไม่มีอยู่
 *   3. ตัวนับของ sequence ต้องถูกดันให้พ้นค่าสูงสุดที่กู้เข้าไป
 * ข้อไหนไม่ผ่าน = ถอยคืนทั้งงาน ไม่มีการกู้แบบครึ่ง ๆ
 *
 * ด่านปลายทาง: อนุญาตเองเฉพาะเครื่องตัวเอง (localhost, 127.0.0.1, ::1)
 * ปลายทางอื่นต้องพิมพ์ --allow-target ให้ตรงกับโฮสต์ในที่อยู่ ไม่มีทางลัดอื่น
 *
 * ที่อยู่ฐานข้อมูลรับทางบรรทัดคำสั่งหรือตัวแปรสภาพแวดล้อม RESTORE_URL เท่านั้น
 * ห้ามเขียนกุญแจหรือรหัสผ่านลงในไฟล์นี้
 *
 * ก่อนรัน ฐานข้อมูลปลายทางต้องมีโครงตารางครบแล้ว — ดูขั้นตอนใน tools/RESTORE.md
 */

import fs from "node:fs";
import crypto from "node:crypto";
import postgres from "postgres";

const argv = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(name);

const FILE = arg("--file");
const URL_IN = arg("--url") || process.env.RESTORE_URL || "";
const ALLOW_TARGET = arg("--allow-target");
const ONLY = arg("--tables").split(",").map((s) => s.trim()).filter(Boolean);
const CHECK = has("--check");
const KEEP_GOING = has("--keep-going");
const ALLOW_REPLICA = has("--replica-role");
const WIPE = has("--wipe");

/* ── ซ่อนที่อยู่และรหัสผ่านก่อนพิมพ์อะไรออกจอ ───────────────────
   ข้อความผิดพลาดของไดรเวอร์ชอบพ่วงชื่อโฮสต์หรือที่อยู่เต็มมาด้วย
   ถ้าปล่อยไป ที่อยู่ฐานข้อมูลจะไปโผล่ในบันทึกของเครื่องมืออื่น */
const SECRET = [];
const safe = (msg, err) => {
  let s = String(msg ?? "");
  for (const v of SECRET) if (v && v.length > 2) s = s.split(v).join("<ซ่อน>");
  s = s.replace(/postgres(?:ql)?:\/\/\S+/gi, "<ซ่อน>");
  const code = err && err.code ? ` [รหัส ${err.code}]` : "";
  return s + code;
};
const say = (s) => process.stdout.write(s + "\n");
const die = (msg, err) => {
  process.stderr.write("หยุด: " + safe(msg, err) + "\n");
  process.exit(1);
};

if (!FILE) die("ไม่ได้บอกว่าไฟล์สำรองอยู่ที่ไหน (--file)");
if (!URL_IN) die("ไม่ได้บอกที่อยู่ฐานข้อมูลปลายทาง (--url หรือ RESTORE_URL)");

/* ── ด่านปลายทาง: ตรวจก่อนต่อฐานข้อมูลเสมอ ───────────────────── */
const SELF = ["localhost", "127.0.0.1", "::1"];
let host = "";
let parsed;
try {
  parsed = new URL(URL_IN);
} catch {
  die("ที่อยู่ฐานข้อมูลอ่านไม่ออก — ต้องขึ้นต้นด้วย postgresql:// และมีชื่อโฮสต์");
}
if (!/^postgres(ql)?:$/.test(parsed.protocol)) die("ที่อยู่ฐานข้อมูลต้องขึ้นต้นด้วย postgresql://");
/* new URL เก็บ IPv6 ไว้ในวงเล็บเหลี่ยม ตัดออกก่อนเทียบ */
host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
if (!host) die("ที่อยู่ฐานข้อมูลไม่มีชื่อโฮสต์");
SECRET.push(URL_IN, host, parsed.username, parsed.password, parsed.href);

/*
 * ด่านแข็ง: ฐานข้อมูลของ Supabase ห้ามเป็นปลายทางของเครื่องมือนี้ (รอบที่ 283)
 *
 * เครื่องมือนี้ใส่ข้อมูลทับและมี --wipe ที่ล้างตารางก่อนใส่
 * พิมพ์ที่อยู่ผิดทีเดียวแล้วเผลอใส่ --allow-target ให้ตรง ก็ล้างของจริงได้ทันที
 * ด่านนี้จึงไม่มีทางลัด ไม่มีธงเปิด ไม่สนใจ --allow-target
 *
 * กู้ข้อมูลลงระบบจริงต้องทำอีกทางหนึ่ง (ดู RESTORE.md หัวข้อ "กู้ลงของจริง")
 * ไม่ใช่เพราะกู้ไม่ได้ แต่เพราะขั้นตอนนั้นต้องมีคนตัดสินใจทีละขั้น
 * ไม่ใช่คำสั่งเดียวที่พิมพ์ผิดแล้วจบ
 */
if (/(^|\.)supabase\.co$|(^|\.)pooler\.supabase\.com$/.test(host)) {
  die(
    "ปฏิเสธ: ปลายทางเป็นฐานข้อมูลของ Supabase — เครื่องมือนี้ใช้กับฐานข้อมูลทดสอบเท่านั้น " +
      "(ด่านนี้ปิดไม่ได้ ไม่ว่าจะใส่ --allow-target หรือ --wipe)",
  );
}

const isSelf = SELF.includes(host);
const allowed = ALLOW_TARGET ? ALLOW_TARGET.trim().toLowerCase() : "";
if (!isSelf) {
  if (!allowed) {
    die(
      "ปลายทางนี้ไม่ใช่เครื่องตัวเอง และยังไม่ได้รับอนุญาต — " +
        "ถ้าแน่ใจว่าเป็นฐานข้อมูลทดสอบ ให้ใส่ --allow-target พร้อมชื่อโฮสต์ให้ตรงเป๊ะ",
    );
  }
  /* เทียบแบบตรงทั้งชื่อเท่านั้น ไม่ใช่แค่ขึ้นต้นหรือมีคำนั้นอยู่
     ไม่งั้น company.example.evil.com จะผ่านด่านของ company.example */
  if (allowed !== host) {
    die("ชื่อโฮสต์ที่อนุญาตไม่ตรงกับชื่อโฮสต์ในที่อยู่ฐานข้อมูล — ต้องพิมพ์ให้ตรงทั้งชื่อ");
  }
}

/* ── อ่านไฟล์สำรอง (ก่อนต่อฐานข้อมูล) ────────────────────────── */
let file;
try {
  file = JSON.parse(fs.readFileSync(FILE, "utf8"));
} catch (e) {
  die("ไฟล์สำรองอ่านไม่ได้หรือไม่ใช่ JSON ที่สมบูรณ์ — " + e.message);
}
if (!file || typeof file !== "object" || !file.tables || typeof file.tables !== "object") {
  die("ไฟล์นี้ไม่ใช่ไฟล์สำรองของระบบ (ไม่มีช่อง tables)");
}
const inFile = Object.keys(file.tables).filter((t) => Array.isArray(file.tables[t]));
if (inFile.length === 0) die("ไฟล์สำรองไม่มีตารางสักตาราง");

/*
 * ทะเบียนผู้ใช้ของระบบยืนยันตัวตน — ต้องเข้าก่อน public.user_accounts เสมอ
 * ไฟล์รุ่น 1 ไม่มีช่องนี้ กู้ไม่ได้จริงถ้าปลายทางยังไม่มีบัญชีเหล่านั้นอยู่ก่อน
 */
const AUTH_USERS = Array.isArray(file.auth_users) ? file.auth_users : null;
if (!AUTH_USERS) {
  say("คำเตือน: ไฟล์สำรองนี้ไม่มีทะเบียนผู้ใช้ (auth_users) — เป็นไฟล์รุ่นเก่า");
  say("   ถ้าปลายทางยังไม่มีบัญชีเหล่านั้นอยู่ก่อน ตาราง user_accounts จะเข้าไม่ได้เลย (23503)");
  say("   สำรองใหม่ด้วย /api/backup รุ่นปัจจุบันก่อนจะปลอดภัยกว่า");
}

/*
 * ── ด่านความสมบูรณ์ของไฟล์ (R4-01) ───────────────────────────
 *
 * ของเดิมเอา file.trouble มาพิมพ์เป็น "หมายเหตุ" แล้วกู้ต่อไปเลย
 * และไม่เคยอ่าน file.ok / file.complete กับไม่เคยเทียบรายชื่อตารางกับ counts
 *
 * ผลที่พิสูจน์แล้วตอนตรวจรอบ 4: ไฟล์ที่ประกาศตัวว่า ok:false, complete:false
 * และถอด system_settings / approval_routes / request_rights ออกทั้งตาราง
 * กู้ผ่าน exit 0 พร้อมข้อความ "กู้คืนครบทุกตาราง" ได้ระบบที่ไม่มีสายอนุมัติ
 * ด่าน foreign key จับไม่ได้ เพราะไม่มีใครอ้างถึงตารางพวกนั้น
 *
 * ด่านนี้จึงตรวจให้ครบก่อน "แตะฐานข้อมูล" แม้แต่คำสั่งเดียว
 * ตรวจเหมือนกันทั้งโหมด --check และโหมดกู้จริง
 */
const digestOf = (f) => {
  /* ลายนิ้วมือของเนื้อไฟล์ — เรียงชื่อตารางให้คงที่ก่อน ไม่งั้นลำดับช่องทำให้ค่าเปลี่ยน */
  const names = Object.keys(f.tables).sort();
  const body = { counts: f.counts ?? null, auth_users: f.auth_users ?? null };
  for (const n of names) body[`t:${n}`] = f.tables[n];
  return "sha256:" + crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
};

function fileProblems(f) {
  const bad = [];
  /* 1. ธงที่ตัวสร้างไฟล์ประกาศเอง */
  if (f.ok !== true) bad.push(`ช่อง ok ไม่ใช่ true (${JSON.stringify(f.ok ?? null)}) — ตอนสำรองไม่สำเร็จ`);
  if (f.complete !== true) bad.push(`ช่อง complete ไม่ใช่ true (${JSON.stringify(f.complete ?? null)}) — ไฟล์นี้ไม่ครบ`);
  if (!Array.isArray(f.trouble)) bad.push("ช่อง trouble ต้องเป็นรายการ (ไฟล์รุ่นเก่าหรือถูกแก้)");
  else if (f.trouble.length) bad.push(`ตอนสำรองมีปัญหา ${f.trouble.length} ข้อ: ${f.trouble.slice(0, 5).join(" · ")}`);

  /* 2. โครงของไฟล์ */
  if (!f.kind || f.kind !== "database") bad.push(`ช่อง kind ไม่ใช่ "database" — ไม่ใช่ไฟล์สำรองฐานข้อมูลของระบบนี้`);
  if (!Array.isArray(f.auth_users)) bad.push("ไม่มีทะเบียนผู้ใช้ (auth_users) — กู้แล้วไม่มีใครล็อกอินได้");
  if (!f.counts || typeof f.counts !== "object") bad.push("ไม่มีช่อง counts — เทียบความครบไม่ได้เลย");

  /* 3. รายชื่อตารางต้องครบตาม counts และจำนวนแถวต้องตรง
        counts มีช่อง "auth.users" ด้วย ซึ่งอยู่แยกใน auth_users ไม่ได้อยู่ใน tables */
  if (f.counts && typeof f.counts === "object") {
    const want = Object.keys(f.counts).filter((k) => k !== "auth.users");
    const missing = want.filter((t) => !Array.isArray(f.tables?.[t]));
    if (missing.length) bad.push(`ตารางที่ counts บอกว่ามี แต่ในไฟล์ไม่มีข้อมูล ${missing.length} ตาราง: ${missing.slice(0, 8).join(", ")}`);
    const off = [];
    for (const t of want) {
      if (!Array.isArray(f.tables?.[t])) continue;
      if (f.tables[t].length !== f.counts[t]) off.push(`${t}: counts ${f.counts[t]} แต่ในไฟล์ ${f.tables[t].length} แถว`);
    }
    if (off.length) bad.push(`จำนวนแถวไม่ตรงกับ counts ${off.length} ตาราง: ${off.slice(0, 6).join(" · ")}`);

    const extra = Object.keys(f.tables ?? {}).filter((t) => !(t in f.counts));
    if (extra.length) bad.push(`ตารางที่อยู่ในไฟล์แต่ counts ไม่รู้จัก ${extra.length} ตาราง: ${extra.slice(0, 8).join(", ")}`);

    if (Array.isArray(f.auth_users) && typeof f.counts["auth.users"] === "number"
        && f.auth_users.length !== f.counts["auth.users"]) {
      bad.push(`ทะเบียนผู้ใช้: counts ${f.counts["auth.users"]} แต่ในไฟล์ ${f.auth_users.length} บัญชี`);
    }

    /* ยอดรวมที่หัวไฟล์ประกาศ ต้องเท่ากับผลบวกของ counts */
    const sum = Object.values(f.counts).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0);
    if (typeof f.rows === "number" && f.rows !== sum) bad.push(`ช่อง rows บอก ${f.rows} แต่ counts รวมได้ ${sum}`);
  }

  /* 4. แถวที่ไม่ใช่วัตถุ = ไฟล์ถูกตัดหรือถูกแก้มือ */
  for (const t of Object.keys(f.tables ?? {})) {
    const rows = f.tables[t];
    if (!Array.isArray(rows)) { bad.push(`ตาราง ${t} ไม่ใช่รายการแถว`); continue; }
    const weird = rows.findIndex((r) => r === null || typeof r !== "object" || Array.isArray(r));
    if (weird >= 0) bad.push(`ตาราง ${t} แถวที่ ${weird + 1} ไม่ใช่ข้อมูลแถว`);
  }

  /* 5. ลายนิ้วมือ — จับไฟล์ที่ถูกแก้หลังสำรอง
        ไฟล์รุ่น 2 ไม่มีช่องนี้ จึงเตือนแต่ไม่หยุด (ยังมีด่าน 1-4 คุมอยู่) */
  if (typeof f.digest === "string" && f.digest) {
    const got = digestOf(f);
    if (got !== f.digest) bad.push("ลายนิ้วมือ (digest) ไม่ตรงกับเนื้อไฟล์ — ไฟล์ถูกแก้หลังสำรอง");
  }
  return bad;
}

const FORCE = has("--force-broken-file") && has("--yes-i-accept-data-loss");
const problems = fileProblems(file);
if (problems.length) {
  say("ด่านความสมบูรณ์ของไฟล์: ไม่ผ่าน");
  problems.forEach((p) => say("   ✗ " + p));
  if (!FORCE) {
    die(
      "ไฟล์สำรองนี้ไม่สมบูรณ์ จึงไม่เริ่มกู้ และยังไม่ได้แตะฐานข้อมูลเลย\n" +
        "   สำรองใหม่ด้วย /api/backup รุ่นปัจจุบันแล้วใช้ไฟล์นั้น\n" +
        "   ถ้าจำเป็นจริง ๆ ต้องยอมรับว่าจะได้ระบบที่ข้อมูลขาด ให้สั่งทั้งสองอย่างนี้พร้อมกัน:\n" +
        "     --force-broken-file --yes-i-accept-data-loss",
    );
  }
  say("");
  say("⚠  สั่งข้ามด่านด้วย --force-broken-file --yes-i-accept-data-loss");
  say("⚠  จะกู้จากไฟล์ที่ไม่สมบูรณ์ ตารางที่ขาดจะว่างเปล่าหลังกู้ และไม่มีใครเตือนอีก");
  say("⚠  ข้อที่ไม่ผ่านอยู่ข้างบน — อ่านให้ครบก่อนปล่อยให้ทำงานต่อ");
  say("");
} else {
  say(`ด่านความสมบูรณ์ของไฟล์: ผ่าน${file.digest ? " (ลายนิ้วมือตรง)" : " (ไฟล์รุ่นเก่า ไม่มีลายนิ้วมือ)"}`);
}
if (typeof file.digest !== "string" || !file.digest) {
  say("   คำเตือน: ไฟล์นี้ไม่มีลายนิ้วมือ จึงตรวจไม่ได้ว่าถูกแก้หลังสำรองหรือไม่");
}

say(`ไฟล์สำรอง: ${FILE}`);
say(`   ประทับเวลา ${file.at ?? "ไม่ระบุ"} · ${inFile.length} ตาราง · ${file.rows ?? "?"} แถวตามที่ไฟล์บอก`);
say(`ปลายทาง: ${isSelf ? "เครื่องตัวเอง" : "โฮสต์ที่อนุญาตไว้"} · ${CHECK ? "โหมดซ้อมกู้ ใส่จริงแล้วถอยคืน" : "โหมดกู้คืนจริง"}\n`);

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let exitCode = 0;
try {
  /* ── โครงของฐานข้อมูลปลายทาง ──────────────────────────────── */
  const cols = await sql`
    select table_name, column_name, data_type, udt_name,
           is_identity, identity_generation
      from information_schema.columns
     where table_schema = 'public'
     order by table_name, ordinal_position`;
  if (cols.length === 0) {
    die("ฐานข้อมูลปลายทางยังไม่มีตารางเลย — ต้องรัน migration ให้ครบก่อน (ดู tools/RESTORE.md)");
  }

  const shape = new Map();
  for (const c of cols) {
    if (!shape.has(c.table_name)) shape.set(c.table_name, new Map());
    shape.get(c.table_name).set(c.column_name, {
      isArray: c.data_type === "ARRAY",
      isJson: c.udt_name === "jsonb" || c.udt_name === "json",
      jsonType: c.udt_name,
      /* ช่องที่ฐานข้อมูลออกเลขให้เองแบบ ALWAYS ปฏิเสธค่าที่ส่งมาตรง ๆ (428C9)
         แต่เลขเดิมคือสิ่งที่ตารางอื่นอ้างถึง จึงต้องยืนยันด้วย overriding system value */
      alwaysId: c.is_identity === "YES" && c.identity_generation === "ALWAYS",
    });
  }

  const pks = await sql`
    select tc.table_name, kcu.column_name
      from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu
        on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
     where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'
     order by kcu.ordinal_position`;
  const pkOf = new Map();
  for (const p of pks) {
    if (!pkOf.has(p.table_name)) pkOf.set(p.table_name, []);
    pkOf.get(p.table_name).push(p.column_name);
  }

  /* ── ตรวจโครงก่อนแตะข้อมูล ────────────────────────────────── */
  const targets = ONLY.length ? inFile.filter((t) => ONLY.includes(t)) : inFile;
  const missingTable = [];
  const missingCol = [];
  for (const t of targets) {
    const have = shape.get(t);
    if (!have) { missingTable.push(t); continue; }
    const rows = file.tables[t];
    if (!rows.length) continue;
    for (const c of Object.keys(rows[0])) if (!have.has(c)) missingCol.push(`${t}.${c}`);
  }
  if (missingTable.length) say(`ตารางที่มีในไฟล์แต่ไม่มีในฐานข้อมูลปลายทาง (${missingTable.length}): ${missingTable.join(", ")}`);
  if (missingCol.length) say(`ช่องที่มีในไฟล์แต่ไม่มีในตารางปลายทาง (${missingCol.length}): ${missingCol.join(", ")}`);
  if (missingCol.length && !KEEP_GOING) {
    die("โครงไม่ตรงกัน — รัน migration ให้ตรงรุ่นกับไฟล์สำรองก่อน หรือใส่ --keep-going ถ้าตั้งใจข้าม");
  }

  /* ── ตารางที่ไม่มีกุญแจหลัก: บอกความเสี่ยงไว้ แต่ยังกู้ให้ตามปกติ ── */
  const noPk = targets.filter((t) => shape.has(t) && !(pkOf.get(t) ?? []).length && file.tables[t].length);
  if (noPk.length) {
    say(`คำเตือน: ${noPk.length} ตารางไม่มีกุญแจหลัก — ${noPk.join(", ")}`);
    say("   ตารางพวกนี้กันข้อมูลซ้ำไม่ได้ ถ้ากู้ไฟล์เดิมซ้ำอีกครั้งจะได้ข้อมูลเพิ่มเป็นสองเท่า");
    say("   เครื่องมือยังกู้ให้ตามปกติ ไม่ได้ข้ามให้");
  }

  /*
   * ── ความสัมพันธ์ที่ตารางอ้างถึงตัวเอง ───────────────────────
   * เช่นพนักงานชี้ไปหาหัวหน้าซึ่งก็เป็นพนักงานอีกแถวในตารางเดียวกัน
   * เรียงลำดับ "ตาราง" อย่างเดียวไม่พอ ต้องเรียง "แถว" ด้วย
   * ไม่งั้นแถวที่หัวหน้าอยู่ท้ายไฟล์จะใส่ไม่ได้ (เจอจริงตอน QA Round 7.3)
   * อ่านจากโครงจริง ไม่ได้เดาว่ามีแค่ช่องหัวหน้า
   */
  const selfRef = await sql`
    select c.conrelid::regclass::text as tbl,
           (select array_agg(a.attname order by x.ord)
              from unnest(c.conkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = x.attnum) as cols,
           (select array_agg(a.attname order by x.ord)
              from unnest(c.confkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = x.attnum) as refcols
      from pg_constraint c
     where c.contype = 'f' and c.conrelid = c.confrelid
       and c.connamespace = 'public'::regnamespace`;
  const selfOf = new Map();
  for (const s of selfRef) {
    const t = s.tbl.replace(/^public\./, "").replace(/"/g, "");
    if (!selfOf.has(t)) selfOf.set(t, []);
    selfOf.get(t).push({ cols: s.cols, refcols: s.refcols });
  }
  if (selfOf.size) say(`ตารางที่อ้างถึงตัวเอง: ${[...selfOf.keys()].join(", ")} — จะเรียงลำดับแถวให้แม่เข้าก่อนลูก`);

  /* ── เรียงลำดับตามความสัมพันธ์ และหาว่าตารางไหนเป็นตารางแม่ ── */
  const fks = await sql`
    select tc.table_name as child, ccu.table_name as parent
      from information_schema.table_constraints tc
      join information_schema.constraint_column_usage ccu
        on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
     where tc.table_schema = 'public' and tc.constraint_type = 'FOREIGN KEY'`;
  const needs = new Map(targets.map((t) => [t, new Set()]));
  /* ตารางแม่ = มีตารางอื่นอ้างถึง ถ้ากู้ไม่สำเร็จจะปล่อยผ่านไม่ได้ */
  const isParent = new Set();
  for (const f of fks) {
    if (f.child === f.parent) continue;
    if (needs.has(f.child) && needs.has(f.parent)) {
      needs.get(f.child).add(f.parent);
      isParent.add(f.parent);
    }
  }
  const order = [];
  const seen = new Set();
  const visit = (t, trail = new Set()) => {
    if (seen.has(t) || trail.has(t)) return;
    trail.add(t);
    for (const p of needs.get(t) ?? []) visit(p, trail);
    seen.add(t);
    order.push(t);
  };
  targets.forEach((t) => visit(t));

  /* ── นับแถวก่อนกู้ ─────────────────────────────────────────── */
  const before = new Map();
  for (const t of order) {
    if (!shape.has(t)) continue;
    const r = await sql.unsafe(`select count(*)::int c from public."${t}"`);
    before.set(t, r[0].c);
  }

  /*
   * เรียงแถวของตารางที่อ้างถึงตัวเอง: รอบแรกเอาแถวที่ไม่มีแม่
   * รอบถัดไปเอาแถวที่แม่เข้าไปแล้ว วนจนครบ — ไม่ปิดการตรวจความสัมพันธ์ ไม่แก้ค่าในไฟล์
   * วนแล้วไม่คืบหน้า = มีวงจรหรือแม่ไม่มีอยู่จริง ให้หยุดพร้อมบอกว่าแถวไหน
   */
  const keyOf = (row, cols) => cols.map((c) => (row[c] === null || row[c] === undefined ? "\u0000" : String(row[c]))).join("\u0001");
  async function orderRows(db, t, rows) {
    const links = selfOf.get(t);
    if (!links || rows.length < 2) return rows;

    /* แม่ที่มีอยู่ในฐานข้อมูลอยู่แล้วก็นับว่าพร้อม (กรณีกู้ซ้ำ) */
    const done = new Set();
    for (const fk of links) {
      const cols = fk.refcols.map((c) => `"${c}"`).join(", ");
      const have = await db.unsafe(`select ${cols} from public."${t}"`);
      for (const r of have) done.add(keyOf(r, fk.refcols));
    }

    const pk = pkOf.get(t) ?? [];
    const out = [];
    let pending = rows.slice();
    const ready = (r) =>
      links.every((fk) => fk.cols.every((c) => r[c] === null || r[c] === undefined) || done.has(keyOf(r, fk.cols)));

    while (pending.length) {
      const wave = pending.filter(ready);
      if (wave.length === 0) {
        /* บอกให้ชัดว่าติดเพราะวงจร หรือเพราะแม่ไม่มีอยู่จริง */
        const stuckKeys = new Set(pending.map((r) => links.map((fk) => keyOf(r, fk.refcols)).join("|")));
        const detail = pending.slice(0, 5).map((r) => {
          const who = pk.length ? pk.map((c) => `${c}=${r[c]}`).join(",") : "(ไม่มีกุญแจหลัก)";
          const parents = links.map((fk) => fk.cols.map((c) => r[c]).join(",")).join(" | ");
          const inFile = stuckKeys.has(links.map((fk) => keyOf(r, fk.cols)).join("|"));
          return `${who} -> แม่ ${parents} ${inFile ? "(อยู่ในกลุ่มที่ติดกันเอง = วงจร)" : "(ไม่มีแม่นี้อยู่จริง)"}`;
        });
        throw new Error(
          `เรียงลำดับแถวของตาราง ${t} ไม่ได้ ${pending.length} แถว — ` +
            `ตรวจแล้วเป็นวงจรหรือชี้ไปหาแถวที่ไม่มีอยู่\n   ` + detail.join("\n   "),
        );
      }
      for (const r of wave) {
        out.push(r);
        for (const fk of links) done.add(keyOf(r, fk.refcols));
      }
      const picked = new Set(wave);
      pending = pending.filter((r) => !picked.has(r));
    }
    return out;
  }

  const valueFor = (table, col, v) => {
    if (v === null || v === undefined) return null;
    const kind = shape.get(table).get(col);
    if (kind.isArray) {
      if (Array.isArray(v)) return v;
      throw new Error(`ช่อง ${col} เป็นรายการ แต่ในไฟล์เป็น ${typeof v}`);
    }
    /* ส่งเป็นข้อความเสมอ แล้วแปะชนิดในคำสั่งเอง (ดูที่ประกอบ placeholder)
       ปล่อยให้ไดรเวอร์เดาชนิดเองจะโดนแปลงเป็น JSON ซ้ำอีกชั้น
       กลายเป็นข้อความก้อนเดียวแทนที่จะเป็นก้อน JSON จริง — ข้อมูลเพี้ยนเงียบ ๆ
       (เจอตอนเทียบข้อมูลต้นทางกับปลายทางทีละช่อง ตอนแก้ BUG-01) */
    if (kind.isJson) return typeof v === "string" ? v : JSON.stringify(v);
    if (typeof v === "object") return JSON.stringify(v);
    return v;
  };

  /*
   * ── ปิดกฎธุรกิจชั่วคราว ───────────────────────────────────────
   * ปิดเฉพาะทริกเกอร์ของผู้ใช้ ทริกเกอร์ของ foreign key ยังทำงานอยู่
   * เป็น DDL จึงอยู่ในธุรกรรมเดียวกัน ถอยคืนเมื่อไรก็กลับมาเอง
   * ตารางไหนไม่ได้เป็นเจ้าของจะสั่งไม่ผ่าน เก็บชื่อไว้บอกแทนการเงียบ
   */
  const trigState = await sql`
    select c.relname as t, g.tgname as g, g.tgenabled as st
      from pg_trigger g
      join pg_class c on c.oid = g.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and not g.tgisinternal
     order by 1, 2`;
  const trigTables = [...new Set(trigState.map((r) => r.t))];
  /* ทริกเกอร์ที่ "ปิดอยู่ก่อนแล้ว" ต้องปิดต่อไป ห้ามเปิดให้เองตอนคืนสภาพ */
  const wasOff = trigState.filter((r) => r.st === "D").map((r) => `${r.t}|${r.g}`);
  const trigBefore = JSON.stringify(trigState.map((r) => [r.t, r.g, r.st]));

  /*
   * ด่านที่ห้ามปิดแม้ตอนกู้คืน (R3-09)
   *
   * กฎธุรกิจปิดได้ เพราะไฟล์สำรองคือข้อมูลที่เคยผ่านกฎพวกนั้นมาแล้ว
   * แต่ด่านที่กัน HTML รันสคริปต์ไม่ใช่กฎธุรกิจ เป็นด่านความปลอดภัย
   * ถ้าปิดด้วย ไฟล์สำรองที่ถูกแก้ไขจะเป็นทางเอา HTML อันตรายเข้าฐานข้อมูลได้
   * (ต้องมีสิทธิ์ฝ่ายบุคคลหรือผู้บริหารอยู่แล้ว แต่ไม่ใช่เหตุให้เปิดทางทิ้งไว้)
   *
   * ด่านนี้ไม่ขัดการกู้คืนของจริง เพราะข้อมูลที่ถูกต้องไม่มีสคริปต์อยู่แล้ว
   * ถ้าติดด่าน แปลว่าไฟล์นั้นมีของที่ไม่ควรมี ซึ่งควรหยุดให้คนดู
   */
  const KEEP_ON = /_guard_html$/;

  async function quietTriggers(tx, tables) {
    const off = [];
    const cannot = [];
    const kept = [];
    for (const t of tables) {
      if (!trigTables.includes(t)) continue;
      try {
        await tx.unsafe(`alter table public."${t}" disable trigger user`);
        off.push(t);
        /* เปิดด่านความปลอดภัยคืนทันที ทีละตัวตามชื่อ */
        for (const r of trigState) {
          if (r.t !== t || r.st === "D" || !KEEP_ON.test(r.g)) continue;
          await tx.unsafe(`alter table public."${t}" enable trigger "${r.g}"`);
          kept.push(`${t}.${r.g}`);
        }
      } catch (e) {
        cannot.push(`${t} (${safe(e.message, e).slice(0, 60)})`);
      }
    }
    if (kept.length) say(`ด่านกัน HTML อันตรายยังเปิดอยู่ ${kept.length} ตัว (ไม่ปิดตามกฎธุรกิจ)`);
    return { off, cannot };
  }

  /*
   * เปิดทริกเกอร์คืนก่อน commit — ขาดขั้นนี้ไม่ได้เด็ดขาด
   * alter table เป็น DDL ที่ commit ไปพร้อมกับข้อมูล ถ้าไม่เปิดคืน
   * ระบบจะเดินต่อแบบไม่มีกฎธุรกิจเลย โดยไม่มีอะไรฟ้อง
   * (โหมดซ้อมรอดเพราะถอยคืน จึงไม่เห็นปัญหานี้ — เจอตอนกู้จริงครั้งแรก)
   */
  async function wakeTriggers(tx, tables) {
    for (const t of tables) {
      await tx.unsafe(`alter table public."${t}" enable trigger user`);
    }
    /* ตัวที่ปิดอยู่ก่อนแล้วต้องปิดกลับให้เหมือนเดิม */
    for (const key of wasOff) {
      const [t, g] = key.split("|");
      if (tables.includes(t)) await tx.unsafe(`alter table public."${t}" disable trigger "${g}"`);
    }
    const now = await tx`
      select c.relname as t, g.tgname as g, g.tgenabled as st
        from pg_trigger g
        join pg_class c on c.oid = g.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and not g.tgisinternal
       order by 1, 2`;
    if (JSON.stringify(now.map((r) => [r.t, r.g, r.st])) !== trigBefore) {
      throw new Error("เปิดทริกเกอร์คืนไม่ครบ — ไม่ commit เพราะระบบจะเดินต่อโดยไม่มีกฎธุรกิจ");
    }
  }

  /*
   * ── ตรวจความสัมพันธ์ทุกเส้นด้วยการถามฐานข้อมูลจริง ──────────
   * ไม่เชื่อว่า "ใส่ผ่านแล้วแปลว่าถูก" เพราะโหมดสำรองอาจปิดการตรวจ FK ไว้
   */
  const fkFull = await sql`
    select c.conname,
           c.conrelid::regclass::text as child,
           c.confrelid::regclass::text as parent,
           (select array_agg(a.attname order by x.ord)
              from unnest(c.conkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = x.attnum) as cols,
           (select array_agg(a.attname order by x.ord)
              from unnest(c.confkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = x.attnum) as refcols
      from pg_constraint c
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;

  /* regclass คืนชื่อแบบที่ psql ใช้: public ตัดสคีมาออก สคีมาอื่นติดมาด้วย
     ต้องประกอบชื่อกลับให้ถูก ไม่งั้นจะได้ public."auth.users" ซึ่งไม่มีอยู่จริง (42P01) */
  const qualify = (s) => (s.includes(".") ? s : `public.${s}`);
  const shortName = (s) => s.replace(/^public\./, "").replace(/"/g, "");
  async function checkFks(tx) {
    const bad = [];
    for (const f of fkFull) {
      const child = qualify(f.child);
      const parent = qualify(f.parent);
      const on = f.cols.map((c, i) => `p."${f.refcols[i]}" = k."${c}"`).join(" and ");
      const notNull = f.cols.map((c) => `k."${c}" is not null`).join(" and ");
      const [row] = await tx.unsafe(
        `select count(*)::int c from ${child} k
          where ${notNull}
            and not exists (select 1 from ${parent} p where ${on})`,
      );
      if (row.c > 0) {
        bad.push(`${shortName(f.child)}.${f.cols.join(",")} -> ${shortName(f.parent)} ชี้ไปหาของที่ไม่มีอยู่ ${row.c} แถว`);
      }
    }
    return bad;
  }

  /*
   * ── ตัวนับเลขที่เอกสาร ────────────────────────────────────────
   * เลขที่ใบงานของระบบนี้เก็บในตาราง doc_counters ซึ่งกู้มาเป็นข้อมูลอยู่แล้ว
   * แต่ช่องที่เป็น serial/identity มี sequence แยกอยู่ข้างนอกแถว
   * กู้เสร็จถ้าไม่ดันตัวนับ ของใหม่แถวแรกจะชนกุญแจหลักของเก่าทันที
   */
  async function bumpSequences(tx, tables) {
    const fixed = [];
    for (const t of tables) {
      const have = shape.get(t);
      if (!have) continue;
      for (const col of have.keys()) {
        const [s] = await tx.unsafe(
          `select pg_get_serial_sequence('public."${t}"', '${col.replace(/'/g, "''")}') as seq`,
        );
        if (!s?.seq) continue;
        const [m] = await tx.unsafe(`select max("${col}")::bigint as m from public."${t}"`);
        if (m?.m === null || m?.m === undefined) continue;
        await tx.unsafe(`select setval('${s.seq}', ${String(m.m)}, true)`);
        fixed.push(`${t}.${col} -> ${m.m}`);
      }
    }
    return fixed;
  }

  /* ── ทะเบียนผู้ใช้ของระบบยืนยันตัวตน ────────────────────────── */
  const authCols = (await sql`
    select column_name, udt_name from information_schema.columns
     where table_schema = 'auth' and table_name = 'users'`);
  async function putAuthUsers(tx) {
    if (!AUTH_USERS || !AUTH_USERS.length) return { put: 0, dup: 0 };
    if (!authCols.length) {
      throw new Error("ปลายทางไม่มีตาราง auth.users — ต่อด้วยบทบาทที่เห็นสคีมา auth ไม่ได้ หรือยังไม่ได้ตั้งระบบยืนยันตัวตน");
    }
    const okCol = new Map(authCols.map((c) => [c.column_name, c.udt_name]));
    const use = Object.keys(AUTH_USERS[0]).filter((c) => okCol.has(c));
    if (!use.includes("id")) throw new Error("ทะเบียนผู้ใช้ในไฟล์ไม่มีช่อง id");
    const names = use.map((c) => `"${c}"`).join(", ");
    const ph = use
      .map((c, i) => {
        const t = okCol.get(c);
        return t === "jsonb" || t === "json" ? `$${i + 1}::text::${t}` : `$${i + 1}`;
      })
      .join(", ");
    const stmt = `insert into auth.users (${names}) values (${ph}) on conflict (id) do nothing`;
    let put = 0;
    let dup = 0;
    for (const [i, u] of AUTH_USERS.entries()) {
      const vals = use.map((c) => {
        const v = u[c];
        if (v === null || v === undefined) return null;
        const t = okCol.get(c);
        if (t === "jsonb" || t === "json") return typeof v === "string" ? v : JSON.stringify(v);
        return typeof v === "object" ? JSON.stringify(v) : v;
      });
      try {
        const out = await tx.unsafe(stmt, vals);
        if (out.count === 0) dup += 1; else put += 1;
      } catch (e) {
        throw new Error(`ใส่ทะเบียนผู้ใช้ไม่ได้ที่แถวที่ ${i + 1}: ${safe(e.message, e).slice(0, 140)}`);
      }
    }
    return { put, dup };
  }

  /* ── ลงมือ ────────────────────────────────────────────────── */
  const result = [];
  const skipped = [];
  let authPut = { put: 0, dup: 0 };
  let trigOff = { off: [], cannot: [] };
  let seqFixed = [];
  let fkBad = [];
  let countBad = [];

  const work = async (tx) => {
    /* ทางสำรองที่ต้องสั่งเอง: ปิดทุกทริกเกอร์รวมทั้งของ foreign key */
    if (ALLOW_REPLICA) {
      try {
        await tx.unsafe("set local session_replication_role = replica");
        say("ปิดทริกเกอร์ด้วย session_replication_role = replica — การตรวจ foreign key ปิดไปด้วย");
        say("   จะตรวจความสัมพันธ์ทุกเส้นซ้ำก่อน commit");
      } catch (e) {
        throw new Error(
          "สั่ง session_replication_role = replica ไม่ผ่าน (ต้องมีสิทธิ์ superuser) — " +
            safe(e.message, e).slice(0, 100),
        );
      }
    } else {
      trigOff = await quietTriggers(tx, order);
      if (trigOff.off.length) say(`ปิดทริกเกอร์กฎธุรกิจชั่วคราว ${trigOff.off.length} ตาราง (ของ foreign key ยังทำงาน)`);
      if (trigOff.cannot.length) {
        throw new Error(
          `ปิดทริกเกอร์ไม่ได้ ${trigOff.cannot.length} ตาราง — ต้องเป็นเจ้าของตาราง ` +
            `หรือสั่ง --replica-role ถ้ายอมรับว่าการตรวจ foreign key จะปิดไปด้วย\n   ` +
            trigOff.cannot.slice(0, 5).join("\n   "),
        );
      }
    }

    /*
     * --wipe — ล้างตารางที่อยู่ในไฟล์ก่อนใส่ของเก่ากลับเข้าไป (รอบที่ 282)
     *
     * ที่ต้องมี: migration บางไฟล์ใส่ข้อมูลตั้งต้นมาด้วย เช่นพื้นที่ทำงานหนึ่งแห่ง
     * ฐานข้อมูลที่เพิ่งลง migration เสร็จจึงไม่ว่างเปล่าจริง พอกู้ของเก่าทับ
     * แถวตั้งต้นชนกับของเก่าที่ดัชนีไม่ซ้ำตัวอื่นที่ไม่ใช่กุญแจหลัก
     * (เจอตอนซ้อมกู้คืนรอบแรก: work_areas_one_active)
     * on conflict ที่ผูกกับกุญแจหลักจึงรับไม่อยู่ ต้องล้างก่อน
     *
     * ล้างย้อนลำดับการใส่ ลูกออกก่อนแม่ และอยู่ในธุรกรรมเดียวกับการใส่
     * ล้มเมื่อไรถอยคืนทั้งหมด ฐานข้อมูลไม่เหลือสภาพกลางทาง
     */
    if (WIPE) {
      const live = order.filter((t) => shape.has(t));
      for (const t of [...live].reverse()) await tx.unsafe(`delete from public."${t}"`);
      say(`ล้างตารางปลายทางก่อนกู้ ${live.length} ตาราง (--wipe)`);
    }

    /* ทะเบียนผู้ใช้ต้องเข้าก่อนทุกตาราง เพราะ user_accounts.user_id ชี้มาที่นี่ */
    authPut = await putAuthUsers(tx);
    if (authPut.put || authPut.dup) {
      say(`ทะเบียนผู้ใช้: ใส่ได้ ${authPut.put} บัญชี · มีอยู่แล้ว ${authPut.dup} บัญชี`);
    }

    for (const t of order) {
      if (!shape.has(t)) { skipped.push(`${t} (ไม่มีตารางนี้ในปลายทาง)`); result.push({ t, skip: true }); continue; }
      const raw = file.tables[t];
      if (!raw.length) { result.push({ t, put: 0, dup: 0 }); continue; }
      /* ตารางที่อ้างถึงตัวเองต้องเรียงแถวก่อน ตารางอื่นใช้ลำดับในไฟล์ตามเดิม */
      const rows = await orderRows(tx, t, raw);

      const cols2 = Object.keys(rows[0]).filter((c) => shape.get(t).has(c));
      const names = cols2.map((c) => `"${c}"`).join(", ");
      const ph = cols2
        .map((c, i) => {
          const kind = shape.get(t).get(c);
          /* ต้องบอกว่าเป็นข้อความก่อนแล้วค่อยแปลงเป็น jsonb
             ถ้าแปะ ::jsonb ตรง ๆ ฝั่งเซิร์ฟเวอร์จะบอกไดรเวอร์ว่าช่องนี้เป็น jsonb
             ไดรเวอร์ก็จะแปลงข้อความเป็น JSON ซ้ำอีกชั้น ได้ข้อความก้อนเดียวแทนก้อน JSON */
          return kind.isJson ? `$${i + 1}::text::${kind.jsonType}` : `$${i + 1}`;
        })
        .join(", ");
      const pk = pkOf.get(t) ?? [];
      const onConflict = pk.length ? ` on conflict (${pk.map((c) => `"${c}"`).join(", ")}) do nothing` : "";
      /* เก็บเลขเดิมไว้ทุกตัว ไม่ปล่อยให้ฐานข้อมูลออกเลขใหม่ ไม่งั้นความสัมพันธ์ขาดหมด */
      const over = cols2.some((c) => shape.get(t).get(c).alwaysId) ? " overriding system value" : "";
      const stmt = `insert into public."${t}" (${names})${over} values (${ph})${onConflict}`;

      let put = 0;
      let dup = 0;
      let trouble = "";
      for (const [i, r] of rows.entries()) {
        let vals;
        try {
          vals = cols2.map((c) => valueFor(t, c, r[c]));
        } catch (e) {
          trouble = `ข้อมูลผิดรูปแบบที่ตาราง ${t} แถวที่ ${i + 1}: ${e.message}`;
          break;
        }
        try {
          const out = await tx.unsafe(stmt, vals);
          if (out.count === 0) dup += 1; else put += 1;
        } catch (e) {
          trouble = `ใส่ข้อมูลไม่ได้ที่ตาราง ${t} แถวที่ ${i + 1}: ${safe(e.message, e).slice(0, 140)}`;
          break;
        }
      }

      if (trouble) {
        /*
         * ตารางแม่พลาด = ตารางลูกจะกลายเป็นข้อมูลลอย ๆ ที่ไม่มีเจ้าของ
         * ต่อให้สั่ง --keep-going ก็ต้องหยุดทั้งงานและถอยคืน
         * (รอบ 7.1 เจอว่าของเดิมปล่อยผ่าน แล้วได้ระบบที่มีบัญชีผู้ใช้แต่ไม่มีพนักงาน)
         */
        if (isParent.has(t) || !KEEP_GOING) throw new Error(trouble);
        skipped.push(`${t} (${trouble})`);
        result.push({ t, put: 0, dup: 0, failed: trouble });
        continue;
      }
      result.push({ t, put, dup });
    }

    /* ── ตรวจผลก่อน commit ──────────────────────────────────── */
    seqFixed = await bumpSequences(tx, order);
    if (seqFixed.length) say(`ดันตัวนับของ sequence แล้ว ${seqFixed.length} ช่อง`);

    for (const r of result) {
      if (r.skip) continue;
      const [a] = await tx.unsafe(`select count(*)::int c from public."${r.t}"`);
      r.after = a.c;
      /* ตารางที่ --keep-going ปล่อยผ่านไปแล้ว รายงานเป็น PARTIAL ข้างล่าง ไม่ต้องนับซ้ำตรงนี้ */
      if (r.failed) continue;
      const want = file.tables[r.t].length;
      /* กู้ทับของเดิมได้ แถวที่มีอยู่แล้วจึงนับเป็นของที่กู้สำเร็จเหมือนกัน */
      if (r.put + r.dup !== want) countBad.push(`${r.t}: ในไฟล์ ${want} แถว เข้าจริง ${r.put} ซ้ำ ${r.dup}`);
      if (r.after < want) countBad.push(`${r.t}: หลังกู้มี ${r.after} แถว น้อยกว่าในไฟล์ ${want} แถว`);
    }

    fkBad = await checkFks(tx);

    /* คืนสภาพทริกเกอร์ก่อนตัดสินใจ commit ไม่ว่าผลตรวจจะออกมาอย่างไร */
    if (!ALLOW_REPLICA) {
      await wakeTriggers(tx, trigOff.off);
      say(`เปิดทริกเกอร์กฎธุรกิจคืนครบ ${trigOff.off.length} ตาราง · สภาพตรงกับก่อนเริ่มทุกตัว`);
    }

    if (countBad.length || fkBad.length) {
      throw new Error(
        "ตรวจหลังกู้ไม่ผ่าน จึงไม่ commit\n   " +
          [...countBad.slice(0, 8), ...fkBad.slice(0, 8)].join("\n   "),
      );
    }
    say("ตรวจหลังกู้: จำนวนแถวตรงทุกตาราง · ความสัมพันธ์ครบทุกเส้น");
  };

  /*
   * ทั้งงานอยู่ในธุรกรรมเดียว พลาดตรงไหนถอยคืนหมด ไม่ทิ้งฐานข้อมูลครึ่ง ๆ กลาง ๆ
   * โหมด --check ทำงานเหมือนกันทุกอย่าง แล้วโยนให้ถอยคืนตอนจบ
   * (จึงได้รู้จริงว่ากู้ได้หรือไม่ ไม่ใช่เดาจากจำนวนแถวในไฟล์)
   */
  const UNDO = "__ซ้อมเสร็จ_ถอยคืน__";
  try {
    await sql.begin(async (tx) => {
      await work(tx);
      if (CHECK) throw new Error(UNDO);
    });
  } catch (e) {
    if (e.message !== UNDO) throw e;
    say("ซ้อมกู้เสร็จ ถอยคืนแล้ว ฐานข้อมูลกลับเป็นเหมือนก่อนเริ่มทุกประการ");
  }

  /* ── สรุปทีละตาราง ────────────────────────────────────────── */
  say("ตาราง".padEnd(26) + "ก่อน".padStart(7) + "ใส่เพิ่ม".padStart(10) + "ซ้ำ(ข้าม)".padStart(11) + "หลัง".padStart(8));
  let totalPut = 0;
  let totalDup = 0;
  for (const r of result) {
    if (r.skip) continue;
    const after = r.after ?? before.get(r.t);
    totalPut += r.put;
    totalDup += r.dup;
    if (r.put === 0 && r.dup === 0 && !r.failed && file.tables[r.t].length === 0) continue;
    say(r.t.padEnd(26) + String(before.get(r.t)).padStart(7) + String(r.put).padStart(10) + String(r.dup).padStart(11) + String(after).padStart(8));
  }
  say("");
  say(`รวม: ใส่ได้ ${totalPut} แถว · ข้ามเพราะมีอยู่แล้ว ${totalDup} แถว`);

  if (skipped.length) {
    say("");
    say(`ตารางที่ข้ามไป ${skipped.length} ตาราง:`);
    skipped.forEach((s) => say("   " + s));
    say("");
    say(CHECK ? "ผล: ซ้อมแล้วพบตารางที่กู้ไม่ได้ — ถอยคืนแล้ว" : "ผล: กู้ไม่ครบ (PARTIAL) — ข้อมูลบางตารางไม่ได้เข้า ต้องตามเก็บก่อนใช้งานจริง");
    exitCode = 2;
  } else {
    say(CHECK ? "ผล: ซ้อมกู้ผ่านครบทุกตาราง ถอยคืนแล้ว กู้จริงได้" : "ผล: กู้คืนครบทุกตาราง");
  }
} catch (e) {
  say("");
  die(safe(e.message, e) + " — ถอยคืนทั้งหมดแล้ว ฐานข้อมูลยังเป็นเหมือนก่อนเริ่ม");
} finally {
  await sql.end();
}
process.exit(exitCode);
