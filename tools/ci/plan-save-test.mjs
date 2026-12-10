#!/usr/bin/env node
/*
 * บันทึกแผนงาน: ลบใบงานได้จริง ใบที่มีประวัติตรวจลบไม่ได้ และพังกลางทางต้องไม่เหลือครึ่งแผน
 * (#41 #40 · รอบที่ 306)
 *
 *   node tools/ci/plan-save-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ของเดิม project_tasks ไม่มีนโยบายลบ ใบที่เอาออกจากแผนจึงค้างอยู่เงียบ ๆ แล้วทำให้ปิดโปรเจคไม่ได้
 * และการย้ายลำดับแถวเป็นคนละธุรกรรมกับการเขียนทับ เขียนไม่ผ่านคือแผนเพี้ยนครึ่งเดียว
 */
import { E, U, run } from "./as-user.mjs";

const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;

await run(async ({ tx, as, rpc, check }) => {
  const doer = (await tx`select emp_no from public.employees where id = ${E.staff}`)[0].emp_no;
  const reviewer = (await tx`select emp_no from public.employees where id = ${E.website}`)[0].emp_no;
  const sub = [{ at: "2026-12-10 10:00", by: doer, files: [], note: "" }];
  let n = 0;

  const project = async (tasks) => {
    const [p] = await tx`insert into public.projects (pj, name, status)
      values (${"PJ-PS-" + ++n}, 'ชุดตรวจบันทึกแผน', 'running') returning id`;
    for (const [idx, t] of tasks.entries()) {
      const [row] = await tx`insert into public.project_tasks (project_id, idx, name, status, whos, reviewers, subs)
        values (${p.id}, ${idx}, ${t.name}, ${t.status ?? "todo"}, ${[doer]}, ${t.reviewers ?? []}, ${tx.json(t.subs ?? [])})
        returning id`;
      if (t.signed) await tx`insert into public.task_reviews (task_id, who, ok) values (${row.id}, ${reviewer}, true)`;
    }
    return p.id;
  };
  const rows = (id) =>
    tx`select name, status, whos, subs from public.project_tasks where project_id = ${id} order by idx`;
  const names = async (id) => (await rows(id)).map((r) => r.name).join();

  /* บันทึกแผนจากหน้าเว็บ: keep = ลำดับเดิมของใบที่เหลืออยู่ เรียงตามแผนใหม่ */
  const save = async (id, keep, { user = U.pm, patch = {}, phases = [{ name: "เฟสใหม่" }] } = {}) => {
    const old = await tx`select name, status, whos, subs from public.project_tasks where project_id = ${id} order by idx`;
    const tasks = keep.map((i) => ({ ...old[i], phase: 0, pct: 0, ...patch[i] }));
    return rpc(user, `project_plan_save('${id}'::uuid, ${lit(phases)}, '2027-01-31'::date,
      ${lit(tasks)}, array[${keep.join(",")}]::int[])`);
  };
  const phaseName = async (id) => (await tx`select phases -> 0 ->> 'name' n from public.projects where id = ${id}`)[0].n;

  const set = [
    { name: "ใบร่าง" },
    { name: "ใบส่งแล้ว", status: "sent", subs: sub },
    { name: "ใบมีผลตรวจ", status: "sent", reviewers: [reviewer, doer], signed: true },
    { name: "ใบคงไว้", status: "done" },
  ];

  /* ── ลบใบที่ยังไม่มีประวัติ ── */
  const a = await project(set);
  check("PM บันทึกแผนที่เอาใบร่างออก", await save(a, [1, 2, 3]), "ok");
  check("ใบร่างหายจากฐานข้อมูลจริง", await names(a), "ใบส่งแล้ว,ใบมีผลตรวจ,ใบคงไว้");
  check("เฟสของแผนใหม่ถูกบันทึก", await phaseName(a), "เฟสใหม่");

  /* ── ใบที่ส่งตรวจแล้วหรือมีผลตรวจ ลบไม่ได้ และแผนต้องไม่เปลี่ยนครึ่งเดียว ── */
  const b = await project(set);
  check("เอาใบที่ส่งงานแล้วออกจากแผน", await save(b, [3, 0, 2]), "error:23514");
  check("ลำดับและใบงานเหมือนเดิม", await names(b), "ใบร่าง,ใบส่งแล้ว,ใบมีผลตรวจ,ใบคงไว้");
  check("เฟสเดิมไม่ถูกเขียนทับ", await phaseName(b), null);
  check("เอาใบที่มีผลตรวจออกจากแผน", await save(b, [0, 1, 3]), "error:23514");
  const del = (user, name) =>
    as(user, `delete from public.project_tasks where project_id = '${b}' and name = '${name}' returning id`);
  check("PM สั่งลบใบที่ส่งงานแล้วตรง ๆ", (await del(U.pm, "ใบส่งแล้ว")).error, "23514");
  check("คนทำสั่งลบใบของตัวเอง ไม่มีแถวถูกลบ", (await del(U.staff, "ใบร่าง")).rows?.length, 0);
  check("ใบร่างยังอยู่", await names(b), "ใบร่าง,ใบส่งแล้ว,ใบมีผลตรวจ,ใบคงไว้");

  /* ── เขียนทับไม่ผ่าน การย้ายลำดับต้องถอยด้วย ── */
  const c = await project(set);
  check("แผนที่มีวันจบก่อนวันเริ่ม ถูกปฏิเสธ",
    await save(c, [3, 2, 1, 0], { patch: { 3: { start_on: "2027-01-10", due: "2027-01-01" } } }), "error:23514");
  check("ลำดับใบงานไม่ถูกย้ายค้างไว้", await names(c), "ใบร่าง,ใบส่งแล้ว,ใบมีผลตรวจ,ใบคงไว้");
  check("คนที่ไม่ใช่ฝ่ายโครงการบันทึกแผนไม่ได้", await save(c, [0, 1, 2, 3], { user: U.staff }), "denied");

  /* ── เอาใบค้างออกแล้วปิดโปรเจคได้ ── */
  const d = await project([{ name: "เสร็จ", status: "done" }, { name: "ไม่ทำแล้ว" }]);
  const close = () => as(U.pm, `update public.projects set status = 'done' where id = '${d}'`);
  check("ยังมีใบค้าง ปิดไม่ได้", (await close()).error, "23514");
  check("เอาใบที่ไม่ทำแล้วออกจากแผน", await save(d, [0]), "ok");
  check("แล้วปิดโปรเจคได้", (await close()).error, undefined);

  /* ── เปิดโปรเจคพร้อมงานเป็นก้อนเดียว ── */
  const create = (name, tasks) =>
    rpc(U.pm, `pm_project_create(${lit({ name, service: "website", cus: "ก", tasks })})`);
  const count = async (name) =>
    (await tx`select count(distinct p.id)::int p, count(t.id)::int t from public.projects p
              left join public.project_tasks t on t.project_id = p.id where p.name = ${name}`)[0];
  const task = (name, more) => ({ name, phase: 0, whos: [doer], status: "todo", pct: 0, ...more });
  check("งานหนึ่งใบผิด เปิดโปรเจคไม่ได้ทั้งก้อน",
    await create("ก้อนพัง", [task("ดี"), task("เสีย", { start_on: "2027-01-10", due: "2027-01-01" })]), "error:23514");
  check("ไม่เหลือโปรเจคเปล่าค้างไว้", (await count("ก้อนพัง")).p, 0);
  check("งานถูกหมด เปิดโปรเจคได้", await create("ก้อนดี", [task("หนึ่ง"), task("สอง")]), "ok");
  const made = await count("ก้อนดี");
  check("ได้โปรเจคพร้อมงานครบ", `${made.p}/${made.t}`, "1/2");
});
