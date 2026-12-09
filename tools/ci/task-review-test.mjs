#!/usr/bin/env node
/*
 * ชุดทดสอบ "ผู้ตรวจงานต้องเซ็นครบ" (รอบที่ 281)
 *
 *   node tools/ci/task-review-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ของเดิม task_review นับจำนวนแถวที่ผ่านเทียบกับจำนวนผู้ตรวจ ไม่ได้ดูว่า
 * แถวนั้นเป็นของผู้ตรวจที่ตั้งไว้จริงไหม ฝ่ายโครงการที่ไม่ได้ถูกตั้งเป็นผู้ตรวจ
 * จึงกดผ่านเองแล้วนับเป็นหนึ่งเสียง ตั้งผู้ตรวจสองคน เซ็นจริงคนเดียวก็ปิดงานได้
 * เจ้าของระบบสั่งให้ "ต้องครบทุกคนที่ตั้งไว้ และเสียงของฝ่ายเจ้าของงานไม่นับ"
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 *   - ฝ่ายโครงการที่ไม่ได้เป็นผู้ตรวจ กดผ่าน      → ต้องได้ not_reviewer (เดิมได้ ok)
 *   - ผู้ตรวจเซ็นคนเดียวจากสองคน                 → งานต้องยังเป็น sent (เดิมเป็น done)
 *   - ผู้ตรวจที่เป็นเจ้าของงานเอง กดผ่าน          → ต้องได้ not_reviewer
 *   - ผู้ตรวจเซ็นครบทุกคน                        → งานเป็น done (ของเดิมต้องไม่พัง)
 *   - ฝ่ายโครงการส่งกลับแก้                      → ได้ revise เสมอ
 *
 * ทุกอย่างทำในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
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
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

/* เรียกในฐานะผู้ใช้คนนั้น — พังแล้ว savepoint ถอยเอง ธุรกรรมจะได้ไม่ค้าง */
async function asUser(tx, userId, stmt) {
  let out;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      out = { ok: true, v: r[0] ? Object.values(r[0])[0] : null };
      await sp.unsafe(`reset role`);
    });
  } catch (e) {
    out = { ok: false, code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 70) };
  }
  return out;
}
const outcome = (r) => (!r.ok ? `พัง:${r.code}` : r.v?.ok ? (r.v?.status ?? "ok") : (r.v?.reason ?? "ไม่รู้"));

try {
  await sql.begin(async (tx) => {
    const who = async (role) => (await tx`select a.user_id, a.username, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and ${role} = any(a.roles) order by a.username limit 1`)[0];
    const staffTwo = await tx`select a.user_id, a.username, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and 'staff' = any(a.roles) order by a.username limit 2`;
    const pm = await who("pm");
    if (!pm || staffTwo.length < 2) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm หรือพนักงานสองคนให้ทดสอบ");
    const [revA, revB] = staffTwo;

    const mk = async (whos, reviewers) => {
      const [pj] = await tx`insert into public.projects (pj, name, pm, pm_id, status)
        values (${"PJ-TEST-" + Math.random().toString(36).slice(2, 7)}, 'งานทดสอบผู้ตรวจ', ${pm.emp_no}, ${pm.employee_id}, 'running')
        returning id`;
      const [t] = await tx`insert into public.project_tasks (project_id, idx, name, status, whos, reviewers, pct)
        values (${pj.id}, 1, 'ใบงานทดสอบผู้ตรวจ', 'sent', ${whos}, ${reviewers}, 90) returning id`;
      return t.id;
    };
    const statusOf = async (id) => (await tx`select status from public.project_tasks where id = ${id}`)[0].status;
    const press = (user, id, ok = true, note = "") =>
      asUser(tx, user.user_id, `select public.task_review('${id}'::uuid, ${ok}, '${note}')`);

    /* ── 1. ฝ่ายโครงการที่ไม่ได้ถูกตั้งเป็นผู้ตรวจ กดผ่านเอง ── */
    const t1 = await mk([pm.emp_no], [revA.emp_no, revB.emp_no]);
    check("ฝ่ายโครงการที่ไม่ใช่ผู้ตรวจ กดผ่าน", outcome(await press(pm, t1)), "not_reviewer");
    check("ผู้ตรวจคนแรกเซ็น", outcome(await press(revA, t1)), "sent");
    check("เซ็นคนเดียวจากสองคน งานต้องยังไม่ปิด", await statusOf(t1), "sent");
    check("ผู้ตรวจคนที่สองเซ็นครบ", outcome(await press(revB, t1)), "done");
    check("ครบสองคนแล้วงานปิด", await statusOf(t1), "done");

    /* ── 2. ผู้ตรวจที่เป็นเจ้าของงานเอง ── */
    const t2 = await mk([revA.emp_no], [revA.emp_no, revB.emp_no]);
    check("ผู้ตรวจที่เป็นเจ้าของงานเอง กดผ่าน", outcome(await press(revA, t2)), "not_reviewer");
    check("เสียงเจ้าของงานไม่นับ งานต้องยังไม่ปิด", await statusOf(t2), "sent");
    check("ผู้ตรวจที่ไม่ใช่เจ้าของงานเซ็นแล้วครบ", outcome(await press(revB, t2)), "done");

    /* ── 3. ส่งกลับแก้ยังเป็นงานของฝ่ายโครงการ ── */
    const t3 = await mk([revA.emp_no], [revA.emp_no, revB.emp_no]);
    check("ฝ่ายโครงการส่งกลับแก้", outcome(await press(pm, t3, false, "ขอแก้")), "revise");

    /* ── 4. ไม่ได้ตั้งผู้ตรวจ — ทางเดิมต้องไม่พัง ── */
    const t4 = await mk([revA.emp_no], []);
    check("ไม่ได้ตั้งผู้ตรวจ ฝ่ายโครงการปิดงานได้", outcome(await press(pm, t4)), "done");
    check("พนักงานทั่วไปปิดงานเองไม่ได้", outcome(await press(revB, await mk([revA.emp_no], []))), "denied");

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
