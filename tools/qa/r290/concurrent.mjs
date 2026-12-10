#!/usr/bin/env node
/*
 * ข้อ 8 รอบที่ 290 — กดซ้ำพร้อมกัน ใบเดียวกันต้องสำเร็จครั้งเดียว
 *
 *   node tools/qa/r290/concurrent.mjs --url "$DB_URL"
 *
 * ยิงจริงหลายเส้นพร้อมกัน จึงรันได้เฉพาะฐานข้อมูลในเครื่อง
 * สร้างฟิกซ์เจอร์ของตัวเอง แล้วลบทิ้งตอนจบทุกครั้ง (ไม่ใช้ธุรกรรมเดียว
 * เพราะต้องให้แต่ละเส้นเป็นธุรกรรมแยกจริง ๆ ไม่งั้นไม่ได้ทดสอบการชนกัน)
 */
import postgres from "postgres";

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`ต้องตั้ง ${k} ก่อน (ชื่อผู้ใช้ไม่ฝังในสคริปต์)`); process.exit(2); } return v; };

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL;
if (!url) { console.error("ต้องมี --url"); process.exit(2); }
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error("ปฏิเสธ: ชุดนี้ยิงรัว ต้องเป็นฐานข้อมูลในเครื่องเท่านั้น");
  process.exit(2);
}

const N = 10;
const pool = postgres(url, { max: N + 2, prepare: false, onnotice: () => {} });
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let pass = 0, fail = 0;
const ok = (name, good, got) => {
  if (good) { pass++; console.log(`  ผ่าน  ${name}`); } else { fail++; console.log(`  ตก    ${name}`); }
  if (got !== undefined) console.log(`        ${JSON.stringify(got)}`);
};
const head = (t) => console.log(`\n── ${t} ──`);

/** ยิง N เส้นพร้อมกัน แต่ละเส้นเป็นธุรกรรมของตัวเอง แล้วนับว่า ok กี่เส้น */
async function race(fn) {
  const out = await Promise.allSettled(Array.from({ length: N }, (_, i) => fn(i)));
  const vals = out.filter((r) => r.status === "fulfilled").map((r) => r.value);
  const wins = vals.filter((v) => v && v.ok === true).length;
  const whys = {};
  for (const v of vals) { const k = v && v.ok === true ? "สำเร็จ" : "ปฏิเสธ:" + (v?.reason ?? "ไม่บอกเหตุ"); whys[k] = (whys[k] ?? 0) + 1; }
  const errs = out.filter((r) => r.status === "rejected").map((r) => String(r.reason?.message ?? r.reason).slice(0, 70));
  return { wins, whys, errs };
}

