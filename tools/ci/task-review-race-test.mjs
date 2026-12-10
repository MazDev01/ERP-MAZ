#!/usr/bin/env node
/*
 * ชุดทดสอบ "กดปิดใบงานพร้อมกันหลายครั้ง ต้องสำเร็จครั้งเดียว" (รอบที่ 291)
 *
 *   node tools/ci/task-review-race-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา (รอบสำรวจที่ 290): task_review อ่าน status ของใบงานโดยไม่ล็อกแถว
 * ยิงปิดใบเดียวกันพร้อมกัน 10 ครั้ง ผ่านทั้ง 10 เพราะทุกเส้นอ่าน status = 'sent'
 * ก่อนที่ใครจะเขียนลง
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม (ได้ 10) และเขียวกับโค้ดใหม่ (ได้ 1)
 *
 * แต่ละเส้นต้องเป็นธุรกรรมของตัวเอง จึงไม่ใช้ธุรกรรมเดียวแบบชุดอื่น
 * สร้างฟิกซ์เจอร์เองแล้วลบทิ้งทุกครั้ง · รันได้เฉพาะฐานข้อมูลในเครื่อง
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(URL_IN)) {
  console.error("ปฏิเสธ: ชุดนี้ยิงหลายเส้นพร้อมกันและสร้างข้อมูลจริง ใช้กับฐานข้อมูลในเครื่องเท่านั้น");
  process.exit(2);
}

const N = 10;
const pool = postgres(URL_IN, { max: N + 2, prepare: false, onnotice: () => {} });
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

const made = [];
try {
  const [pm] = await sql`select a.user_id, a.employee_id, e.emp_no
      from public.user_accounts a join public.employees e on e.id = a.employee_id
     where a.status = 'active' and 'pm' = any(a.roles) order by a.username limit 1`;
  if (!pm) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชีฝ่ายโครงการให้ทดสอบ");

  const [pj] = await sql`insert into public.projects (pj, name, pm, pm_id, status)
    values (${"PJ-RACE-" + Math.random().toString(36).slice(2, 7)}, 'งานทดสอบกดซ้ำ',
            ${pm.emp_no}, ${pm.employee_id}, 'running') returning id, pj`;
  made.push(["projects", pj.id]);
  const [tk] = await sql`insert into public.project_tasks
    (project_id, idx, name, status, pct, reviewers)
    values (${pj.id}, 1, 'ใบงานทดสอบกดซ้ำ', 'sent', 90, array[]::text[]) returning id`;
  made.push(["project_tasks", tk.id]);

  /* ยิง N เส้นพร้อมกัน แต่ละเส้นเป็นธุรกรรมแยก */
  const press = (i) => pool.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims',
      ${JSON.stringify({ sub: pm.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const [x] = await tx`select public.task_review(${tk.id}, true, 'ทดสอบกดซ้ำ') res`;
    return x.res;
  });
  const out = await Promise.allSettled(Array.from({ length: N }, (_, i) => press(i)));
  const vals = out.filter((r) => r.status === "fulfilled").map((r) => r.value);
  const wins = vals.filter((v) => v && v.ok === true).length;
  const whys = {};
  for (const v of vals) {
    const k = v && v.ok === true ? "สำเร็จ" : "ปฏิเสธ:" + (v?.reason ?? "ไม่บอกเหตุ");
    whys[k] = (whys[k] ?? 0) + 1;
  }
  const errs = out.filter((r) => r.status === "rejected")
    .map((r) => String(r.reason?.message ?? r.reason).slice(0, 70));

  console.log("   ผลแต่ละเส้น:", JSON.stringify(whys), errs.length ? "· พัง " + errs.length : "");
  check(`ปิดใบงานเดียวกัน ${N} เส้นพร้อมกัน สำเร็จกี่เส้น`, wins, 1);
  check("ไม่มีเส้นไหนพังด้วยข้อผิดพลาด", errs.length, 0);

  const [after] = await sql`select status, pct from public.project_tasks where id = ${tk.id}`;
  check("สถานะปลายทางของใบงาน", after?.status, "done");
  const [rv] = await sql`select count(*)::int n from public.task_reviews where task_id = ${tk.id}`;
  check("แถวลงชื่อตรวจต้องไม่ซ้ำ", rv.n, 1);
} catch (e) {
  console.error("ล้มกลางคัน →", e.message);
  failed += 1;
} finally {
  for (const [t, id] of made.reverse()) {
    try { await sql.unsafe(`delete from public."${t}" where id = $1`, [id]); } catch {}
  }
  await pool.end();
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
