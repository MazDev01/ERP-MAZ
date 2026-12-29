#!/usr/bin/env node
/*
 * ชุดทดสอบ "กุญแจสาธารณะต้องเปิดอะไรไม่ได้" (รอบที่ 273)
 *
 *   node tools/grants-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: สำรวจรอบที่ 271 พบว่า Postgres ให้ EXECUTE กับ PUBLIC เป็นค่าปริยาย
 * ทำให้คนที่ยังไม่ล็อกอินยิง /rest/v1/rpc/commission_base ได้ตรง ๆ
 * แล้วได้ยอดเงินรับทั้งบริษัทกลับมา ชุดนี้กันไม่ให้เรื่องเดิมกลับมาอีก
 *
 * หกชุด
 *   1. ฟังก์ชันที่ anon เรียกได้ ต้องอยู่ใน tools/ci/anon-allowlist.json เท่านั้น
 *   2. anon ต้องไม่มีสิทธิ์อะไรเลยกับตารางและลำดับเลขในสคีมา public
 *   3. ค่าปริยายของของใหม่ (pg_default_acl) ต้องไม่เปิดให้ PUBLIC/anon
 *      และต้องเปิดให้ authenticated — ฟังก์ชันใหม่จึงใช้งานได้โดยไม่ต้องจำ GRANT
 *   4. ฟังก์ชันที่ไม่ใช่ trigger ทุกตัวต้องมีสิทธิ์ให้ authenticated
 *   5. ลองจริงด้วยบทบาท anon — ฟังก์ชันที่เคยรั่วต้องถูกกันด้วย 42501
 *   6. ลองจริงด้วยบทบาท staff — ต้องไม่ได้ข้อมูลเงินของทั้งบริษัทหรือของคนอื่น
 *
 * ไม่เขียนอะไรค้างไว้ — ทุกอย่างอยู่ในธุรกรรมเดียวที่ถอยคืนตอนจบ
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ALLOW_FILE = path.join(HERE, "ci", "anon-allowlist.json");

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
const allow = JSON.parse(fs.readFileSync(ALLOW_FILE, "utf8"));
const ALLOW = new Set((allow.functions ?? []).map((f) => f.name));
const ALLOW_TABLES = new Set(allow.tables ?? []);

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const say = (s) => console.log(s);
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  say(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${detail ? "  " + detail : ""}`);
  return ok;
};

/* เรียกคำสั่งในบทบาทที่กำหนด ถ้าพังให้ savepoint ถอยเอง ธุรกรรมจะได้ไม่ค้าง */
async function asRole(tx, role, userId, stmt) {
  let out;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role ${role}`);
      if (userId) await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      out = { ok: true, v: r[0] ? Object.values(r[0])[0] : null, n: r.length };
      await sp.unsafe(`reset role`);
    });
  } catch (e) {
    out = { ok: false, code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 80) };
  }
  return out;
}

try {
  /* ── ชุดที่ 1: ฟังก์ชันที่ anon เรียกได้ ── */
  say("── ชุดที่ 1: ฟังก์ชันที่กุญแจสาธารณะเรียกได้ ──");
  const anonFns = await sql`
    select p.proname, p.oid::regprocedure::text sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and has_function_privilege('anon', p.oid, 'execute')
     order by p.proname`;
  const extra = anonFns.filter((f) => !ALLOW.has(f.proname));
  check(
    `anon เรียกได้ ${anonFns.length} ตัว · อยู่ในรายการอนุญาต ${anonFns.length - extra.length} ตัว`,
    extra.length === 0,
    extra.length ? `เกินมา: ${extra.map((f) => f.sig).join(", ").slice(0, 400)}` : "",
  );
  const missing = [...ALLOW].filter((n) => !anonFns.some((f) => f.proname === n));
  check("ทุกชื่อในรายการอนุญาตมีสิทธิ์จริง", missing.length === 0, missing.length ? `ยังไม่ได้ให้สิทธิ์: ${missing.join(", ")}` : "");

  /* ── ชุดที่ 2: ตารางและลำดับเลข ── */
  say("\n── ชุดที่ 2: สิทธิ์ของ anon ที่ตารางและลำดับเลข ──");
  const anonTables = await sql`
    select table_name, string_agg(distinct privilege_type, ',' order by privilege_type) p
      from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon'
     group by table_name order by table_name`;
  const badTables = anonTables.filter((t) => !ALLOW_TABLES.has(t.table_name));
  check(
    `anon ไม่มีสิทธิ์ที่ตารางใดเลย (เจอ ${badTables.length} ตาราง)`,
    badTables.length === 0,
    badTables.length ? badTables.slice(0, 12).map((t) => `${t.table_name}:${t.p}`).join(" · ") : "",
  );
  const anonSeq = await sql`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'S'
       and (has_sequence_privilege('anon', c.oid, 'usage') or has_sequence_privilege('anon', c.oid, 'select'))`;
  check(`anon ไม่มีสิทธิ์ที่ลำดับเลข (เจอ ${anonSeq.length})`, anonSeq.length === 0,
    anonSeq.map((x) => x.relname).join(", "));

  /* ── ชุดที่ 3: ค่าปริยายของของใหม่ ── */
  say("\n── ชุดที่ 3: ค่าปริยายของของที่จะสร้างใหม่ (pg_default_acl) ──");
  /*
   * ดูเฉพาะค่าปริยายของบทบาทที่สร้างของในสคีมานี้ (postgres)
   * แถวของ supabase_admin เป็นค่าตั้งต้นที่ Supabase ใส่มาเอง แก้ไม่ได้
   * และไม่มีผล เพราะบทบาทนั้นไม่ได้สร้างอะไรในสคีมา public — พิมพ์ไว้ให้เห็นเฉย ๆ
   *
   * ต้องมีสองชั้น: แถวระดับ "ทุกสคีมา" เป็นฐานที่ลบ PUBLIC ออกได้จริง
   * ส่วนแถวของสคีมา public เป็นตัวทับว่าใครได้สิทธิ์เพิ่ม
   * มีแต่แถวของสคีมาอย่างเดียวไม่พอ — ของใหม่จะยังได้ =X (PUBLIC) ติดมา
   */
  const acl = await sql`
    select d.defaclobjtype t, pg_get_userbyid(d.defaclrole) owner,
           coalesce(n.nspname, '(ทุกสคีมา)') sch,
           array_to_string(d.defaclacl, ' ') a
      from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
     where n.nspname = 'public' or d.defaclnamespace = 0`;
  const mine = acl.filter((x) => x.owner === "postgres");
  for (const x of acl.filter((x) => x.owner !== "postgres"))
    say(`       (ข้าม) ค่าปริยายของบทบาท ${x.owner} สคีมา ${x.sch} ชนิด ${x.t}: ${x.a.slice(0, 80)}`);
  const pick = (t, sch) => mine.filter((x) => x.t === t && x.sch === sch).map((x) => x.a).join(" ");
  const fnAll = pick("f", "(ทุกสคีมา)");
  const fnPub = pick("f", "public");
  check("มีค่าปริยายของฟังก์ชันระดับทุกสคีมา (ชั้นที่ลบ PUBLIC ได้จริง)", fnAll.length > 0, fnAll.slice(0, 120));
  check("ค่าปริยายระดับทุกสคีมาไม่เปิดให้ PUBLIC", !/(^| )=X/.test(fnAll), fnAll.slice(0, 120));
  check("ค่าปริยายระดับทุกสคีมาไม่เปิดให้ anon", !/anon=X/.test(fnAll), fnAll.slice(0, 120));
  check("ค่าปริยายของฟังก์ชันในสคีมา public มีตั้งไว้", fnPub.length > 0, fnPub.slice(0, 120));
  check("ค่าปริยายในสคีมา public ไม่เปิดให้ PUBLIC", !/(^| )=X/.test(fnPub), fnPub.slice(0, 120));
  check("ค่าปริยายในสคีมา public ไม่เปิดให้ anon", !/anon=X/.test(fnPub), fnPub.slice(0, 120));
  check("ค่าปริยายในสคีมา public เปิดให้ authenticated", /authenticated=X/.test(fnPub), fnPub.slice(0, 120));
  const tbPub = pick("r", "public");
  check("ค่าปริยายของตารางไม่เปิดให้ anon", !/anon=/.test(tbPub), tbPub.slice(0, 120) || "(ไม่ได้ตั้ง = ไม่ให้ใครเลย)");

  /* ── ชุดที่ 4: ฟังก์ชันที่ authenticated ต้องเรียกได้ ── */
  say("\n── ชุดที่ 4: ฟังก์ชันที่ไม่ใช่ trigger ต้องให้สิทธิ์ authenticated ──");
  /*
   * ยกเว้นตั้งใจ (รอบ 274): ฟังก์ชันด่านความปลอดภัยที่เรียกจากเซิร์ฟเวอร์ด้วยกุญแจลับเท่านั้น
   * ถ้าเปิดให้ authenticated เรียกได้ คนที่ล็อกอินแล้วจะเดินตัวนับโควตา
   * ปลดล็อกบัญชี หรือเปิดเอกสารรีวิวของลูกค้าคนอื่นได้เอง
   */
  const SERVER_ONLY = [
    "login_gate(text,text)",
    "rate_hit(text,text,integer,integer)",
    "register_login_failure(text,text)",
    /* รอบ 275 เพิ่มที่มาของคำขอเข้าไป เพื่อล้างประวัติเฉพาะที่มาที่เข้าสำเร็จ */
    "register_login_success(uuid,text)",
    "review_open(text,text,text)",
    "review_pass_hash(text,text)",
    /* รอบ 275 — ด่านของทุกเส้นทางที่ลูกค้าเขียนได้ เรียกผ่านฟังก์ชัน security definer เท่านั้น */
    "review_live(text,text)",
    "review_pass_ok(text,text,text)",
    "review_try_fail(text,text)",
    "review_try_state(text,text)",
    /* รอบ 276 — คำตอบบอกได้ว่าชื่อนี้มีบัญชีจริง เส้นทางล็อกอินเรียกด้วยกุญแจของระบบ (R4-04) */
    "account_lock_state(text)",
    /*
     * รอบ 277 — ของภายในที่รอบ 273 แจกสิทธิ์คืนไปโดยไม่ตั้งใจ (แจกเหมารวมทุกฟังก์ชัน)
     * ปิดคืนแล้วใน migration รอบ 277 รายชื่อสองที่ต้องตรงกัน
     */
    "void_pay_approval(text,text,text)",
    "week_rows(date)",
    "check_payrun(text,jsonb)",
    "next_doc_no(text)",
    "next_month_no(text,text,integer)",
    "next_sales_no(text,text)",
    "next_quotation_no()",
    /* รอบ 470 — ออกเลขใบเสร็จตามเดือนของวันที่ออกใบ (ACC-P07) ยังเป็นฟังก์ชันฝั่งเซิร์ฟเวอร์ */
    "next_receipt_no(date)",
    "next_lead_code()",
    "leave_balance(uuid,text,integer)",
    "worked_days_of(uuid,date,date)",
    "name_of_user(uuid)",
    "punch_claim(uuid,date,text)",
    "punch_due(timestamp with time zone)",
    "punch_tick()",
    "punch_sent_sweep()",
    "task_overdue()",
    "task_due_done(uuid[])",
    "task_due_tick()",
    "push_fire(uuid,text,text)",
    "push_retry()",  /* push_queue_drop เป็นฟังก์ชันทริกเกอร์ ชุดตรวจข้ามทริกเกอร์อยู่แล้ว */
    "push_done(uuid,text)",
    "push_drop(uuid)",
    /* รอบที่ 281 — ตัวช่วยเทียบชื่อผู้ตรวจงาน ใช้ภายใน task_review เท่านั้น */
    "task_who_key(text)",
    /* รอบที่ 283 — ทะเบียนผู้ใช้สำหรับงานสำรอง เรียกได้เฉพาะบัญชี backup_reader */
    "backup_auth_users()",
    /* รอบที่ 300 — ของภายในของสิทธิ์วันลา (ไม่มีด่านกันดูของคนอื่น) และงานตั้งเวลาวันหยุดปีหน้า */
    "leave_quota_base(uuid,text,integer)",
    "leave_carried(uuid,text,integer)",
    "holiday_year_tick()",
    /* รอบที่ 301 — ของภายในของการปิดรอบจ่าย (payroll_rows คืนเงินเดือนทั้งกลุ่ม) */
    "absent_ok(jsonb)",
    "payroll_drift(jsonb,jsonb)",
    "payroll_rows(text,text,jsonb)",
    /* รอบที่ 301 — ฐานค่าคอมที่ไม่ตรวจสิทธิ์ ใช้ภายใน commission_base/build/decide */
    "commission_base_all(text)",
    "commission_signer(uuid)",
    /* รอบที่ 302 — ของภายในของ payroll_lines ไม่มีด่านกันดูของคนอื่น */
    "leave_over_in(date,date)",
    /* รอบที่ 305 — คำตอบบอกได้ว่าชื่อนี้มีบัญชีจริง /api/login เรียกด้วยกุญแจของระบบ */
    "login_account(text)",
    /*
     * รอบที่ 386 — คิวเซลฟี่กันโกง OT ที่เรียกจากเซิร์ฟเวอร์เท่านั้น (pg_cron + service_role)
     * ไม่มีด่านตรวจเจ้าของในตัว ถ้าเปิดให้ authenticated จะยัดคิว/ทำคิวคนอื่นเป็น "พลาด"/
     * อ่าน employee_id คิวค้างทั้งองค์กรได้ (ตัวเรียกภายในรันในสิทธิ์เจ้าของ ไม่พึ่ง grant นี้)
     */
    "ot_selfie_tick()",
    "ot_selfie_plan(uuid)",
    "ot_adjust_prompt(uuid)",
    "ot_selfie_claim(uuid)",
    "ot_selfie_due(timestamp with time zone)",
    "ot_selfie_miss_sweep(timestamp with time zone)",
  ];
  const noAuthAll = await sql`
    select p.oid::regprocedure::text sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype <> 'trigger'::regtype
       and not has_function_privilege('authenticated', p.oid, 'execute')
     order by 1`;
  const noAuth = noAuthAll.filter((x) => !SERVER_ONLY.includes(x.sig));
  const revoked = noAuthAll.filter((x) => SERVER_ONLY.includes(x.sig)).map((x) => x.sig);
  check(`ฟังก์ชันที่คนล็อกอินแล้วเรียกไม่ได้ ${noAuth.length} ตัว`, noAuth.length === 0,
    noAuth.slice(0, 10).map((x) => x.sig).join(", "));
  check(`ด่านความปลอดภัยถูกปิดจาก authenticated ครบ ${revoked.length}/${SERVER_ONLY.length} ตัว`,
    revoked.length === SERVER_ONLY.length,
    SERVER_ONLY.filter((x) => !revoked.includes(x)).join(", ") || "ปิดครบ");

  await sql.begin(async (tx) => {
    /* ── ชุดที่ 5: ลองจริงด้วยบทบาท anon ── */
    say("\n── ชุดที่ 5: ลองเรียกจริงในบทบาท anon (คนที่ยังไม่ล็อกอิน) ──");
    const PROBE = [
      ["commission_base", `select count(*) c from public.commission_base('2026-11')`],
      ["setting_notices", `select count(*) c from public.setting_notices(30)`],
      ["deal_paid", `select public.deal_paid('00000000-0000-4000-9000-000000000001') c`],
      ["leave_quota", `select public.leave_quota('00000000-0000-4000-9000-000000000008','ลากิจ',2569) c`],
      ["sees_money", `select public.sees_money() c`],
      ["may_file", `select public.may_file('leave','00000000-0000-4000-9000-000000000008') c`],
      ["has_role", `select public.has_role('hr') c`],
      ["invoice_outstanding", `select public.invoice_outstanding('00000000-0000-4000-9000-000000000001') c`],
      ["quotation_grand", `select public.quotation_grand('00000000-0000-4000-9000-000000000001') c`],
      ["gps_acc_max", `select public.gps_acc_max() c`],
    ];
    for (const [name, q] of PROBE) {
      const r = await asRole(tx, "anon", null, q);
      check(`anon เรียก ${name.padEnd(20)}`, !r.ok && r.code === "42501",
        r.ok ? `← เรียกได้ และได้ค่า ${JSON.stringify(r.v)}` : `ถูกกัน ${r.code}`);
    }
    const tbl = await asRole(tx, "anon", null, `select count(*) c from public.employees`);
    check("anon อ่านตาราง employees", !tbl.ok && tbl.code === "42501",
      tbl.ok ? `← อ่านได้ ${tbl.v} แถว` : `ถูกกัน ${tbl.code}`);

    /* ── ชุดที่ 6: staff ต้องไม่ได้ข้อมูลของคนอื่น ── */
    say("\n── ชุดที่ 6: พนักงานทั่วไปต้องไม่เห็นเงินของทั้งบริษัทหรือสิทธิ์ลาของคนอื่น ──");
    const staff = (await tx`select a.user_id, a.username from public.user_accounts a
        where a.status='active' and a.roles = array['staff'] order by a.username limit 1`)[0];
    const gm = (await tx`select a.user_id from public.user_accounts a
        where a.status='active' and 'gm' = any(a.roles) limit 1`)[0];
    if (!staff || !gm) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี staff หรือ gm ให้ทดสอบ");
    const other = (await tx`select e.id from public.employees e
        join public.user_accounts a on a.employee_id = e.id
       where e.status='active' and a.user_id <> ${staff.user_id} limit 1`)[0];

    const s1 = await asRole(tx, "authenticated", staff.user_id, `select count(*) c from public.commission_base('2026-11')`);
    check("staff เรียก commission_base ได้ 0 แถว", s1.ok && Number(s1.v) === 0, JSON.stringify(s1));
    const g1 = await asRole(tx, "authenticated", gm.user_id, `select count(*) c from public.commission_base('2026-11')`);
    check("gm ยังเรียก commission_base ได้ (ไม่พังของเดิม)", g1.ok, JSON.stringify(g1));

    const s2 = await asRole(tx, "authenticated", staff.user_id,
      `select public.leave_quota('${other.id}','ลากิจ',2569) c`);
    check("staff ถามสิทธิ์ลาของคนอื่นได้ค่าว่าง", s2.ok && s2.v === null, JSON.stringify(s2));
    const s3 = await asRole(tx, "authenticated", staff.user_id, `select public.leave_quota(public.my_employee_id(),'ลากิจ',2569) c`);
    check("staff ยังถามสิทธิ์ลาของตัวเองได้", s3.ok && s3.v !== null, JSON.stringify(s3));

    const s4 = await asRole(tx, "authenticated", staff.user_id, `select public.sees_money() c`);
    check("staff เรียก sees_money ได้ปกติ", s4.ok, JSON.stringify(s4));

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") {
    failed += 1;
    say(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.code ?? ""} ${e.message}`);
  }
} finally {
  await sql.end();
}

say("");
say(failed === 0 ? "ผลรวม: ผ่านทั้งหมด" : `ผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
