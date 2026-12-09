#!/usr/bin/env node
/*
 * ชุดทดสอบ "ใครมีสิทธิ์ตัดสินใบ" (รอบที่ 273)
 *
 *   node tools/decide-rights-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: สำรวจรอบที่ 271 พบว่า decide_request และ undo_decision เขียนว่า
 *     if not (v_route = any (v_roles) or 'hr' = any (v_roles))
 * ทำให้บทบาท hr ตัดสินและถอนใบของทุกคนทุกประเภทได้ ทั้งที่ใบไม่ได้ประทับถึง hr
 * เจ้าของระบบสั่งถอดสิทธิ์นั้นออก (8 ธ.ค. 2569) ชุดนี้กันไม่ให้กลับมา
 *
 * ครบทั้งสามประเภทใบ (ใบลา โอที ใบเบิก) และทั้งสองทาง (ตัดสิน และถอนคำตัดสิน)
 *   - ฝ่ายบุคคลตัดสินใบที่ประทับถึง gm หรือ ceo          → ต้องได้ not_approver
 *   - ฝ่ายบุคคลถอนคำตัดสินที่ gm ตัดสินไปแล้ว            → ต้องได้ not_approver
 *   - ผู้อนุมัติตัวจริงตัดสินและถอน                      → ต้องได้ ok (ของเดิมต้องไม่พัง)
 *   - ฝ่ายบุคคลตัดสินใบที่ประทับถึง hr จริง (ใบของฝึกงาน) → ต้องได้ ok
 *
 * ใบทดสอบสร้างในธุรกรรมเดียวแล้วถอยคืนทั้งหมด ไม่เหลืออะไรในฐานข้อมูล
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
const say = (s) => console.log(s);
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  say(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(62)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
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
/* ผลของ decide_request / undo_decision เป็น jsonb — เอา ok หรือ reason มาเทียบ */
const outcome = (r) => (!r.ok ? `พัง:${r.code}` : r.v?.ok ? "ok" : (r.v?.reason ?? "ไม่รู้"));

