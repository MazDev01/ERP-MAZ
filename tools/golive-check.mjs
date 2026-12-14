#!/usr/bin/env node
/*
 * ด่านก่อนเปิดใช้งานจริง (รอบที่ 286) — อ่านอย่างเดียว ไม่แก้ ไม่เขียน ไม่เตะใครออกจากระบบ
 *
 *   node tools/golive-check.mjs
 *
 * ทุกข้อต้องเขียวก่อนเปิดให้คนนอกทีมใช้ ข้อไหนแดงแปลว่ายังเปิดไม่ได้
 * รายการนี้เคยเป็นหัวข้อจดไว้ใน README ซึ่งไม่มีใครรู้ว่ายังจริงอยู่ไหม
 * ย้ายมาเป็นคำสั่งเดียวที่ตอบได้ว่า "ตอนนี้" ผ่านหรือยัง
 *
 * คืนรหัส 0 เมื่อเขียวครบ · 1 เมื่อมีข้อที่ยังไม่ผ่าน
 *
 * "ตรวจไม่ได้" นับเป็นแดงเสมอ (เจ้าของสั่ง 10 ธ.ค. 2569) — ด่านที่ตอบว่าไม่รู้
 * แล้วปล่อยผ่าน มีค่าเท่ากับไม่มีด่าน ข้อที่ตรวจไม่ได้ต้องแก้ให้ตรวจได้ก่อน
 * หรือยอมรับความเสี่ยงเป็นลายลักษณ์อักษร ไม่ใช่ข้ามไปเงียบ ๆ
 *
 * ไม่พิมพ์รหัสผ่าน ชื่อผู้ใช้เต็ม ชื่อคน หรือค่าลับใด ๆ ออกมา — รายงานแต่จำนวนและชื่อไฟล์
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import postgres from "postgres";

const REPO = "MazDev01/ERP-MAZ";

/* ── ที่เก็บผล ── */
const results = [];
const add = (no, name, ok, why) => results.push({ no, name, ok, why });

/* ── ตัวช่วย ── */
const gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ghSafe = (args) => { try { return { ok: true, out: gh(args) }; } catch (e) { return { ok: false, out: String(e.stderr || e.message) }; } };

const env = {};
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  /* อ่านไฟล์ตั้งค่าไม่ได้ก็ยังเดินต่อ — ข้อ 2, 4, 5, 9, 10, 11 ที่ต้องใช้ฐานข้อมูลจะกลายเป็นแดงเอง */
  console.error("อ่าน .env.local ไม่ได้ — ข้อที่ต้องต่อฐานข้อมูล (2, 4, 5, 9, 10, 11) จะเป็นแดง");
}

/* ไฟล์ที่ขึ้น git ทั้งหมด ใช้เป็นขอบเขตการค้น */
const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 })
  .split("\0").filter(Boolean);

const TEXT = /\.(mjs|js|jsx|ts|tsx|sql|md|json|html|css|yml|yaml|sh|txt)$/i;
const readOr = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };

/*
 * รายการรหัสผ่านที่เคยหลุดออกไป อ่านจาก tools/golive/leaked.local.txt (อยู่ใน gitignore)
 *
 * เดิมด่านนี้ดึงค่าที่จะเอาไปเทียบจากโค้ดเอง ซึ่งมีรูโหว่ตรงที่ลบรหัสออกจากโค้ดแล้ว
 * ข้อ 2 กับข้อ 3 จะเขียวทันที ทั้งที่บัญชีจริงยังเข้าได้ด้วยรหัสนั้นอยู่
 * รหัสที่หลุดไปแล้วไม่ได้หายไปจากมือคนที่โคลน repo ไปเพราะเราลบมันออกจาก HEAD
 *
 * ไฟล์ไม่มีหรือว่าง = ข้อ 2 และ 3 แดง ไม่ใช่เขียว
 * "ไม่มีอะไรให้ตรวจ" ไม่เท่ากับ "ตรวจแล้วปลอดภัย"
 */
