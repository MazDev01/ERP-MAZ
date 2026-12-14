#!/usr/bin/env node
/*
 * ฝ่ายโครงการ — ตั้งแต่เงินเข้าจนปิดงาน (รอบที่ 336)
 *
 *   node --env-file=.env.local tools/qa/r336/pm-project-e2e.mjs
 *
 * เส้นนี้ยังไม่เคยไล่ทั้งเส้น ที่ผ่านมาแตะแค่ project-gate-test.mjs ซึ่งยัดแถวเอง
 * ในฐานะเจ้าของฐาน ไม่ได้สวมบทบาทจริงผ่าน RLS
 *
 * ด่านที่ต้องมี
 *   เปิดโปรเจคได้เฉพาะงานที่เงินเข้าแล้ว และเฉพาะฝ่ายโครงการ
 *   พนักงานแก้ใบงานของตัวเองได้แค่ "ส่งงาน" ช่องอื่นแตะไม่ได้
 *   พนักงานแตะใบงานของคนอื่น/โปรเจคอื่นไม่ได้
 *   เจ้าของงานตรวจงานตัวเองไม่ผ่าน · ผู้ตรวจยังไม่ครบ ปิดใบงานไม่ได้
 *   งานที่รองานก่อนหน้า ส่งไม่ได้ · ยังมีงานค้าง ปิดโปรเจคไม่ได้
 *   เลขที่โปรเจค เจ้าของค่าคอม และดีลที่ผูกไว้ แก้ไม่ได้
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

const ROLES = ["sales", "acc", "pm", "staff", "other"];
const uid = (i) => `00000000-0000-4000-8000-${String(936000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(936000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));
const EMP = Object.fromEntries(ROLES.map((r, i) => [r, `ZP${i}`]));

const BASE = 100000, VAT = 7000, FULL = BASE + VAT;

try {
  await sql.begin(async (tx) => {
    for (let i = 0; i < ROLES.length; i += 1) {
      const role = ROLES[i] === "other" ? "staff" : ROLES[i];
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-pm-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', '${EMP[ROLES[i]]}', 'ทดสอบ', '${ROLES[i]}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-pm-${ROLES[i]}', array['${role}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 5 บทบาท", true, ROLES.join(" "));

    const as = async (role, stmt, params = []) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(R[role])}","role":"authenticated"}', true)`);
          out = await sp.unsafe(stmt, params);
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { err = `${e.code ?? "-"} ${String(e.message).slice(0, 70)}`; }
      return err ? { err } : out;
    };
    const one = async (role, stmt, params = []) => {
      const got = await as(role, stmt, params);
      return got.err ? got : got[0];
    };

    /* ── 1. เงินเข้าแล้วงานต้องเข้ากล่องของฝ่ายโครงการ ── */
    console.log("\n— จากเงินเข้าสู่กล่องงาน —");
    const cust = await one("sales", `insert into public.customers
      (name, contact, phone, buyer_type, status, owner_id, created_by)
      values ('บริษัททดสอบโครงการ จำกัด', 'คุณทดสอบ', '080-000-0089', 'juristic', 'รอนัดหมาย', $1::uuid, $1::uuid)
      returning id`, [eid(R.sales)]);
    ok("ฝ่ายขายเปิดลูกค้าได้", !cust.err, cust.err ?? "เปิดแล้ว");
    if (cust.err) throw new Error("__rollback__");

    const quo = await one("sales", `insert into public.quotations
      (no, customer_id, issuer, buyer_type, service, lines, issued, valid_days, valid_until,
       amount, discount, wht, wht_pct, body, terms, sent_at, seller, seller_id, created_by)
      values ('', $1::uuid, 'MAZ', 'juristic', 'website', '[]'::jsonb, current_date, 30, current_date + 30,
              ${BASE}, 0, false, 0, 'งานทดสอบโครงการ', 'ตามเงื่อนไขมาตรฐาน', now(),
              'ทดสอบ sales', $2::uuid, $2::uuid)
      returning no`, [cust.id, eid(R.sales)]);
    ok("ฝ่ายขายออกใบเสนอราคาได้", !quo.err, quo.err ?? quo.no);
    if (quo.err) throw new Error("__rollback__");

    const deal = (await one("sales",
      `select public.accept_quotation($1, 'ขอบเขตงานทดสอบ', current_date + 60, 'ทดสอบ pm') r`, [quo.no])).r;
    ok("ลูกค้าตกลง เกิดดีล", deal?.ok === true, JSON.stringify(deal));
    if (deal?.ok !== true) throw new Error("__rollback__");

    const plan = (await one("acc", `select public.save_installments($1, $2::jsonb) r`,
      [deal.deal, [{ seq: 1, pct: 100, amount: FULL, due: "" }]])).r;
    ok("บัญชีบันทึกแผนงวดได้", plan?.ok === true, JSON.stringify(plan));

    const dealId = (await one("acc", `select id from public.deals where no = $1`, [deal.deal])).id;
    const inv = await one("acc", `insert into public.invoices
      (deal_id, seq, issue, due, base, vat, wht, total, created_by)
      values ($1::uuid, 1, current_date, current_date + 7, ${BASE}, ${VAT}, 0, ${FULL}, $2::uuid)
      returning id, no`, [dealId, eid(R.acc)]);
    ok("บัญชีออกใบแจ้งหนี้ได้", !inv.err, inv.err ?? inv.no);
    if (inv.err) throw new Error("__rollback__");

    const payFull = await as("acc", `insert into public.payments
      (invoice_id, on_date, received, wht, cert_received, created_by)
      values ($1::uuid, current_date, ${FULL}, 0, false, $2::uuid)`, [inv.id, eid(R.acc)]);
    ok("บัญชีบันทึกรับเงินเต็มจำนวนได้", !payFull.err, payFull.err ?? "บันทึกแล้ว");

    const box = await one("pm", `select pj, cus, service from public.project_inbox where invoice_id = $1::uuid`, [inv.id]);
    ok("งานเข้ากล่องของฝ่ายโครงการเอง", !box.err && Boolean(box?.pj), box.err ?? `${box?.pj} · ${box?.cus}`);
    if (box.err || !box?.pj) throw new Error("__rollback__");

    const boxStaff = await as("staff", `select count(*) n from public.project_inbox`);
    ok("พนักงานทั่วไปมองไม่เห็นกล่องงาน",
       Boolean(boxStaff.err) || Number(boxStaff[0].n) === 0,
       boxStaff.err ? "กันไว้" : `เห็น ${boxStaff[0].n} แถว`);

    /* ── 2. ใครเปิดโปรเจคได้ ── */
    console.log("\n— เปิดโปรเจค —");
    const body = (extra = {}) => ({ pj: box.pj, name: "โปรเจคทดสอบ", cus: "ลูกค้าทดสอบ",
      service: "website", tone: "a", phases: [], ...extra });
    for (const role of ["staff", "sales", "acc"]) {
      const got = (await one(role, `select public.pm_project_create($1::jsonb) r`, [body()])).r;
      ok(`${role.padEnd(6)} เปิดโปรเจคไม่ได้`, got?.ok !== true, JSON.stringify(got));
    }
    const noBox = (await one("pm", `select public.pm_project_create($1::jsonb) r`,
      [{ pj: "PJ-ไม่มีจริง", name: "x" }])).r;
    ok("เลขที่ไม่มีในกล่อง เปิดไม่ได้", noBox?.reason === "not_in_inbox", JSON.stringify(noBox));

    const made = (await one("pm", `select public.pm_project_create($1::jsonb) r`, [body()])).r;
    ok("ฝ่ายโครงการเปิดโปรเจคจากกล่องได้", made?.ok === true, JSON.stringify(made));
    if (made?.ok !== true) throw new Error("__rollback__");

    const prj = await one("pm", `select id, pj, pm_id, deal_id, invoice_id, status
      from public.projects where pj = $1`, [box.pj]);
    ok("โปรเจคผูกดีลและใบแจ้งหนี้จากกล่อง",
       prj?.deal_id === dealId && prj?.invoice_id === inv.id, prj?.pj ?? "-");
    const gone = await one("pm", `select count(*) n from public.project_inbox where pj = $1`, [box.pj]);
    ok("งานออกจากกล่องในคำสั่งเดียวกัน", Number(gone?.n) === 0, `เหลือ ${gone?.n}`);
    const again = (await one("pm", `select public.pm_project_create($1::jsonb) r`, [body()])).r;
    ok("เปิดซ้ำจากงานเดิมไม่ได้", again?.ok !== true, JSON.stringify(again));

    /* ── 3. ใบงาน: ใครตั้งได้ ใครแก้ได้ ── */
    console.log("\n— ใบงานในโปรเจค —");
    const addTask = (role, name, whos, extra = "") => one(role, `insert into public.project_tasks
      (project_id, name, phase, idx, whos, status, pct, start_on, due${extra ? ", " + extra.split("=")[0] : ""})
      values ($1::uuid, $2, 0, $3, $4::text[], 'todo', 0, current_date, current_date + 7${extra ? ", " + extra.split("=")[1] : ""})
      returning id, name, status`, [prj.id, name, Math.floor(Math.random() * 1000), whos]);

    const tStaff = await addTask("staff", "ใบงานที่พนักงานตั้งเอง", [EMP.staff]);
    ok("พนักงานตั้งใบงานเองไม่ได้", Boolean(tStaff.err), tStaff.err ?? "ตั้งได้");

    const t1 = await addTask("pm", "งานของพนักงานทดสอบ", [EMP.staff]);
    ok("ฝ่ายโครงการตั้งใบงานได้", !t1.err, t1.err ?? t1.name);
    if (t1.err) throw new Error("__rollback__");

    const tBadOwner = await addTask("pm", "งานมอบให้รหัสที่ไม่มี", ["E-ไม่มีจริง"]);
    ok("มอบงานให้รหัสที่ไม่มีในทะเบียนไม่ได้", Boolean(tBadOwner.err), tBadOwner.err ?? "ตั้งได้");

    /* โปรเจคที่สอง — ไว้ทดสอบการย้ายใบงานข้ามโปรเจคจริง ๆ */
    const made2 = (await one("pm", `select public.pm_project_create($1::jsonb) r`,
      [{ name: "โปรเจคทดสอบใบที่สอง", cus: "ลูกค้าทดสอบ", service: "website", tone: "a", phases: [] }])).r;
    ok("ฝ่ายโครงการตั้งโปรเจคเองได้ (ไม่ผ่านกล่อง)", made2?.ok === true, JSON.stringify(made2));
    const prj2 = await one("pm", `select id from public.projects
      where name = 'โปรเจคทดสอบใบที่สอง' order by created_at desc limit 1`);

    /* พนักงานแก้ช่องต่าง ๆ ของใบงานตัวเอง */
    const tweak = (role, id, setSql) => as(role,
      `update public.project_tasks set ${setSql} where id = $1::uuid returning id`, [id]);
    const blocked = {
      "เปลี่ยนคนรับผิดชอบ": `whos = array['${EMP.other}']::text[], status = 'sent'`,
      "ตั้งผู้ตรวจเอง": `reviewers = array['${EMP.other}']::text[], status = 'sent'`,
      "เลื่อนกำหนดส่ง": `due = current_date + 90, status = 'sent'`,
      "ดันเปอร์เซ็นต์งาน": `pct = 100, status = 'sent'`,
      "ย้ายใบงานไปโปรเจคอื่น": `project_id = $1::uuid, status = 'sent'`,
      "กดงานเสร็จเอง": `status = 'done'`,
      "กดผ่านการตรวจเอง": `status = 'passed'`,
    };
    for (const [name, set] of Object.entries(blocked)) {
      const got = await tweak("staff", t1.id, set.replace("$1::uuid", `'${prj2?.id ?? prj.id}'`));
      ok(`พนักงาน${name}ไม่ได้`, Boolean(got.err), got.err ?? "แก้ได้");
    }
    const sendIt = await tweak("staff", t1.id, `status = 'sent'`);
    ok("พนักงานส่งงานให้ตรวจได้", !sendIt.err, sendIt.err ?? "ส่งแล้ว");

    const otherTouch = await tweak("other", t1.id, `status = 'sent'`);
    ok("พนักงานคนอื่นแตะใบงานนี้ไม่ได้", Boolean(otherTouch.err) || otherTouch.length === 0,
       otherTouch.err ?? `แก้ได้ ${otherTouch.length} แถว`);

    /* ── 4. การตรวจงาน ── */
    console.log("\n— การตรวจงาน —");
    const selfPass = (await one("staff", `select public.task_review($1::uuid, true, 'ผ่านเองเลย') r`, [t1.id])).r;
    ok("เจ้าของงานกดผ่านงานตัวเองไม่ได้", selfPass?.ok !== true, JSON.stringify(selfPass));
    const byOther = (await one("other", `select public.task_review($1::uuid, true, 'ผ่านให้เพื่อน') r`, [t1.id])).r;
    ok("เพื่อนร่วมงานที่ไม่ใช่ผู้ตรวจกดผ่านไม่ได้", byOther?.ok !== true, JSON.stringify(byOther));
    const byPm = (await one("pm", `select public.task_review($1::uuid, true, 'ตรวจแล้ว') r`, [t1.id])).r;
    ok("ฝ่ายโครงการตรวจผ่านได้ (ไม่มีผู้ตรวจที่นับได้)", byPm?.ok === true, JSON.stringify(byPm));

    /* ใบงานที่ตั้งผู้ตรวจไว้ ต้องให้ผู้ตรวจคนนั้นเท่านั้นกดผ่าน */
    const t2 = await addTask("pm", "งานที่มีผู้ตรวจ", [EMP.staff]);
    await as("pm", `update public.project_tasks set reviewers = array['${EMP.other}']::text[]
      where id = $1::uuid`, [t2.id]);
    await tweak("staff", t2.id, `status = 'sent'`);
    const pmPass2 = (await one("pm", `select public.task_review($1::uuid, true, 'ผ่าน') r`, [t2.id])).r;
    ok("ตั้งผู้ตรวจไว้แล้ว ฝ่ายโครงการกดผ่านแทนไม่ได้",
       pmPass2?.ok !== true && pmPass2?.reason === "not_reviewer", JSON.stringify(pmPass2));
    const revPass = (await one("other", `select public.task_review($1::uuid, true, 'ตรวจแล้วผ่าน') r`, [t2.id])).r;
    ok("ผู้ตรวจที่ตั้งไว้กดผ่านได้", revPass?.ok === true, JSON.stringify(revPass));

    /* ── 5. ลำดับงาน ── */
    console.log("\n— ลำดับงานและการปิดงาน —");
    const t3 = await addTask("pm", "งานก่อนหน้า", [EMP.staff]);
    const t4 = await addTask("pm", "งานที่ต้องรอ", [EMP.staff]);
    await as("pm", `update public.project_tasks set after_names = array['งานก่อนหน้า']::text[]
      where id = $1::uuid`, [t4.id]);
    const early = await tweak("staff", t4.id, `status = 'sent'`);
    ok("งานที่ยังรองานก่อนหน้า ส่งไม่ได้", Boolean(early.err), early.err ?? "ส่งได้");

    const closeEarly = await as("pm", `update public.projects set status = 'done' where id = $1::uuid`, [prj.id]);
    ok("ยังมีงานค้าง ปิดโปรเจคไม่ได้", Boolean(closeEarly.err), closeEarly.err ?? "ปิดได้");
    const cancelNoWhy = await as("pm", `update public.projects set status = 'cancelled' where id = $1::uuid`, [prj.id]);
    ok("ยกเลิกโปรเจคโดยไม่บอกเหตุผลไม่ได้", Boolean(cancelNoWhy.err), cancelNoWhy.err ?? "ยกเลิกได้");

    /* ── 6. ช่องที่ต้องล็อกถาวร ── */
    console.log("\n— ช่องที่ล็อกไว้ —");
    const locks = {
      "เลขที่โปรเจค": `pj = 'PJ-ปลอม'`,
      "เจ้าของค่าคอม (pm_id)": `pm_id = '${eid(R.other)}'`,
      "ดีลที่ผูกไว้": `deal_id = null`,
      "ใบแจ้งหนี้ที่ผูกไว้": `invoice_id = null`,
    };
    for (const [name, set] of Object.entries(locks)) {
      const got = await as("pm", `update public.projects set ${set} where id = $1::uuid returning id`, [prj.id]);
      ok(`แก้${name}ไม่ได้`, Boolean(got.err) || got.length === 0, got.err ?? "แก้ได้");
    }
    const capTouch = await as("pm", `update public.projects set work_cap = 1 where id = $1::uuid returning id`, [prj.id]);
    ok("แก้เพดานงานจากการยกเลิกดีลไม่ได้", Boolean(capTouch.err), capTouch.err ?? "แก้ได้");

    const delPrj = await as("pm", `delete from public.projects where id = $1::uuid returning id`, [prj.id]);
    ok("ลบโปรเจคทิ้งไม่ได้", Boolean(delPrj.err) || delPrj.length === 0,
       delPrj.err ?? `ลบได้ ${delPrj.length} แถว`);

    /* ── 7. ใครเห็นโปรเจคบ้าง ── */
    console.log("\n— ใครเห็นโปรเจคบ้าง —");
    const seeStaff = await as("staff", `select count(*) n from public.projects where id = $1::uuid`, [prj.id]);
    ok("พนักงานที่มีงานในโปรเจค เห็นโปรเจคของตัวเอง",
       !seeStaff.err && Number(seeStaff[0].n) === 1, seeStaff.err ?? `เห็น ${seeStaff[0]?.n}`);
    const seeOther = await as("other", `select count(*) n from public.projects where id = $1::uuid`, [prj.id]);
    ok("พนักงานที่ไม่มีงานในโปรเจค มองไม่เห็น",
       Boolean(seeOther.err) || Number(seeOther[0].n) === 0, seeOther.err ?? `เห็น ${seeOther[0]?.n}`);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (!String(e.message).includes("__rollback__")) {
    console.error("พัง:", e.message);
    bad += 1;
  }
}
await sql.end();
console.log(bad === 0 ? "\nครบทุกข้อ (ถอยคืนธุรกรรมแล้ว)" : `\nไม่ผ่าน ${bad} ข้อ (ถอยคืนธุรกรรมแล้ว)`);
process.exit(bad === 0 ? 0 : 1);