try {
  await sql.begin(async (tx) => {
    const who = async (role) => (await tx`select a.user_id, a.username, a.employee_id
        from public.user_accounts a where a.status='active' and ${role} = any(a.roles)
        order by a.username limit 1`)[0];
    const hr = await who("hr");
    const gm = await who("gm");
    const ceo = await who("ceo");
    if (!hr || !gm || !ceo) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี hr/gm/ceo ให้ทดสอบ");

    /* หาคนที่ใบของเขาไปถึงบทบาทที่ต้องการ โดยถามฟังก์ชันสายอนุมัติเอง */
    const pickOwner = async (kind, toRole) => {
      const list = await tx`select a.user_id, a.username, a.employee_id
          from public.user_accounts a join public.employees e on e.id = a.employee_id
         where a.status='active' and e.status='active' and not ('hr' = any(a.roles))
         order by a.username`;
      for (const p of list) {
        const r = await tx.unsafe(`select public.route_of('${kind}','${p.employee_id}') r`);
        if (r[0].r === toRole) return p;
      }
      return null;
    };

    const day = (await tx`select d::date d from public.workdays_in(current_date + 20, current_date + 80) d limit 6`)
      .map((r) => r.d.toISOString().slice(0, 10));

    /* สร้างใบที่ยังรออนุมัติ 1 ใบ แล้วคืนรหัสใบ */
    const makeDoc = async (kind, owner, i) => {
      if (kind === "leave")
        return (await tx.unsafe(`insert into public.leave_requests
            (employee_id,leave_type,from_date,to_date,days,reason,status)
            values ('${owner.employee_id}','ลากิจ','${day[i]}','${day[i]}',1,'ทดสอบสิทธิ์ตัดสิน','pending')
            returning id, approver_role`))[0];
      if (kind === "ot")
        return (await tx.unsafe(`insert into public.ot_requests
            (employee_id,work_date,start_min,end_min,hours,reason,status)
            values ('${owner.employee_id}','${day[i]}',1080,1200,2,'ทดสอบสิทธิ์ตัดสิน','pending')
            returning id, approver_role`))[0];
      const c = (await tx.unsafe(`insert into public.expense_claims (employee_id,month,status)
          values ('${owner.employee_id}', to_char(current_date - make_interval(months => ${i}), 'YYYY-MM'),'draft') returning id`))[0];
      await tx.unsafe(`insert into public.expense_other_rows (claim_id,on_date,kind,amount,note,sort)
          values ('${c.id}','${day[i]}','ค่าเดินทาง',120,'',0)`);
      await tx.unsafe(`update public.expense_claims set status='pending' where id='${c.id}'`);
      return (await tx.unsafe(`select id, approver_role from public.expense_claims where id='${c.id}'`))[0];
    };

    /* ── ฝ่ายบุคคลต้องตัดสินใบที่ไม่ได้ประทับถึงตัวเองไม่ได้ ── */
    say("── ฝ่ายบุคคลกับใบที่ไม่ได้ประทับถึง hr ──");
    let i = 0;
    for (const kind of ["leave", "ot", "expense"]) {
      const owner = await pickOwner(kind, "gm") ?? await pickOwner(kind, "ceo");
      if (!owner) { failed += 1; say(`ไม่ผ่าน ${kind}: หาคนที่ใบไปถึง gm/ceo ไม่เจอ`); continue; }
      const doc = await makeDoc(kind, owner, i);
      i += 1;
      const route = doc.approver_role;
      const real = route === "ceo" ? ceo : gm;

      check(`hr ตัดสิน ${kind} ของ ${owner.username} (ใบถึง ${route})`,
        outcome(await asUser(tx, hr.user_id, `select public.decide_request('${kind}','${doc.id}',true,'อนุมัติ',null) r`)),
        "not_approver");

      check(`${route} ตัดสิน ${kind} ของ ${owner.username}`,
        outcome(await asUser(tx, real.user_id, `select public.decide_request('${kind}','${doc.id}',true,'อนุมัติ',null) r`)),
        "ok");

      check(`hr ถอนคำตัดสิน ${kind} ที่ ${route} ตัดสินแล้ว`,
        outcome(await asUser(tx, hr.user_id, `select public.undo_decision('${kind}','${doc.id}','ขอแก้') r`)),
        "not_approver");

      check(`${route} ถอนคำตัดสิน ${kind} ของตัวเอง`,
        outcome(await asUser(tx, real.user_id, `select public.undo_decision('${kind}','${doc.id}','ขอแก้') r`)),
        "ok");
    }

    /* ── ใบที่ประทับถึง hr จริง ฝ่ายบุคคลต้องยังตัดสินได้ ── */
    say("\n── ใบที่ประทับถึง hr จริง (ของเดิมต้องไม่พัง) ──");
    let toHr = await pickOwner("leave", "hr");
    if (!toHr) {
      /*
       * ฐานข้อมูลนี้ไม่มีตำแหน่งไหนที่ใบลาวิ่งไปถึง hr (ของจริงมีตำแหน่งฝึกงาน)
       * ย้ายสายอนุมัติของแม่บ้านให้ไปถึง hr ชั่วคราว — ทั้งหมดอยู่ในธุรกรรมที่ถอยคืน
       */
      const maid = (await tx`select a.user_id, a.username, a.employee_id
          from public.user_accounts a join public.employees e on e.id = a.employee_id
         where a.status='active' and 'maid' = any(a.roles) limit 1`)[0];
      if (maid) {
        await tx.unsafe(`update public.approval_routes set approver_role='hr'
           where kind='leave' and from_role='maid'`);
        say(`       (ย้ายสายอนุมัติใบลาของแม่บ้านไปถึง hr ชั่วคราว เพื่อพิสูจน์ทางบวก)`);
        toHr = (await tx.unsafe(`select '${maid.user_id}'::uuid user_id, '${maid.username}' username,
            '${maid.employee_id}'::uuid employee_id`))[0];
      }
    }
    if (!toHr) {
      failed += 1;
      say("ไม่ผ่าน หาคนที่ใบลาไปถึง hr ไม่เจอ — ชุดนี้พิสูจน์ไม่ได้");
    } else {
      const doc = await makeDoc("leave", toHr, 5);
      check(`hr ตัดสินใบลาของ ${toHr.username} (ใบถึง ${doc.approver_role})`,
        outcome(await asUser(tx, hr.user_id, `select public.decide_request('leave','${doc.id}',true,'อนุมัติ',null) r`)),
        "ok");
      check(`hr ถอนคำตัดสินใบลาของ ${toHr.username}`,
        outcome(await asUser(tx, hr.user_id, `select public.undo_decision('leave','${doc.id}','ขอแก้') r`)),
        "ok");
    }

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