const LEAK_FILE = "tools/golive/leaked.local.txt";
const leakedPw = [];
let leakFileWhy = "";
{
  const raw = readOr(join(process.cwd(), LEAK_FILE));
  if (!raw) leakFileWhy = `ไม่มีไฟล์ ${LEAK_FILE} — อ่าน tools/golive/README.md แล้วขอไฟล์จากเจ้าของระบบ`;
  else {
    for (const line of raw.split(/\r?\n/)) {
      const v = line.trim();
      if (!v || v.startsWith("#")) continue;
      leakedPw.push(v);
    }
    if (!leakedPw.length) leakFileWhy = `${LEAK_FILE} มีแต่คอมเมนต์ ไม่มีรหัสในไฟล์`;
  }
}
const noLeakList = leakedPw.length === 0;

/* ── ข้อ 1 · repo ยังเป็น public ไหม ── */
{
  const r = ghSafe(["repo", "view", REPO, "--json", "visibility", "-q", ".visibility"]);
  if (!r.ok) add(1, "repo ไม่เป็น public", false, "ตรวจไม่ได้ — ถาม GitHub ไม่ได้ ติดตั้ง gh และล็อกอินก่อน (ตรวจไม่ได้ = แดง)");
  else {
    const vis = r.out.split("\n").pop().trim();
    add(1, "repo ไม่เป็น public", vis === "PRIVATE" || vis === "INTERNAL",
      vis === "PRIVATE" || vis === "INTERNAL" ? `repo เป็น ${vis}` : `repo ยังเป็น ${vis} — ใครก็อ่านโค้ดและประวัติได้`);
  }
}

/*
 * ความเสี่ยงที่เจ้าของระบบยอมรับเป็นลายลักษณ์อักษร (tools/golive/risk-accepted.md)
 * ข้อที่ยอมรับไว้นับว่าผ่าน แต่ต้องขึ้นข้อความว่าผ่านเพราะยอมรับความเสี่ยง
 * ไม่ใช่เพราะแก้แล้ว — คนอ่านผลจะได้ไม่เข้าใจว่าปัญหาหายไปแล้ว
 */
const accepted = new Map();
{
  const raw = readOr(join(process.cwd(), "tools/golive/risk-accepted.md"));
  for (const line of String(raw || "").replace(/\r/g, "").split("\n")) {
    const m = /^ยอมรับ:\s*(\d+)\s*·\s*(.+)$/.exec(line.trim());
    if (m) accepted.set(Number(m[1]), m[2].trim());
  }
}

/* ── ข้อ 6 · main มีกฎบังคับใช้จริงไหม ── */
{
  const rules = ghSafe(["api", `repos/${REPO}/rules/branches/main`, "-q", "length"]);
  const prot = ghSafe(["api", `repos/${REPO}/branches/main/protection`, "-q", ".required_pull_request_reviews != null"]);
  if (!rules.ok && !prot.ok && !/Branch not protected/.test(rules.out + prot.out)) {
    const why = accepted.get(6);
    add(6, "main มีกฎกันเมอร์จตรง", Boolean(why),
      why
        ? `บังคับกฎไม่ได้ แต่เจ้าของยอมรับความเสี่ยงเป็นลายลักษณ์อักษรแล้ว · ${why}`
        : "ตรวจไม่ได้ — repo ส่วนตัวบนแพ็กเกจฟรีบังคับกฎ branch ไม่ได้ " +
          "ต้องอัปเกรด GitHub Pro หรือยอมรับความเสี่ยงเป็นลายลักษณ์อักษร");
  } else {
    const n = rules.ok ? Number(rules.out.split("\n").pop().trim()) : 0;
    const classic = prot.ok;
    add(6, "main มีกฎกันเมอร์จตรง", n > 0 || classic,
      n > 0 ? `มีกฎบังคับใช้ ${n} ข้อ`
      : classic ? "มี branch protection แบบเดิม"
      : "main ไม่มี ruleset และไม่มี branch protection — ใครก็ดันเข้า main ตรง ๆ ได้");
  }
}

