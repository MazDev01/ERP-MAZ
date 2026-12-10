#!/usr/bin/env node
/*
 * ชุดทดสอบ "งานเป็นเสร็จได้ต่อเมื่อผู้ตรวจผ่านครบ" (#40 · รอบที่ 304)
 *
 *   node tools/ci/task-done-gate-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ฝ่ายโครงการสั่ง update project_tasks set status='done' ได้ตรง ๆ ทั้งที่ยังไม่มีผู้ตรวจคนไหนเซ็น
 * และผลตรวจรอบเก่าไม่ถูกล้างตอนงานถูกตีกลับ รอบสองจึงปิดได้ด้วยผู้ตรวจคนเดียว
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

/* ทำในฐานะผู้ใช้คนนั้น — พังแล้ว savepoint ถอยเอง ธุรกรรมจะได้ไม่ค้าง */
async function asUser(tx, userId, stmt) {
  try {
    let out = "ทำได้";
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      await sp.unsafe(stmt);
      await sp.unsafe(`reset role`);
      await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}

/* ลูกค้า (ไม่ล็อกอิน) */
async function asAnon(tx, fn) {
  await tx`set local role anon`;
  const r = await fn();
  await tx`reset role`;
  return r;
}

const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const newToken = () => Array.from(crypto.getRandomValues(new Uint32Array(20)), (n) => ABC[n % ABC.length]).join("");

try {
  await sql.begin(async (tx) => {
    const who = async (role) => await tx`select a.user_id, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and ${role} = any(a.roles) order by a.username`;
    const [pm] = await who("pm");
    const [revA, revB, doer] = await who("staff");
    if (!pm || !doer) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm หรือพนักงานสามคนให้ทดสอบ");

    const [pj] = await tx`insert into public.projects (pj, name, pm, pm_id, status)
      values (${"PJ-DG-" + newToken().slice(0, 5)}, 'งานทดสอบด่านปิดงาน', ${pm.emp_no}, ${pm.employee_id}, 'running')
      returning id`;
    let idx = 0;
    const mk = async (name, reviewers, status = "sent") => {
      const [t] = await tx`insert into public.project_tasks (project_id, idx, name, status, whos, reviewers, pct)
        values (${pj.id}, ${idx++}, ${name}, ${status}, ${[doer.emp_no]}, ${reviewers}, 50) returning id`;
      return t.id;
    };
    const statusOf = async (id) => (await tx`select status from public.project_tasks where id = ${id}`)[0].status;
    const signs = async (id) => (await tx`select count(*)::int n from public.task_reviews where task_id = ${id}`)[0].n;
    const patch = (id, set) => asUser(tx, pm.user_id, `update public.project_tasks set ${set} where id = '${id}'`);
    const sign = (u, id, ok = true) =>
      asUser(tx, u.user_id, `select public.task_review('${id}'::uuid, ${ok}, 'ผลตรวจ')`);

    /* ── 1. สั่งปิดตรง ๆ ทั้งที่ผู้ตรวจยังไม่ครบ ── */
    const t1 = await mk("งานมีผู้ตรวจสองคน", [revA.emp_no, revB.emp_no]);
    check("ฝ่ายโครงการปิดตรง ๆ ตอนยังไม่มีใครเซ็น", await patch(t1, "status = 'done', pct = 100"), "ถูกกัน:23514");
    await sign(revA, t1);
    check("ปิดตรง ๆ ตอนเซ็นคนเดียว", await patch(t1, "status = 'done', pct = 100"), "ถูกกัน:23514");
    check("อ้อมผ่านขั้นรอลูกค้าตรวจก็ไม่ได้", await patch(t1, "status = 'wait'"), "ถูกกัน:23514");
    check("งานยังรอตรวจอยู่", await statusOf(t1), "sent");
    check("สร้างใบงานเป็นเสร็จพร้อมผู้ตรวจที่ยังไม่เซ็น",
      await asUser(tx, pm.user_id, `insert into public.project_tasks (project_id, idx, name, status, whos, reviewers)
        values ('${pj.id}', 90, 'ใบเสร็จตั้งแต่เกิด', 'done', array['${doer.emp_no}'], array['${revA.emp_no}'])`),
      "ถูกกัน:23514");
    await sign(revB, t1);
    check("เซ็นครบแล้วงานเสร็จ", await statusOf(t1), "done");

    /* ── 2. ลูกค้าขอแก้ ผลตรวจรอบเก่าต้องหาย ── */
    check("ส่งงานที่ตรวจผ่านแล้วให้ลูกค้าได้", await patch(t1, "status = 'wait'"), "ทำได้");
    const token = newToken();
    const [rd] = await tx`insert into public.review_rounds
      (token, project_id, task_name, round, expires_at, project)
      values (${token}, ${pj.id}, 'งานมีผู้ตรวจสองคน', 1, (now() at time zone 'Asia/Bangkok')::date + 7, 'ทดสอบ') returning id`;
    const [fl] = await tx`insert into public.review_files (round_id, name) values (${rd.id}, 'ภาพ.png') returning id`;
    await asAnon(tx, async () => {
      await tx`select public.review_comment_add(${token}, ${fl.id}, 'ลูกค้า', 'ขอแก้สี')`;
      await tx`select public.review_submit(${token}, false)`;
    });
    check("ลูกค้าขอแก้ งานกลับเป็นต้องแก้ไข", await statusOf(t1), "revise");
    check("ผลตรวจรอบก่อนถูกล้าง", await signs(t1), 0);
    check("ฝ่ายโครงการปิดงานที่ถูกตีกลับตรง ๆ ไม่ได้", await patch(t1, "status = 'done'"), "ถูกกัน:23514");

    /* ── 3. รอบสอง ผู้ตรวจต้องเห็นของรอบสองทุกคน ── */
    await asUser(tx, doer.user_id, `update public.project_tasks set status = 'sent',
      subs = subs || '[{"at":"2026-12-10 10:00","files":[]}]'::jsonb, back = null where id = '${t1}'`);
    await sign(revA, t1);
    check("รอบสองเซ็นคนเดียว งานยังไม่ปิด", await statusOf(t1), "sent");

    /* ── 4. ส่งงานใหม่ทับระหว่างรอตรวจ ลายเซ็นของของเก่าใช้ไม่ได้ ── */
    await asUser(tx, doer.user_id, `update public.project_tasks set status = 'sent',
      subs = subs || '[{"at":"2026-12-10 11:00","files":[]}]'::jsonb where id = '${t1}'`);
    check("ส่งใหม่แล้วลายเซ็นเดิมถูกล้าง", await signs(t1), 0);

    /* ── 5. ฝ่ายโครงการตีกลับด้วยการแก้แถวตรง ๆ ก็ต้องล้าง ── */
    await sign(revA, t1);
    await patch(t1, `status = 'revise', back = '{"why":"ขอแก้","by":"PM"}'::jsonb`);
    check("ตีกลับแล้วลายเซ็นถูกล้าง", await signs(t1), 0);

    /* ── 6. ของเดิมต้องไม่พัง ── */
    const t2 = await mk("งานไม่มีผู้ตรวจ", []);
    check("ไม่ได้ตั้งผู้ตรวจ ฝ่ายโครงการปิดตรง ๆ ได้", await patch(t2, "status = 'done', pct = 100"), "ทำได้");
    const t3 = await mk("งานผู้ตรวจเป็นคนทำเอง", [doer.emp_no]);
    check("ผู้ตรวจมีแต่คนทำเอง ฝ่ายโครงการปิดได้", await patch(t3, "status = 'done', pct = 100"), "ทำได้");
    const t4 = await mk("งานรอลูกค้าที่เปลี่ยนผู้ตรวจ", [], "wait");
    await asUser(tx, pm.user_id, `select public.task_set_reviewers('${t4}'::uuid, array['${revA.emp_no}'])`);
    const token4 = newToken();
    await tx`insert into public.review_rounds (token, project_id, task_name, round, expires_at, project)
      values (${token4}, ${pj.id}, 'งานรอลูกค้าที่เปลี่ยนผู้ตรวจ', 1, (now() at time zone 'Asia/Bangkok')::date + 7, 'ทดสอบ')`;
    await asAnon(tx, () => tx`select public.review_submit(${token4}, true)`);
    check("ลูกค้าอนุมัติงานที่รอลูกค้าอยู่ยังได้", await statusOf(t4), "done");

    /* ── 7. แก้แผนแล้วลำดับเลื่อน ผู้ตรวจต้องตามใบงานไป ไม่ค้างอยู่กับเลขลำดับ ── */
    const [pj2] = await tx`insert into public.projects (pj, name) values (${"PJ-DG2-" + newToken().slice(0, 5)}, 'แก้แผน') returning id`;
    const [x] = await tx`insert into public.project_tasks (project_id, idx, name, status, reviewers)
      values (${pj2.id}, 0, 'ใบแรก', 'sent', ${[revA.emp_no]}) returning id`;
    const [y] = await tx`insert into public.project_tasks (project_id, idx, name, status)
      values (${pj2.id}, 1, 'ใบสอง', 'done') returning id`;
    /* หน้าเว็บสั่งย้ายแถวตามลำดับใหม่ก่อน (ใบสองขึ้นมาก่อน) แล้วจึงเขียนเนื้อหาทับด้วย upsert */
    check("ย้ายลำดับใบงานได้",
      await asUser(tx, pm.user_id, `select public.project_tasks_reorder('${pj2.id}'::uuid, array[1, 0])`), "ทำได้");
    check("เขียนแผนใหม่ทับได้โดยด่านผู้ตรวจไม่ค้าน",
      await asUser(tx, pm.user_id, `insert into public.project_tasks (project_id, idx, name, status)
        values ('${pj2.id}', 0, 'ใบสอง', 'done'), ('${pj2.id}', 1, 'ใบแรก', 'sent')
        on conflict (project_id, idx) do update set name = excluded.name, status = excluded.status`),
      "ทำได้");
    const rows = await tx`select id, idx from public.project_tasks where project_id = ${pj2.id} order by idx`;
    check("แถวเดิมตามชื่องานไป (ใบสองอยู่หน้า)", rows.map((r) => r.id).join() === [y.id, x.id].join(), true);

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
