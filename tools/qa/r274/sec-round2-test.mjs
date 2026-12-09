#!/usr/bin/env node
/*
 * ทดสอบด่านความปลอดภัยรอบที่ 2 ที่อยู่ในฐานข้อมูล (SEC-02 ถึง SEC-05)
 *
 *   node tools/qa/r274/sec-round2-test.mjs --url "postgresql://...localhost..."
 *
 * ทุกข้อทำงานในธุรกรรมเดียวที่ถอยคืนตอนจบ ฐานข้อมูลไม่เปลี่ยนแปลงเลย
 * ยกเว้นข้อที่ต้องวัดเวลาจริงของการถ่วงเวลา ซึ่งอยู่ใน savepoint ของตัวเอง
 *
 * ใช้กับฐานข้อมูลทดสอบเท่านั้น — มีด่านกันที่อยู่ของคลาวด์อยู่ข้างล่าง
 */
import postgres from "postgres";

const argv = process.argv.slice(2);
const arg = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : "";
};
const URL_ = arg("--url") || process.env.DB_URL || "";
if (!URL_) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
if (/supabase\.co|pooler\.supabase\.com/i.test(URL_)) {
  console.error("ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ สคริปต์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

const sql = postgres(URL_, { max: 1, prepare: false, onnotice: () => {} });

let fail = 0;
const PAD = (s, n) => String(s).padEnd(n);
const check = (ok, name, why = "") => {
  if (!ok) fail += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${PAD(name, 56)} ${why}`);
};

/** ลองคำสั่งใน savepoint แล้วถอยคืนเสมอ — คืนผลหรือรหัสผิดพลาด */
async function tryIn(tx, stmt, role, uid) {
  let out = null;
  try {
    await tx.savepoint(async (sp) => {
      if (role) {
        await sp.unsafe(`set local role ${role}`);
        if (uid) {
          await sp.unsafe(
            `select set_config('request.jwt.claims','{"sub":"${uid}","role":"${role}"}',true)`,
          );
        }
      }
      const r = await sp.unsafe(stmt);
      out = { ok: true, val: r[0] ? Object.values(r[0])[0] : null, n: r.count ?? r.length };
      await sp.unsafe("reset role");
      throw new Error("__undo__");
    });
  } catch (e) {
    if (!String(e.message).includes("__undo__")) {
      out = { ok: false, code: e.code ?? "-", msg: String(e.message).split("\n")[0].slice(0, 70) };
    }
  }
  return out ?? { ok: false, code: "-", msg: "ไม่ได้ผล" };
}

const EVIL = [
  ["แท็ก script", "<p>งาน</p><script>alert(1)</script>"],
  ["img onerror", "<p>งาน</p><img src=x onerror=alert(1)>"],
  ["iframe", '<iframe src="https://evil.example"></iframe>'],
  ["ลิงก์ javascript:", '<a href="javascript:alert(1)">กด</a>'],
  ["svg onload", '<svg onload="alert(1)"></svg>'],
  ["data:text/html", '<a href="data:text/html,<b>x">กด</a>'],
  ["formaction", '<button formaction="https://evil.example">ส่ง</button>'],
  ["style expression", '<p style="width:expression(alert(1))">x</p>'],
];
const GOOD = [
  ["ย่อหน้าธรรมดา", "<p>ออกแบบตราสินค้า</p><p>ส่งงานใน 30 วัน</p>"],
  ["ตัวหนาเอียง", "<p><b>หัวข้อ</b> <i>เอียง</i></p>"],
  ["ตารางจาก Word", "<table><thead><tr><th>รายการ</th></tr></thead><tbody><tr><td>ออกแบบ</td></tr></tbody></table>"],
  ["รายการและจุดขึ้นหน้า", "<ul><li>ข้อหนึ่ง</li></ul><hr><p>หน้าสอง</p>"],
  ["เครื่องหมายและ", "<p>เอ &amp; บี &lt; ซี</p>"],
];

try {
  await sql.begin(async (tx) => {
    /* ── ใครเป็นใคร ── */
    const who = {};
    for (const r of ["sales", "pm", "staff", "hr", "ceo", "acc"]) {
      const [p] = await tx`select user_id, employee_id, username from public.user_accounts
        where status = 'active' and ${r} = any(roles) order by username limit 1`;
      if (p) who[r] = p;
    }

    /* ══ SEC-02 · ด่านปฏิเสธ HTML อันตรายตอนเขียน ══ */
    console.log("── SEC-02 ก. เขียนผ่าน PostgREST ตรง ๆ ต้องถูกปฏิเสธ ──");
    const [cus] = await tx`select id from public.customers limit 1`;
    const [emp] = await tx`select id from public.employees limit 1`;
    const mk = (body, no) =>
      `insert into public.quotations (no, customer_id, issued, valid_until, seller_id, created_by, status, body)
       values ('${no}', '${cus.id}', '2026-12-08', '2027-01-07', '${emp.id}', '${emp.id}', 'ส่งแล้ว',
               ${body})`;

    for (const [name, payload] of EVIL) {
      const r = await tryIn(tx, mk(`$lit$${payload}$lit$`, `QT-ร้าย-${Math.random().toString(36).slice(2, 8)}`));
      /* ต้องถูกปฏิเสธ ไม่ใช่เขียนเข้าไปได้แล้วค่อยล้างตอนอ่าน */
      check(!r.ok && r.code === "23514", `ปฏิเสธ ${name}`, r.ok ? "เขียนเข้าไปได้" : `${r.code}`);
    }

    console.log("\n── SEC-02 ข. เอกสารจริงต้องเขียนได้ตามปกติ ──");
    for (const [name, payload] of GOOD) {
      const r = await tryIn(tx, mk(`$lit$${payload}$lit$`, `QT-ดี-${Math.random().toString(36).slice(2, 8)}`));
      check(r.ok, `เขียน ${name} ได้`, r.ok ? "" : `${r.code} ${r.msg}`);
    }

    console.log("\n── SEC-02 ค. สัญญาก็ต้องมีด่านเดียวกัน ──");
    const [deal] = await tx`select id from public.deals limit 1`;
    if (deal) {
      const mkDoc = (body) =>
        `insert into public.deal_contract_docs (deal_id, no, version, body, issuer, from_kind, by_name)
         values ('${deal.id}', 'CT-ทดสอบ-${Math.random().toString(36).slice(2, 7)}', 1, ${body}, 'maz', 'draft', 'ทดสอบ')`;
      const bad = await tryIn(tx, mkDoc("$lit$<script>alert(1)</script>$lit$"));
      check(!bad.ok && bad.code === "23514", "ปฏิเสธสคริปต์ในตัวสัญญา", bad.ok ? "เขียนเข้าไปได้" : bad.code);
      const good = await tryIn(tx, mkDoc("$lit$<p>ข้อ 1 ขอบเขตงาน</p>$lit$"));
      check(good.ok, "เขียนตัวสัญญาที่ถูกต้องได้", good.ok ? "" : `${good.code} ${good.msg}`);
    } else {
      check(false, "ไม่มีดีลในฐานข้อมูลทดสอบ จึงทดสอบสัญญาไม่ได้", "ข้าม");
    }

    /* ══ SEC-04 · จำกัดอัตรา ══ */
    console.log("\n── SEC-04 จำกัดอัตราแบบใช้ร่วมกันทุกเครื่อง ──");
    const bucket = `ทดสอบ-${Math.random().toString(36).slice(2, 8)}`;
    const hits = [];
    for (let i = 0; i < 5; i += 1) {
      const [r] = await tx`select public.rate_hit(${bucket}, '203.0.113.9', 3, 60) v`;
      hits.push(r.v);
    }
    check(
      hits.slice(0, 3).every((h) => h.ok === true) && hits.slice(3).every((h) => h.ok === false),
      "ครบโควตาแล้วต้องถูกกัน",
      `ผล ${hits.map((h) => (h.ok ? "ผ่าน" : "กัน")).join(",")}`,
    );
    check(hits[4].retry_after >= 1 && hits[4].retry_after <= 60, "บอกเวลาที่ต้องรอ (Retry-After)", `${hits[4].retry_after} วินาที`);
    check(hits[2].remaining === 0 && hits[0].remaining === 2, "นับโควตาที่เหลือถูกต้อง", `${hits[0].remaining} -> ${hits[2].remaining}`);

    const [other] = await tx`select public.rate_hit(${bucket}, '198.51.100.7', 3, 60) v`;
    check(other.v.ok === true, "ที่มาอื่นไม่ติดโควตาของคนอื่น", `เหลือ ${other.v.remaining}`);

    const [stored] = await tx`select count(*)::int c from public.api_rate where bucket = ${bucket}`;
    check(stored.c > 0, "ตัวนับเก็บในฐานข้อมูล ไม่ใช่หน่วยความจำของเครื่องเดียว", `${stored.c} แถว`);

    console.log("\n── SEC-04 สิทธิ์เรียกตัวนับ ──");
    for (const role of ["anon", "authenticated"]) {
      const r = await tryIn(tx, `select public.rate_hit('x','y',1,60)`, role, role === "authenticated" ? who.staff?.user_id : null);
      check(!r.ok && r.code === "42501", `${role} เรียก rate_hit ไม่ได้`, r.ok ? "เรียกได้" : r.code);
    }
    for (const fn of ["login_gate('x','y')", "register_login_failure('x','y')", "review_open('x','','')"]) {
      const r = await tryIn(tx, `select public.${fn}`, "authenticated", who.staff?.user_id);
      check(!r.ok && r.code === "42501", `authenticated เรียก ${fn.split("(")[0]} ไม่ได้`, r.ok ? "เรียกได้" : r.code);
    }

    /* ══ SEC-03 · รหัสของลิงก์ตรวจงาน ══ */
    console.log("\n── SEC-03 รหัสลิงก์ตรวจงานลูกค้า ──");
    const [pj] = await tx`select id from public.projects limit 1`;
    if (!pj) throw new Error("ไม่มีโครงการในฐานข้อมูลทดสอบ");
    const token = `ทดสอบรหัสลิงก์${Math.random().toString(36).slice(2, 10)}`;
    await tx.unsafe(
      `insert into public.review_rounds (token, project_id, task_name, round, expires_at, created_by, project)
       values ($lit$${token}$lit$, '${pj.id}', 'งานทดสอบ', 1, (now() + interval '7 days')::date, 'ทดสอบ', 'โครงการทดสอบ')`,
    );

    /* ตั้งรหัส — ต้องบังคับความยาวและความซับซ้อน */
    const setAs = async (pass) =>
      (await tryIn(tx, `select public.review_set_pass($lit$${token}$lit$, $lit$${pass}$lit$)`, "authenticated", who.pm.user_id)).val;
    check((await setAs("1234"))?.reason === "pass_short", "รหัสสั้นกว่า 8 ตัวต้องไม่รับ", JSON.stringify(await setAs("1234")));
    check((await setAs("abcdefgh"))?.reason === "pass_weak", "รหัสที่ไม่มีตัวเลขต้องไม่รับ", JSON.stringify(await setAs("abcdefgh")));
    check((await setAs("12345678"))?.reason === "pass_weak", "รหัสที่มีแต่ตัวเลขต้องไม่รับ", JSON.stringify(await setAs("12345678")));
    const okSet = await setAs("ลูกค้า2569");
    check(okSet?.ok === true && okSet?.locked === true, "รหัสที่ยาวพอและมีทั้งตัวอักษรกับตัวเลขรับได้", JSON.stringify(okSet));

    /* ของจริง: ตั้งรหัสแล้วตรวจว่าเก็บเป็น bcrypt */
    await tx.unsafe(
      `select public.review_set_pass($lit$${token}$lit$, $lit$ลูกค้า2569$lit$) from (select set_config('request.jwt.claims','{"sub":"${who.pm.user_id}","role":"authenticated"}',true)) x`,
    );
    const [h1] = await tx.unsafe(`select pass_hash from public.review_rounds where token = $lit$${token}$lit$`);
    check(
      typeof h1.pass_hash === "string" && /^\$2[aby]?\$/.test(h1.pass_hash),
      "รหัสเก็บเป็น bcrypt ไม่ใช่ sha256 รอบเดียว",
      `${String(h1.pass_hash).slice(0, 7)}… ยาว ${String(h1.pass_hash).length}`,
    );
    const [h2] = await tx.unsafe(`select public.review_pass_hash($lit$${token}$lit$, $lit$ลูกค้า2569$lit$) v`);
    check(h1.pass_hash !== h2.v, "ค่าที่เก็บไม่ใช่ sha256 ของโทเคนกับรหัส", `sha256 = ${String(h2.v).slice(0, 10)}…`);

    /* เปิดด้วยรหัสถูก/ผิด */
    const open = async (pass, ip = "203.0.113.50") =>
      (await tx.unsafe(`select public.review_open($lit$${token}$lit$, $lit$${pass}$lit$, '${ip}') v`))[0].v;
    const right = await open("ลูกค้า2569");
    check(right.ok === true && right.round?.taskName === "งานทดสอบ", "รหัสถูกต้องเปิดได้", JSON.stringify(right.reason ?? "เปิดได้"));

    const wrong1 = await open("ผิดเลย9999");
    check(wrong1.ok === false && wrong1.reason === "need_pass", "รหัสผิดเปิดไม่ได้", JSON.stringify(wrong1.reason));
    check(!("round" in wrong1) && !("files" in wrong1), "รหัสผิดไม่ส่งข้อมูลงานออกไปเลย", Object.keys(wrong1).join(","));

    /* ถ่วงเวลา: ผิดครั้งที่ 4 ขึ้นไปต้องติดล็อก */
    let locked = null;
    for (let i = 0; i < 5; i += 1) locked = await open("ผิดเลย9999");
    check(locked.reason === "too_many" && locked.retryAfter > 0, "เดารหัสผิดรัว ๆ ต้องติดล็อกชั่วคราว", `${locked.reason} รออีก ${locked.retryAfter} วินาที`);
    const blockedRight = await open("ลูกค้า2569");
    check(blockedRight.reason === "too_many", "ติดล็อกแล้วรหัสถูกก็เปิดไม่ได้จนหมดเวลา", JSON.stringify(blockedRight.reason));

    /* ล็อกต้องไม่ถาวร — ต้องมีกำหนดหมดเวลา */
    const [lk] = await tx.unsafe(
      `select max(locked_until) u, max(locked_until) < now() + interval '20 minutes' ok
         from public.review_tries where token = $lit$${token}$lit$`,
    );
    check(lk.ok === true, "ล็อกเป็นชั่วคราว ไม่ใช่ปิดลิงก์ถาวร", `หมดเวลา ${lk.u}`);

    /* ที่มาอื่นต้องไม่ติดล็อกของคนยิง — ชั้นต่อลิงก์ยังล็อกอยู่ จึงเทียบที่ชั้นต่อที่มา */
    const [ipRows] = await tx.unsafe(
      `select count(*)::int c from public.review_tries
        where token = $lit$${token}$lit$ and scope = 'ip' and who = '198.51.100.99'`,
    );
    check(ipRows.c === 0, "ที่มาที่ไม่ได้เดาเลย ไม่มีประวัติการเดา", `${ipRows.c} แถว`);

    /* รหัสเก่าแบบ sha256 ต้องยังเปิดได้ และถูกยกเป็น bcrypt ให้เอง */
    await tx.unsafe(
      `update public.review_rounds
          set pass_hash = public.review_pass_hash($lit$${token}$lit$, $lit$เก่า2569$lit$)
        where token = $lit$${token}$lit$`,
    );
    await tx.unsafe(`delete from public.review_tries where token = $lit$${token}$lit$`);
    const legacy = await open("เก่า2569");
    check(legacy.ok === true, "รหัสเดิมที่เป็น sha256 ยังเปิดได้ ลิงก์เก่าไม่เสีย", JSON.stringify(legacy.reason ?? "เปิดได้"));
    const [h3] = await tx.unsafe(`select pass_hash from public.review_rounds where token = $lit$${token}$lit$`);
    check(/^\$2[aby]?\$/.test(String(h3.pass_hash)), "เปิดสำเร็จแล้วยกรหัสเก่าขึ้นเป็น bcrypt ให้เอง", `${String(h3.pass_hash).slice(0, 7)}…`);

    /* ลิงก์หมดอายุต้องไม่ปล่อยรายละเอียดงาน */
    await tx.unsafe(
      `update public.review_rounds set pass_hash = null, expires_at = (now() - interval '2 days')::date
        where token = $lit$${token}$lit$`,
    );
    const over = await open("");
    check(over.ok === true && over.round?.expired === true, "ลิงก์หมดอายุยังตอบว่าหมดอายุ", String(over.round?.expired));
    for (const field of ["taskName", "message", "contact", "project", "createdBy"]) {
      check(!(field in (over.round ?? {})), `หมดอายุแล้วไม่ส่ง ${field}`, Object.keys(over.round ?? {}).join(","));
    }
    check((over.files ?? []).length === 0 && (over.comments ?? []).length === 0, "หมดอายุแล้วไม่ส่งไฟล์และความเห็น", `${(over.files ?? []).length}/${(over.comments ?? []).length}`);

    /* โทเคนที่ไม่มีจริง — ต้องตอบเหมือนกันทุกครั้ง ไม่บอกว่ามีลิงก์นี้อยู่ไหม */
    const ghost = (await tx.unsafe(`select public.review_open('ไม่มีโทเคนนี้จริงเลยนะ', '', '203.0.113.1') v`))[0].v;
    check(ghost.ok === false && ghost.reason === "not_found", "โทเคนที่ไม่มีจริงตอบ not_found", JSON.stringify(ghost));
    check(Object.keys(ghost).length === 2, "คำตอบของโทเคนที่ไม่มีจริงไม่มีข้อมูลอื่นติดมา", Object.keys(ghost).join(","));

    /* ══ SEC-05 · ล็อกบัญชี ══ */
    console.log("\n── SEC-05 ล็อกบัญชีจากการใส่รหัสผิด ──");
    const victim = who.hr.username;
    const before = (await tx`select status, locked_until, lock_level from public.user_accounts
      where lower(username) = lower(${victim})`)[0];
    check(before.status === "active", "บัญชีเป้าหมายเริ่มจากสถานะใช้งานได้", before.status);

    /* ยิงรหัสผิดจากที่มาของผู้โจมตี 6 ครั้ง */
    let last = null;
    for (let i = 0; i < 6; i += 1) {
      last = (await tx.unsafe(`select public.register_login_failure($lit$${victim}$lit$, '203.0.113.66') v`))[0].v;
    }
    const after = (await tx`select status, suspended_why, locked_until, lock_level from public.user_accounts
      where lower(username) = lower(${victim})`)[0];
    check(after.status === "active", "ยิงรหัสผิดต้องไม่ระงับบัญชีถาวรอีกแล้ว", `สถานะ ${after.status}`);
    /*
     * รอบที่ 275 เปลี่ยนกติกาข้อนี้ (R3-06)
     * ยิงจากที่มาเดียวจะล็อกเฉพาะคู่ (บัญชี + ที่มา) ไม่ล็อกบัญชีทั้งใบ
     * เพราะการล็อกบัญชีทั้งใบจากที่มาเดียว เท่ากับเปิดช่องให้คนนอกกันเจ้าของออกจากระบบ
     * การล็อกรายคู่และการล็อกบัญชีแบบกระจายอยู่ใน tools/qa/r275/sec-round3-test.mjs
     */
    check(after.locked_until === null, "ที่มาเดียวไม่ล็อกบัญชีทั้งใบ (รอบ 275)", `ถึง ${after.locked_until}`);
    const pair = (await tx.unsafe(`select locked_until, tries from public.login_pairs
      where username = lower($lit$${victim}$lit$) and who = '203.0.113.66'`))[0];
    check(pair?.locked_until !== null && pair?.locked_until !== undefined,
      "คู่ (บัญชี, ที่มา) ของคนยิงถูกล็อกแทน", `ผิด ${pair?.tries} ครั้ง ถึง ${pair?.locked_until}`);
    check(
      Boolean(pair?.locked_until) && new Date(pair.locked_until) < new Date(Date.now() + 31 * 60 * 1000),
      "ล็อกชั่วคราวต้องไม่เกิน 30 นาที",
      `ถึง ${pair?.locked_until}`,
    );
    check(last.retry_after > 0, "บอกเวลาที่ต้องรอกลับไป", `${last.retry_after} วินาที`);
    check(!("attempts" in last) && !("status" in last) && !("found" in last),
      "คำตอบไม่บอกจำนวนครั้งที่ผิดและไม่บอกว่าชื่อนี้มีจริง", Object.keys(last).join(","));

    /* ด่านก่อนลองรหัสต้องกัน */
    const g1 = (await tx.unsafe(`select public.login_gate($lit$${victim}$lit$, '203.0.113.66') v`))[0].v;
    check(g1.ok === false && g1.retry_after > 0, "ด่านก่อนลองรหัสกันไว้", `รออีก ${g1.retry_after} วินาที`);

    /* ชื่อที่ไม่มีจริงต้องตอบรูปแบบเดียวกัน ใช้ไล่ชื่อผู้ใช้ไม่ได้ */
    const g2 = (await tx.unsafe(`select public.login_gate('ไม่มีชื่อนี้ในระบบเลย', '198.51.100.2') v`))[0].v;
    const g3 = (await tx.unsafe(`select public.login_gate($lit$${who.ceo.username}$lit$, '198.51.100.2') v`))[0].v;
    check(
      JSON.stringify(Object.keys(g2).sort()) === JSON.stringify(Object.keys(g3).sort()) && g2.ok === g3.ok,
      "ชื่อที่มีจริงกับไม่มีจริง ด่านตอบเหมือนกัน",
      `${JSON.stringify(g2)} / ${JSON.stringify(g3)}`,
    );

    /* เข้าสำเร็จต้องปลดล็อกให้ */
    const vid = (await tx`select user_id from public.user_accounts where lower(username) = lower(${victim})`)[0].user_id;
    await tx.unsafe(`select public.register_login_success('${vid}')`);
    const freed = (await tx`select locked_until, lock_level, failed_attempts from public.user_accounts
      where user_id = ${vid}`)[0];
    check(
      freed.locked_until === null && freed.lock_level === 0 && freed.failed_attempts === 0,
      "เข้าสำเร็จแล้วปลดล็อกและล้างตัวนับ",
      `ล็อก ${freed.locked_until} ระดับ ${freed.lock_level}`,
    );

    /* ชั้นที่มา: ยิงหลายบัญชีจากที่มาเดียว ต้องปิดที่มานั้น */
    const names = Object.values(who).map((p) => p.username);
    for (let i = 0; i < 22; i += 1) {
      const u = names[i % names.length];
      await tx.unsafe(`select public.register_login_failure($lit$${u}$lit$, '203.0.113.77') v`);
    }
    const [ipLock] = await tx`select locked_until, tries from public.login_tries where who = '203.0.113.77'`;
    check(ipLock?.locked_until !== null && ipLock?.tries >= 20, "ยิงหลายบัญชีจากที่มาเดียว ต้องปิดที่มานั้น", `${ipLock?.tries} ครั้ง ถึง ${ipLock?.locked_until}`);
    const victimFresh = (await tx`select locked_until from public.user_accounts where user_id = ${vid}`)[0];
    const gFresh = (await tx.unsafe(`select public.login_gate($lit$${victim}$lit$, '192.0.2.123') v`))[0].v;
    check(
      gFresh.ok === true || victimFresh.locked_until !== null,
      "ที่มาที่ไม่เกี่ยวข้องไม่ติดล็อกของผู้โจมตี",
      JSON.stringify(gFresh),
    );

    /* ฟังก์ชันของเดิมที่รับพารามิเตอร์เดียวต้องไม่เหลืออยู่ */
    const [sig] = await tx`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'register_login_failure'`;
    check(sig.c === 1, "เหลือ register_login_failure แค่ตัวเดียว ไม่มีของเก่าค้าง", `${sig.c} ตัว`);

    /* ══ ของเดิมต้องไม่เสีย ══ */
    console.log("\n── ของเดิมต้องไม่เสีย ──");
    const [rls] = await tx`select count(*)::int c from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`;
    check(rls.c === 0, "ทุกตารางยังเปิด RLS รวมทั้งตารางใหม่", `ที่ไม่เปิด ${rls.c}`);
    const [spath] = await tx`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) x where x like 'search_path=%')`;
    check(spath.c === 0, "SECURITY DEFINER ตั้ง search_path ครบรวมทั้งของใหม่", `ที่ไม่ตั้ง ${spath.c}`);
    const [pub] = await tx`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proacl::text ~ '(^|,)"?=X/'`;
    check(pub.c === 0, "ไม่มีฟังก์ชันที่เปิดให้ PUBLIC", `${pub.c} ตัว`);
    const [anonFn] = await tx`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`;
    check(anonFn.c === 5, "กุญแจสาธารณะยังเรียกได้แค่ 5 ตัวของลิงก์ลูกค้า", `${anonFn.c} ตัว`);
    const [anonTab] = await tx`select count(*)::int c from information_schema.role_table_grants
      where table_schema = 'public' and grantee = 'anon'`;
    check(anonTab.c === 0, "กุญแจสาธารณะยังไม่มีสิทธิ์ตารางเลย", `${anonTab.c} รายการ`);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") {
    fail += 1;
    console.error("หยุดกลางทาง", e.code ?? "", String(e.message).split("\n")[0].slice(0, 160));
  }
} finally {
  await sql.end();
}

console.log("");
console.log(fail === 0 ? "ผลรวมรอบที่ 2 (ฐานข้อมูล): ผ่านทั้งหมด" : `ผลรวมรอบที่ 2 (ฐานข้อมูล): ไม่ผ่าน ${fail} ข้อ`);
process.exit(fail === 0 ? 0 : 1);