/* ── ข้อ 8 · งานสำรองรายวันสำเร็จใน 48 ชม. ── */
{
  const r = ghSafe(["run", "list", "--repo", REPO, "--workflow", "backup.yml",
    "--limit", "20", "--json", "conclusion,createdAt",
    "-q", '[.[] | select(.conclusion=="success") | .createdAt] | .[0] // ""']);
  if (!r.ok) add(8, "งานสำรองสำเร็จใน 48 ชม.", false, "ตรวจไม่ได้ — ถาม GitHub ไม่ได้ (ตรวจไม่ได้ = แดง)");
  else {
    const at = r.out.split("\n").pop().trim();
    if (!at) add(8, "งานสำรองสำเร็จใน 48 ชม.", false, "ไม่เคยมีรอบที่สำเร็จเลย");
    else {
      const hrs = (Date.now() - Date.parse(at)) / 3600000;
      add(8, "งานสำรองสำเร็จใน 48 ชม.", hrs <= 48,
        `รอบที่สำเร็จล่าสุด ${hrs.toFixed(1)} ชม.ที่แล้ว` + (hrs > 48 ? " — เกิน 48 ชม. ไฟล์สำรองอาจเก่ากว่าที่คิด" : ""));
    }
  }
}

/* ── ข้อ 3 · รหัสเขียนตรง ๆ ใน src/ หรือใน bundle ── */
{
  const bad = new Set();
  for (const f of tracked) {
    if (!f.startsWith("src/") || !TEXT.test(f)) continue;
    const txt = readOr(f);
    if (!txt) continue;
    for (const v of leakedPw) if (txt.includes(v)) { bad.add(f); break; }
  }
  /* ไฟล์ที่ build แล้ว — ถ้ารหัสหลุดไปถึง bundle คนนอกเปิดดูได้จากเบราว์เซอร์ */
  const bundle = [];
  const walk = (dir) => {
    let items = [];
    try { items = readdirSync(dir); } catch { return; }
    for (const it of items) {
      const p = join(dir, it);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (/\.(js|css|json)$/.test(it) && st.size < 8 << 20) bundle.push(p);
    }
  };
  const staticDir = join(process.cwd(), ".next", "static");
  if (existsSync(staticDir)) walk(staticDir);
  const inBundle = new Set();
  for (const p of bundle) {
    const txt = readOr(p);
    for (const v of leakedPw) if (txt.includes(v)) { inBundle.add(relative(process.cwd(), p)); break; }
  }
  const hit = [...bad, ...inBundle];
  if (noLeakList) {
    add(3, "ไม่มีรหัสเขียนตรง ๆ ใน src/ และ bundle", false, "ไม่มีรายการรหัสที่หลุดให้ตรวจ · " + leakFileWhy);
  } else {
    add(3, "ไม่มีรหัสเขียนตรง ๆ ใน src/ และ bundle", hit.length === 0,
      hit.length === 0
        ? (bundle.length ? `ค้นรหัสที่หลุด ${leakedPw.length} ค่า ใน src/ และไฟล์ที่ build แล้ว ${bundle.length} ไฟล์ ไม่พบ` : `ค้นรหัสที่หลุด ${leakedPw.length} ค่า ใน src/ ไม่พบ (ยังไม่ได้ build จึงไม่ได้ค้น bundle)`)
        : `พบใน ${hit.length} ไฟล์ · ${hit.slice(0, 6).join(", ")}${hit.length > 6 ? " …" : ""}`);
  }
}