const made = [];
try {
  /* ── ใบลาหนึ่งใบ รออนุมัติ ── */
  /*
   * คนตัดสินต้องเป็น "คนที่มีสิทธิ์ตัดสินใบนั้นจริง" ไม่งั้นจะได้ ok=false ทุกเส้น
   * ซึ่งปลอดภัยแต่ไม่ได้ทดสอบการชนกันเลย — ตัวแปรให้ตั้งทับได้
   */
  const u = (name) => sql`select a.user_id, a.employee_id from public.user_accounts a where a.username = ${name} limit 1`;
  const [gm]  = await u(need("QA_GM"));       /* หัวหน้าของพนักงานทดสอบ + อนุมัติค่าคอม */
  const [pm]  = await u(need("QA_PM"));      /* ปิดใบงานโปรเจกต์ */
  const [emp] = await u(need("QA_EMP"));  /* เจ้าของใบลา */
  if (!gm || !pm || !emp) { console.error("ไม่เจอบัญชีทดสอบในสแตกในเครื่อง (ต้อง seed ก่อน)"); process.exit(2); }

  head(`1. อนุมัติใบลาใบเดียวกัน ${N} ครั้งพร้อมกัน`);
  const [lv] = await sql`insert into public.leave_requests
      (no, employee_id, leave_type, from_date, to_date, days, reason, status, approver_role)
      values ('R290-LV1', ${emp.employee_id}, 'ลากิจ', current_date + 20, current_date + 20, 1,
              'ชุดทดสอบรอบที่ 290', 'pending', 'gm')
      returning id`;
  made.push(["leave_requests", lv.id]);
  const lvOne = async (i) => pool.begin(async (tx) => {
    const ACTOR = gm;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ACTOR.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const [x] = await tx`select public.decide_request('leave', ${lv.id}, true, 'ทดสอบ', null) res`;
    return x.res;
  });
  let r = await race(lvOne);
  const [lvAfter] = await sql`select status from public.leave_requests where id = ${lv.id}`;
  ok(`สำเร็จครั้งเดียวจาก ${N} (ได้ ${r.wins})`, r.wins === 1, { wins: r.wins, ผล: r.whys, errs: r.errs.slice(0, 2), status: lvAfter?.status });

  /* ── ใบงานโปรเจกต์ ── */
  head(`2. ปิดใบงานเดียวกัน ${N} ครั้งพร้อมกัน`);
  const [pj] = await sql`insert into public.projects (pj, name) values ('R290-C', 'ทดสอบกดซ้ำ')
    on conflict (pj) do update set name = excluded.name returning id`;
  const [tk] = await sql`insert into public.project_tasks
    (project_id, idx, name, phase, status, pct, reviewers)
    values (${pj.id}, 9290, 'งานทดสอบกดซ้ำ', 1, 'sent', 90, array[]::text[]) returning id`;
  made.push(["project_tasks", tk.id]);
  const taskOne = async (i) => pool.begin(async (tx) => {
    const ACTOR = pm;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ACTOR.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const [x] = await tx`select public.task_review(${tk.id}, true, 'ทดสอบ') res`;
    return x.res;
  });
  r = await race(taskOne);
  const [tkAfter] = await sql`select status, pct from public.project_tasks where id = ${tk.id}`;
  ok(`สำเร็จครั้งเดียวจาก ${N} (ได้ ${r.wins})`, r.wins === 1, { wins: r.wins, ผล: r.whys, errs: r.errs.slice(0, 2), after: tkAfter });

  /* ── อนุมัติเงิน: ค่าคอมมิชชัน ── */
  head(`3. อนุมัติค่าคอมมิชชันใบเดียวกัน ${N} ครั้งพร้อมกัน`);
  const [cm] = await sql`insert into public.commissions
      (month, pay_month, employee_id, role, base, rate, amount, status)
      values (to_char(current_date, 'YYYY-MM'), to_char(current_date, 'YYYY-MM'),
              ${emp.employee_id}, 'sales', 10000, 10, 1000, 'pending')
      returning id`;
  made.push(["commissions", cm.id]);
  const cmOne = async (i) => pool.begin(async (tx) => {
    const ACTOR = gm;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ACTOR.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const [x] = await tx`select public.commission_decide(${cm.id}, true, 'ทดสอบ') res`;
    return x.res;
  });
  r = await race(cmOne);
  const [cmAfter] = await sql`select status from public.commissions where id = ${cm.id}`;
  ok(`สำเร็จครั้งเดียวจาก ${N} (ได้ ${r.wins})`, r.wins === 1, { wins: r.wins, ผล: r.whys, errs: r.errs.slice(0, 2), status: cmAfter?.status });

  console.log(`\nผ่าน ${pass} · ตก ${fail}`);
} finally {
  /* เก็บกวาดฟิกซ์เจอร์ทุกครั้ง */
  for (const [t, id] of made.reverse()) {
    try { await sql.unsafe(`delete from public."${t}" where id = $1`, [id]); } catch {}
  }
  try { await sql`delete from public.projects where pj = 'R290-C'`; } catch {}
  console.log("ลบข้อมูลทดสอบแล้ว");
  await pool.end();
  await sql.end();
}
process.exit(fail ? 1 : 0);
