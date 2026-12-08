/*
 * ข้อ 1 — สิทธิ์อนุมัติที่ฐานข้อมูล เรียก RPC ตรง ไม่ผ่านหน้าจอ
 * อ่านอย่างเดียว · ธุรกรรมเดียว ถอยคืนทั้งหมด · ทุกช่องทดสอบอยู่ใน savepoint ชั้นเดียว ไม่ซ้อน
 * ใบที่ต้องมีสถานะพิเศษ (ยกเลิกแล้ว / อนุมัติแล้ว) ใช้ใบแยกใบ ไม่ต้องย้อนสถานะ
 */
import { sql, actors, callAs, PAD } from "./lib.mjs";

const rows = [];
const add = (kind, who, what, r, want) => {
  const got = r.did ? "ทำได้" : r.stopped ? "ถูกกัน" : "เทสต์พัง";
  const why = r.did ? "" : r.stopped ? r.reason : `SQLSTATE=${r.code} ${r.msg}`;
  rows.push({ kind, who, what, got, why, want, bad: got !== want });
};

(async () => {
  const A = await actors();
  try {
    await sql.begin(async (tx) => {
      const as = async (n) => {
        await tx.unsafe(`set local role authenticated`);
        await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[n].user_id}","role":"authenticated"}',true)`);
      };
      const sys = () => tx.unsafe(`reset role`);
      /* ห้ามใช้ sql ตัวนอกข้างใน begin — พูลมีคอนเนกชันเดียว จะรอตัวเองค้าง */
      const wd = (await tx`select d::date d from public.workdays_in('2099-05-01','2099-07-31') d`).map((r) => r.d.toISOString().slice(0, 10));

      const mkLeave = async (user, day) => {
        await as(user);
        const [r] = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
          values ('${A[user].employee_id}','ลากิจ','${day}','${day}',1,'สำรวจรอบ 271','pending') returning id,no,approver_role`);
        await sys(); return r;
      };
      const mkOt = async (user, day) => {
        await as(user);
        const [r] = await tx.unsafe(`insert into public.ot_requests (employee_id,work_date,start_min,end_min,hours,reason,status)
          values ('${A[user].employee_id}','${day}',1080,1200,2,'สำรวจรอบ 271','pending') returning id,no,approver_role`);
        await sys(); return r;
      };
      const mkEx = async (user, month, day) => {
        await as(user);
        const [c] = await tx.unsafe(`insert into public.expense_claims (employee_id,month,status) values ('${A[user].employee_id}','${month}','draft') returning id`);
        await tx.unsafe(`insert into public.expense_other_rows (claim_id,on_date,kind,amount) values ('${c.id}','${day}','ค่าเดินทาง',500)`);
        await tx.unsafe(`update public.expense_claims set status='pending' where id='${c.id}'`);
        await sys();
        const [r] = await tx.unsafe(`select id,no,approver_role from public.expense_claims where id='${c.id}'`);
        return r;
      };

      /* ใบของพนักงาน 3 ใบต่อประเภท: ใช้ทดสอบสิทธิ์ / ใบที่ยกเลิกแล้ว / ใบที่อนุมัติแล้ว
         บวกใบของผู้จัดการทั่วไปเอง 1 ใบ ซึ่งสายอนุมัติไปถึงผู้บริหาร */
      const docs = {
        leave: { a: await mkLeave("staff", wd[0]), b: await mkLeave("staff", wd[1]), c: await mkLeave("staff", wd[2]), gm: await mkLeave("gm", wd[3]) },
        ot:    { a: await mkOt("staff", wd[0]),    b: await mkOt("staff", wd[1]),    c: await mkOt("staff", wd[2]),    gm: await mkOt("gm", wd[3]) },
        expense:{ a: await mkEx("staff","2099-05",wd[0]), c: await mkEx("staff","2099-06",wd[1]), gm: await mkEx("gm","2099-05",wd[3]) },
      };
      console.log("ใบทดสอบ (ถอยคืนทั้งหมดตอนจบ)");
      for (const [k, d] of Object.entries(docs))
        console.log(`   ${PAD(k, 8)} ของพนักงาน →${d.a.approver_role}  ของผู้จัดการทั่วไป →${d.gm.approver_role}`);

      const LABEL = { leave: "ใบลา", ot: "ใบโอที", expense: "ใบเบิก" };
      for (const kind of ["leave", "ot", "expense"]) {
        const d = docs[kind];
        const L = LABEL[kind];
        const D = (id, ok, note, hours = "null") => `public.decide_request('${kind}','${id}',${ok},'${note}',${hours})`;
        const routeStaff = d.a.approver_role;
        const approver = routeStaff === "ceo" ? "ceo" : routeStaff === "gm" ? "gm" : routeStaff === "hr" ? "hr" : "ceo";
        const aLabel = `ผู้อนุมัติที่ถูกต้อง (${routeStaff})`;

        /* ก. ข้ามสายอนุมัติ — gm ตัดสินใบที่ประทับถึง ceo (ใบของ gm เอง ซึ่งไปถึง ceo) */
        add(L, "ผู้จัดการทั่วไป (gm)", `อนุมัติใบที่ประทับถึง ${d.gm.approver_role} (ใบของตัวเอง)`,
          await callAs(tx, A.gm.user_id, D(d.gm.id, true, "gm ลองอนุมัติใบที่ถึง ceo")), "ถูกกัน");
        if (routeStaff !== "ceo")
          add(L, "ผู้บริหาร (ceo)", `อนุมัติใบที่ประทับถึง ${routeStaff}`,
            await callAs(tx, A.ceo.user_id, D(d.a.id, true, "ceo ลองอนุมัติใบที่ถึง gm")), "ถูกกัน");
        if (routeStaff !== "gm")
          add(L, "ผู้จัดการทั่วไป (gm)", `อนุมัติใบพนักงานที่ประทับถึง ${routeStaff}`,
            await callAs(tx, A.gm.user_id, D(d.a.id, true, "gm ลองอนุมัติใบที่ถึง ceo")), "ถูกกัน");

        /* ข. คนที่ไม่ใช่ผู้อนุมัติเลย */
        for (const [u, who] of [["staff2", "พนักงาน (staff) คนอื่น"], ["intern", "ฝึกงาน (intern)"],
                                ["pm", "ผู้จัดการโครงการ (pm)"], ["acc", "บัญชี (acc)"],
                                ["ps", "พรีเซล (ps)"], ["maid", "แม่บ้าน (maid)"]])
          add(L, who, "อนุมัติใบของคนอื่น", await callAs(tx, A[u].user_id, D(d.a.id, true, `${u} ลองอนุมัติ`)), "ถูกกัน");
        add(L, "ฝ่ายบุคคล (hr)", `อนุมัติใบที่ประทับถึง ${routeStaff}`,
          await callAs(tx, A.hr.user_id, D(d.a.id, true, "hr ลองอนุมัติ")), "ถูกกัน");

        /* ค. เจ้าของใบอนุมัติใบตัวเอง */
        add(L, "เจ้าของใบ", "อนุมัติใบของตัวเอง",
          await callAs(tx, A.staff.user_id, D(d.a.id, true, "เจ้าของลองอนุมัติ")), "ถูกกัน");

        /* ง. ใบที่ยกเลิกแล้ว (ใบลา/โอทีเท่านั้น ใบเบิกไม่มีสถานะยกเลิก) */
        if (d.b) {
          const table = kind === "leave" ? "leave_requests" : "ot_requests";
          await tx.unsafe(`update public.${table} set status='cancelled', cancelled_at=now() where id='${d.b.id}'`);
          add(L, aLabel, "อนุมัติใบที่ยกเลิกแล้ว",
            await callAs(tx, A[approver].user_id, D(d.b.id, true, "อนุมัติใบที่ยกเลิกแล้ว")), "ถูกกัน");
        }

        /* จ. อนุมัติซ้ำ / ไม่อนุมัติหลังอนุมัติแล้ว — ใช้ใบ c อนุมัติจริงก่อน */
        add(L, aLabel, "อนุมัติครั้งแรก",
          await callAs(tx, A[approver].user_id, D(d.c.id, true, "อนุมัติครั้งแรก")), "ทำได้");
        await as(approver);
        await tx.unsafe(`select ${D(d.c.id, true, "อนุมัติจริงเพื่อทดสอบขั้นถัดไป")}`);
        await sys();
        const [after] = await tx.unsafe(`select status from public.${kind === "leave" ? "leave_requests" : kind === "ot" ? "ot_requests" : "expense_claims"} where id='${d.c.id}'`);
        console.log(`   ${PAD(L, 8)} ใบที่อนุมัติไว้ทดสอบ สถานะ = ${after.status}`);
        add(L, aLabel, "อนุมัติซ้ำอีกครั้ง",
          await callAs(tx, A[approver].user_id, D(d.c.id, true, "อนุมัติซ้ำ")), "ถูกกัน");
        add(L, aLabel, "กลับใจไม่อนุมัติ หลังอนุมัติแล้ว",
          await callAs(tx, A[approver].user_id, D(d.c.id, false, "กลับใจไม่อนุมัติ")), "ถูกกัน");
        add(L, "พนักงาน (staff) คนอื่น", "ยกเลิกการอนุมัติของผู้อนุมัติ",
          await callAs(tx, A.staff2.user_id, `public.undo_decision('${kind}','${d.c.id}','staff ลองถอน')`), "ถูกกัน");
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error(`\nหยุดกลางทาง: SQLSTATE=${e.code || "-"} ${e.message}`);
  }

  console.log(`\n  ${PAD("ใบ", 8)}${PAD("ใครเรียก", 27)}${PAD("ทำอะไร", 44)}${PAD("ผล", 10)}เหตุที่ถูกกัน / รายละเอียด`);
  console.log("─".repeat(140));
  for (const r of rows)
    console.log(`${r.bad ? "! " : "  "}${PAD(r.kind, 8)}${PAD(r.who, 27)}${PAD(r.what, 44)}${PAD(r.got, 10)}${r.why}`);
  const bad = rows.filter((r) => r.bad);
  console.log(`\nรวม ${rows.length} ช่อง · ตามที่ควรเป็น ${rows.length - bad.length} · ต้องดู ${bad.length}`);
  for (const r of bad) console.log(`   ! ${r.kind} · ${r.who} · ${r.what} → ได้ "${r.got}" ควรเป็น "${r.want}" ${r.why}`);
  await sql.end();
})();