/* ── ต่อฐานข้อมูลสำหรับข้อ 2, 4, 5, 9, 10, 11 ── */
if (!env.DATABASE_URL) {
  console.error("ไม่เจอ DATABASE_URL ใน .env.local — ข้อที่ต้องใช้ฐานข้อมูล (2, 4, 5, 9, 10, 11) จะเป็นแดง");
}
const sql = postgres(env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

try {
  /*
   * ข้อ 2 · มีบัญชีที่เข้าได้ด้วยรหัสที่หลุดไหม
   *
   * เทียบ hash ในฐานข้อมูลตรง ๆ ด้วย crypt() ของ pgcrypto — ไม่ยิง /api/login
   * จึงไม่ขยับตัวนับรหัสผิด ไม่ล็อกบัญชีใคร และไม่สร้าง session
   * ถ้าโปรเจคไหนไม่มี pgcrypto ให้ดึง encrypted_password มาเทียบด้วย bcrypt ฝั่ง node
   * (อ่านอย่างเดียวเหมือนกัน) — ห้ามใช้วิธีลองล็อกอินจริงเพราะเขียน counter
   */
  let pgcrypto = false;
  try {
    const [e] = await sql`select 1 ok from pg_extension where extname = 'pgcrypto'`;
    pgcrypto = !!e;
  } catch { pgcrypto = false; }

  let leaked = [];
  if (noLeakList) {
    add(2, "ไม่มีบัญชีที่เข้าได้ด้วยรหัสที่หลุด", false, "ไม่มีรายการรหัสที่หลุดให้ตรวจ · " + leakFileWhy);
  } else if (!pgcrypto) {
    add(2, "ไม่มีบัญชีที่เข้าได้ด้วยรหัสที่หลุด", false,
      "ตรวจไม่ได้ — ไม่มี pgcrypto ให้ดึง encrypted_password มาเทียบด้วย bcrypt ฝั่ง node " +
      "(อ่านอย่างเดียว) ห้ามลองล็อกอินจริง (ตรวจไม่ได้ = แดง)");
  } else {
    for (const v of leakedPw) {
      const rows = await sql`
        select a.username
          from auth.users u
          join public.user_accounts a on a.user_id = u.id
         where u.encrypted_password is not null
           and u.encrypted_password = extensions.crypt(${v}, u.encrypted_password)`;
      for (const r of rows) leaked.push(String(r.username));
    }
    leaked = [...new Set(leaked)];
    add(2, "ไม่มีบัญชีที่เข้าได้ด้วยรหัสที่หลุด", leaked.length === 0,
      leaked.length === 0
        ? `เทียบรหัสที่หลุด ${leakedPw.length} ค่า กับทุกบัญชี ไม่มีใบไหนตรง`
        : `${leaked.length} บัญชีเข้าได้ด้วยรหัสที่หลุดไปแล้ว (${leaked.map((u) => u.slice(0, 2) + "***").join(", ")})`);
  }

  /*
   * ข้อ 4 · must_change_password = false แต่ยังไม่เคยเปลี่ยนรหัส
   * "ยังไม่เคยเปลี่ยน" ดูจาก hash ที่เก็บอยู่ยังตรงกับรหัสที่หลุด
   * ถ้าเทียบไม่ได้ ใช้สัญญาณรอง: auth.users.updated_at ยังไม่ขยับจาก created_at
   */
  {
    const rows = await sql`
      select a.username, a.must_change_password,
             (u.updated_at is null or u.updated_at <= u.created_at + interval '1 minute') as never_touched
        from public.user_accounts a
        join auth.users u on u.id = a.user_id`;
    const free = rows.filter((r) => !r.must_change_password);
    const stuck = free.filter((r) => leaked.includes(String(r.username)) || r.never_touched);
    add(4, "ไม่มีบัญชีที่ไม่เคยเปลี่ยนรหัสและไม่ถูกบังคับให้เปลี่ยน", stuck.length === 0,
      stuck.length === 0
        ? `บัญชีทั้งหมด ${rows.length} ใบ ผ่าน`
        : `${stuck.length} จาก ${rows.length} ใบ ยังใช้รหัสที่ตั้งมาให้ และไม่ถูกบังคับเปลี่ยนตอนเข้า`);
  }

  /*
   * ข้อ 5 · คนในฐานจริงยังเป็นคนชุดเดียวกับไฟล์ข้อมูลตัวอย่างไหม
   * เทียบชื่อ-สกุล-ชื่อเล่น ของพนักงาน และชื่อผู้ใช้ของบัญชี กับสามไฟล์ตัวอย่าง
   *
   * 14 ธ.ค. 2569 — ไล่แล้วพบว่าข้อนี้ไม่ได้แปลว่าชื่อพนักงานจริงหลุดลงโค้ด
   * แต่แปลว่าคนในฐานจริงยังเป็นคนสมมติที่ลอกมาจาก seed.sql (E05–E22)
   * แก้ด้วยการเปลี่ยนชื่อในไฟล์ไม่ได้ผล ต้องล้างคนสมมติแล้วใส่พนักงานจริงแทน
   * ล้างด้วย tools/golive-clear-demo.mjs --ลบจริง (ซ้อมได้ด้วย --ซ้อม)
   */
  {
    const FILES = ["supabase/seed.sql", "src/lib/hr-data.ts", "src/lib/mock-data.ts"];
    const people = await sql`select first_name, last_name, nick from public.employees`;
    const accounts = await sql`select username from public.user_accounts`;
    const needles = new Set();
    for (const p of people) for (const v of [p.first_name, p.last_name, p.nick]) {
      if (v && String(v).trim().length >= 3) needles.add(String(v).trim());
    }
    for (const a of accounts) if (String(a.username).length >= 4) needles.add(String(a.username));

    const hit = [];
    for (const f of FILES) {
      if (!tracked.includes(f)) continue;
      const txt = readOr(f);
      if (!txt) continue;
      let n = 0;
      for (const v of needles) if (txt.includes(v)) n += 1;
      if (n) hit.push(`${f} (${n} ชื่อ)`);
    }
    const [demo] = await sql`select count(*)::int n from public.employees where is_demo`;
    add(5, "คนในฐานจริงไม่ใช่คนชุดเดียวกับไฟล์ตัวอย่าง", hit.length === 0,
      hit.length === 0
        ? `ค้น ${FILES.length} ไฟล์ด้วย ${needles.size} ชื่อจากฐานข้อมูล ไม่พบ`
        : `คนในฐานจริงยังเป็นคนสมมติชุดเดียวกับ ${hit.join(", ")} · ` +
          (demo.n > 0
            ? `ติดธงข้อมูลสาธิตไว้แล้ว ${demo.n} คน ล้างด้วย tools/golive-clear-demo.mjs --ลบจริง`
            : "ยังไม่มีใครติดธงข้อมูลสาธิต การล้างอัตโนมัติจะไม่โดนใครเลย"));
  }

  /*
   * ข้อ 9 · วันหยุดของปีหน้าลงไว้แล้วหรือยัง (รอบที่ 300)
   *
   * สูตรเงินเดือนนับวันทำงานจากตาราง holidays ปีหน้าว่าง = 1 ม.ค. เป็นวันทำการ
   * ค่าล่วงเวลาวันนั้นคิด ×1.5 แทน ×3 และใบลาคร่อมปีกินสิทธิ์เกินจริง
   * ดังขึ้นตั้งแต่ 1 ธ.ค. ของทุกปี เส้นตายคือ 31 ธ.ค.
   */
  {
    const [h] = await sql`
      select (extract(year from (now() at time zone 'Asia/Bangkok'))::int + 1) as next_ce,
             to_char((now() at time zone 'Asia/Bangkok')::date, 'MM-DD') as md,
             (select count(*)::int from public.holidays
               where extract(year from on_date)::int
                     = extract(year from (now() at time zone 'Asia/Bangkok'))::int + 1) as n,
             ((make_date((extract(year from (now() at time zone 'Asia/Bangkok'))::int + 1), 1, 1)
               - (now() at time zone 'Asia/Bangkok')::date))::int as days_left`;
    const due = String(h.md) >= "12-01";
    const be = Number(h.next_ce) + 543;
    add(9, "วันหยุดของปีหน้าลงไว้แล้ว", !due || Number(h.n) > 0,
      Number(h.n) > 0
        ? `ปี ${be} ลงไว้ ${h.n} วัน`
        : due
          ? `ปี ${be} ยังไม่มีวันหยุดในระบบ เหลือ ${h.days_left} วันก่อนขึ้นปีใหม่ — ลงที่ /admin/settings?s=holidays`
          : `ปี ${be} ยังว่าง แต่ยังไม่ถึง 1 ธ.ค. จึงยังไม่นับเป็นแดง (เหลือ ${h.days_left} วันก่อนขึ้นปีใหม่)`);
  }
  /*
   * ข้อ 10 · บัญชีทดสอบค้างอยู่ในระบบจริงไหม (รอบที่ 301)
   *
   * 10 ธ.ค. 2569 พบบัญชี audit-* 11 ใบบนระบบจริง ครบทุกบทบาทรวม ceo/gm/hr
   * ใส่ตรงเข้า auth.users + user_accounts ด้วยกุญแจของระบบ จึงไม่มีร่องรอยใน audit_log
   * และ must_change_password เป็น false ต่างจากบัญชีที่ฝ่ายบุคคลสร้างผ่านหน้าเว็บ
   *
   * บัญชีทดสอบที่ยังเข้าได้คือทางเข้าที่ไม่มีใครดูแล — ปิดหรือลบก่อนเปิดใช้งานจริง
   * เทียบทั้งชื่อผู้ใช้ อีเมล ชื่อที่แสดง และทะเบียนพนักงาน เพราะชุดทดสอบทิ้งไว้ได้ทุกชั้น
   */
  {
    const accs = await sql`
      select a.username, a.status, coalesce(u.email, '') email, coalesce(a.display_name, '') display_name
        from public.user_accounts a left join auth.users u on u.id = a.user_id`;
    const emps = await sql`
      select emp_no, trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')) name, status
        from public.employees`;
    /* ร่องรอยที่ชุดทดสอบทิ้งไว้ — โดเมนสงวนตาม RFC 2606 และคำนำหน้าที่สคริปต์ของเราใช้ */
    const BAD_MAIL = /@(?:[\w.-]*\.)?(?:test|invalid|example|localhost)$|@example\.(?:com|net|org)$/i;
    const BAD_NAME = /^(?:audit|qa|test|tmp|demo|dummy|sample)[-_]|(?:^|[-_])(?:test|ทดสอบ)(?:$|[-_])/i;
    const BAD_SHOW = /(?:^|[^ก-๙\w])(?:AUDIT|TEST|QA|ทดสอบ)(?:$|[^ก-๙\w])/i;
    const hit = [];
    for (const a of accs) {
      const why = BAD_NAME.test(a.username) ? "ชื่อผู้ใช้"
        : BAD_MAIL.test(a.email) ? "อีเมล"
          : BAD_SHOW.test(a.display_name) ? "ชื่อที่แสดง" : "";
      if (why) hit.push(`${a.username} (${why}${a.status === "active" ? " · ยังเข้าได้" : ` · ${a.status}`})`);
    }
    const empHit = emps.filter((e) => BAD_NAME.test(e.emp_no) || BAD_SHOW.test(e.name) || /ทดสอบ/.test(e.name));
    const live = hit.filter((h) => h.includes("ยังเข้าได้")).length;
    add(10, "ไม่มีบัญชีทดสอบค้างในระบบจริง", hit.length === 0 && empHit.length === 0,
      hit.length === 0 && empHit.length === 0
        ? `ตรวจบัญชี ${accs.length} ใบ และทะเบียนพนักงาน ${emps.length} ใบ ไม่พบร่องรอยของชุดทดสอบ`
        : `พบบัญชีทดสอบ ${hit.length} ใบ (เข้าได้อยู่ ${live} ใบ) และทะเบียนพนักงาน ${empHit.length} ใบ · ` +
          `${hit.slice(0, 4).join(", ")}${hit.length > 4 ? " …" : ""}` +
          `${empHit.length ? ` · พนักงาน ${empHit.slice(0, 4).map((e) => e.emp_no).join(", ")}` : ""}`);
  }


  /*
   * ข้อ 11 · งานตั้งเวลาครบตามที่ migration ประกาศไว้ (รอบที่ 305)
   *
   * ฐานที่กู้จากไฟล์สำรองหรือสร้างใหม่ไม่ครบขั้น งานจะหายเงียบ ๆ — ไม่มีการเตือนตอกบัตร
   * ไม่ล้าง punch_sent · งานที่สร้างด้วยมือก็แดง เพราะสร้างระบบใหม่จาก repository แล้วจะหายไป
   * รายการที่ต้องมีอยู่ที่เดียวกับชุดตรวจ: tools/ci/cron-jobs.json
   */
  {
    const want = JSON.parse(readFileSync(new URL("./ci/cron-jobs.json", import.meta.url), "utf8")).jobs;
    const jobs = await sql`select jobname, schedule, command, active from cron.job`;
    const flat = (v) => String(v).replace(/\s+/g, " ").trim();
    const bad = [];
    for (const w of want) {
      const got = jobs.find((j) => j.jobname === w.jobname);
      if (!got) bad.push(`ไม่มี ${w.jobname}`);
      else if (!got.active) bad.push(`${w.jobname} ถูกปิดอยู่`);
      else if (got.schedule !== w.schedule || flat(got.command) !== w.command) {
        bad.push(`${w.jobname} เวลาหรือคำสั่งไม่ตรง`);
      }
    }
    for (const j of jobs) {
      if (!want.some((w) => w.jobname === j.jobname)) bad.push(`${j.jobname ?? "(ไม่มีชื่อ)"} ไม่อยู่ในรายการ`);
    }
    add(11, "งานตั้งเวลาครบตามที่ประกาศไว้", bad.length === 0,
      bad.length === 0 ? `ครบ ${want.length} งาน` : bad.join(" · "));
  }
} catch (e) {
  /* ต่อฐานข้อมูลไม่ได้ = ตรวจข้อที่ต้องใช้ฐานข้อมูลไม่ได้ = แดงทุกข้อ ไม่ใช่ออกจากโปรแกรมเงียบ ๆ */
  const why = "ตรวจไม่ได้ — ต่อฐานข้อมูลไม่สำเร็จ · " + String(e.message).slice(0, 110);
  for (const [no, name] of [
    [2, "ไม่มีบัญชีที่เข้าได้ด้วยรหัสที่หลุด"],
    [3, "ไม่มีรหัสเขียนตรง ๆ ใน src/ และ bundle"],
    [4, "ไม่มีบัญชีที่ไม่เคยเปลี่ยนรหัสและไม่ถูกบังคับให้เปลี่ยน"],
    [5, "ไม่มีชื่อคนจริงในไฟล์ข้อมูลตัวอย่าง"],
    [9, "วันหยุดของปีหน้าลงไว้แล้ว"],
    [10, "ไม่มีบัญชีทดสอบค้างในระบบจริง"],
    [11, "งานตั้งเวลาครบตามที่ประกาศไว้"],
  ]) {
    if (!results.some((r) => r.no === no)) add(no, name, false, why);
  }
} finally {
  await sql.end();
}

/*
 * ข้อ 7 · มี session timeout จริงไหม
 * ต้องเป็นโค้ดที่ทำงาน ไม่ใช่คอมเมนต์ที่เขียนไว้ว่าอยากทำ
 */
{
  const MARK = /(SESSION_(?:TIMEOUT|IDLE|MAX_AGE)|sessionTimeout|idleTimeout|IDLE_LIMIT_MS|lastSeenAt)/;
  const found = [];
  for (const f of tracked) {
    if (!/^src\/.*\.(ts|tsx|js|jsx)$/.test(f) && f !== "proxy.ts") continue;
    const txt = readOr(f);
    if (!txt) continue;
    const live = txt.split(/\r?\n/).filter((l) => {
      const t = l.trim();
      return t && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    }).join("\n");
    if (MARK.test(live)) found.push(f);
  }
  add(7, "มี session timeout ในโค้ด", found.length > 0,
    found.length ? `พบใน ${found.slice(0, 4).join(", ")}` : "ไม่เจอโค้ดที่ตัดเซสชันเมื่อไม่ใช้งาน (คอมเมนต์ไม่นับ)");
}

/* ── รายงาน ── */
results.sort((a, b) => a.no - b.no);
/* ไม่มีสถานะ "ตรวจไม่ได้" อีกแล้ว — ตรวจไม่ได้ถือเป็นแดง เหตุผลอยู่ในข้อความของข้อนั้น */
const mark = (ok) => (ok === true ? "เขียว" : "แดง ");
console.log("\nด่านก่อนเปิดใช้งานจริง\n");
for (const r of results) console.log(`  ${mark(r.ok)}  ${r.no}. ${r.name}\n          ${r.why}`);

/* ไม่ใช่เขียว = แดง · ข้อที่ตรวจไม่ได้จึงนับรวมอยู่ในนี้ด้วย */
const red = results.filter((r) => r.ok !== true).length;
console.log(`\nเขียว ${results.length - red} · แดง ${red} (จาก ${results.length} ข้อ)`);
if (red) {
  console.log("ยังเปิดใช้งานจริงไม่ได้ — ข้อที่แดงต้องจัดการก่อน (ตรวจไม่ได้ก็นับเป็นแดง)");
  process.exit(1);
}
console.log("ผ่านครบทุกข้อ");
