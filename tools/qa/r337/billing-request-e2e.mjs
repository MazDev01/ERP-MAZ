#!/usr/bin/env node
/*
 * คำขอวางบิล — ฝ่ายโครงการแจ้ง ฝ่ายบัญชีออกเอกสาร (รอบที่ 337)
 *
 *   node --env-file=.env.local tools/qa/r337/billing-request-e2e.mjs
 *   BR_PRELOAD=supabase/migrations/xxxx.sql node --env-file=.env.local tools/qa/r337/billing-request-e2e.mjs
 *
 * เส้นนี้ยังไม่เคยไล่ — เป็นจุดที่ "งานเสร็จแล้วแต่ยังไม่ได้วางบิล" ไปจบ
 * ถ้าคำขอถูกปิดโดยไม่มีเอกสารจริง งานนั้นจะหายจากรายการของฝ่ายบัญชี
 * แปลว่าบริษัทไม่ได้เก็บเงินงานนั้น และไม่มีใครรู้
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

const ROLES = ["pm", "acc", "sales", "staff"];
const uid = (i) => `00000000-0000-4000-8000-${String(937000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(937000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

try {
  await sql.begin(async (tx) => {
    if (process.env.BR_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.BR_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.BR_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-br-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZB${i}', 'ทดสอบ', '${ROLES[i]}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-br-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 4 บทบาท", true, ROLES.join(" "));

    /* ด่านของรอบนี้ลงแล้วหรือยัง — ดูจากตัวฟังก์ชัน ไม่ใช่จากว่ามี PRELOAD ไหม */
    const [fn] = await tx.unsafe(`select pg_get_functiondef(p.oid) d from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'billing_request_closed'`);
    const fixed = /request_acc_only/.test(fn?.d ?? "");
    console.log(fixed ? "(ด่านของรอบที่ 337 อยู่บนฐานแล้ว)" : "(ยังไม่มีด่านของรอบที่ 337 บนฐาน)");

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

    /* ── ตั้งลูกค้าและโปรเจคให้มีของจริงให้แจ้งวางบิล ── */
    const cust = await one("sales", `insert into public.customers
      (name, contact, phone, buyer_type, status, owner_id, created_by)
      values ('บริษัททดสอบวางบิล จำกัด', 'คุณทดสอบ', '080-000-0088', 'juristic', 'รอนัดหมาย', $1::uuid, $1::uuid)
      returning id`, [eid(R.sales)]);
    ok("เปิดลูกค้าได้", !cust.err, cust.err ?? "เปิดแล้ว");
    if (cust.err) throw new Error("__rollback__");

    const made = (await one("pm", `select public.pm_project_create($1::jsonb) r`,
      [{ name: "โปรเจคทดสอบวางบิล", cus: "บริษัททดสอบวางบิล จำกัด", service: "website", tone: "a", phases: [] }])).r;
    ok("ฝ่ายโครงการตั้งโปรเจคได้", made?.ok === true, JSON.stringify(made));
    if (made?.ok !== true) throw new Error("__rollback__");
    await as("pm", `update public.projects set customer_id = $1::uuid where id = $2::uuid`, [cust.id, made.id]);

    /* ── 1. ใครแจ้งวางบิลได้ ── */
    console.log("\n— ใครแจ้งวางบิลได้ —");
    for (const role of ["staff", "sales", "acc"]) {
      const got = (await one(role, `select public.billing_request_add($1, 'invoice', 'ขอวางบิลงวดแรก') r`, [made.pj])).r;
      ok(`${role.padEnd(6)} แจ้งวางบิลไม่ได้`, got?.ok !== true, JSON.stringify(got));
    }
    const noNote = (await one("pm", `select public.billing_request_add($1, 'invoice', '   ') r`, [made.pj])).r;
    ok("แจ้งวางบิลโดยไม่บอกรายละเอียดไม่ได้", noNote?.reason === "need_note", JSON.stringify(noNote));
    const badKind = (await one("pm", `select public.billing_request_add($1, 'receipt', 'ขอวางบิล') r`, [made.pj])).r;
    ok("ประเภทเอกสารนอกรายการไม่ได้", noNote?.ok !== true && badKind?.reason === "bad_kind", JSON.stringify(badKind));
    const noPj = (await one("pm", `select public.billing_request_add('PJ-ไม่มีจริง', 'invoice', 'ขอวางบิล') r`)).r;
    ok("อ้างโปรเจคที่ไม่มี แจ้งไม่ได้", noPj?.reason === "no_project", JSON.stringify(noPj));

    const br = (await one("pm", `select public.billing_request_add($1, 'invoice', 'ขอวางบิลงวดแรก') r`, [made.pj])).r;
    ok("ฝ่ายโครงการแจ้งวางบิลได้", br?.ok === true, JSON.stringify(br));
    if (br?.ok !== true) throw new Error("__rollback__");
    const dup = (await one("pm", `select public.billing_request_add($1, 'invoice', 'ขอวางบิลซ้ำ') r`, [made.pj])).r;
    ok("คำขอเดิมยังเปิดอยู่ แจ้งซ้ำไม่ได้", dup?.reason === "already_open", JSON.stringify(dup));

    /* ── 2. ใครปิดคำขอได้ ── */
    console.log("\n— ใครปิดคำขอได้ —");
    for (const role of ["pm", "sales", "staff"]) {
      const got = (await one(role, `select public.billing_request_done($1, 'INV-ปลอม') r`, [br.no])).r;
      ok(`${role.padEnd(6)} กดว่าออกเอกสารแล้วไม่ได้ (ผ่านฟังก์ชัน)`, got?.ok !== true, JSON.stringify(got));
    }
    const noDoc = (await one("acc", `select public.billing_request_done($1, '  ') r`, [br.no])).r;
    ok("บัญชีปิดคำขอโดยไม่ใส่เลขเอกสารไม่ได้", noDoc?.reason === "need_doc", JSON.stringify(noDoc));

    /* ── 3. ปิดคำขอโดยยิงเข้าตารางตรง ๆ (ไม่ผ่านฟังก์ชัน) ── */
    console.log("\n— ยิงเข้าตารางตรง ๆ ไม่ผ่านฟังก์ชัน —");
    const direct = async (role, set) => as(role,
      `update public.billing_requests set ${set} where no = $1 returning status, doc_no, closed_by`, [br.no]);

    const pmClose = await direct("pm", `status = 'done', doc_no = 'INV-ไม่มีจริง', closed_by = 'ทดสอบ acc', closed_at = now()`);
    ok(fixed ? "คนแจ้งเองกดปิดว่า \"ออกเอกสารแล้ว\" ไม่ได้"
             : "(ก่อนแก้) คนแจ้งเองกดปิดว่า \"ออกเอกสารแล้ว\" ได้",
       fixed ? Boolean(pmClose.err) || pmClose.length === 0 : !pmClose.err && pmClose.length === 1,
       pmClose.err ?? `ปิดได้ · สถานะ ${pmClose[0]?.status} เลขเอกสาร ${pmClose[0]?.doc_no} ปิดโดย ${pmClose[0]?.closed_by}`);

    const stillOpen = await one("acc", `select status, doc_no from public.billing_requests where no = $1`, [br.no]);
    ok(fixed ? "คำขอยังเปิดอยู่ให้ฝ่ายบัญชีเห็น" : "(ก่อนแก้) คำขอหลุดจากรายการของฝ่ายบัญชี",
       fixed ? stillOpen?.status === "open" : stillOpen?.status === "done",
       `${stillOpen?.status} ${stillOpen?.doc_no ?? ""}`);
    if (!fixed) {
      /* ของเดิมคำขอปิดไปแล้ว ขั้นต่อ ๆ ไปจึงไม่มีอะไรให้ทดสอบ */
      console.log("  (ของเดิมคำขอถูกปิดไปแล้ว ข้ามขั้นที่เหลือ)");
      throw new Error("__rollback__");
    }

    const outsider = await direct("staff", `status = 'cancelled', why = 'ไม่เอาแล้ว'`);
    ok("คนนอกแตะคำขอไม่ได้", Boolean(outsider.err) || outsider.length === 0,
       outsider.err ?? `แก้ได้ ${outsider.length} แถว`);

    const moveProject = await direct("pm", `project_id = null`);
    ok("ย้ายคำขอออกจากโปรเจคไม่ได้", Boolean(moveProject.err) || moveProject.length === 0,
       moveProject.err ?? "ย้ายได้");

    /* ── 4. ทางที่ถูกต้อง ── */
    console.log("\n— ทางที่ถูกต้อง —");
    const cancelNoWhy = (await one("pm", `select public.billing_request_cancel($1, '') r`, [br.no])).r;
    ok("ยกเลิกคำขอโดยไม่บอกเหตุผลไม่ได้", cancelNoWhy?.reason === "need_why", JSON.stringify(cancelNoWhy));
    const accDone = (await one("acc", `select public.billing_request_done($1, 'INV69-120099') r`, [br.no])).r;
    ok("ฝ่ายบัญชีปิดคำขอพร้อมเลขเอกสารได้", accDone?.ok === true, JSON.stringify(accDone));
    const reClose = (await one("acc", `select public.billing_request_done($1, 'INV69-120100') r`, [br.no])).r;
    ok("คำขอที่ปิดแล้ว ปิดซ้ำไม่ได้", reClose?.reason === "not_open", JSON.stringify(reClose));
    const reopen = await direct("acc", `status = 'open', doc_no = ''`);
    ok("เปิดคำขอที่ปิดแล้วกลับมาไม่ได้", Boolean(reopen.err) || reopen.length === 0,
       reopen.err ?? "เปิดกลับได้");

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
