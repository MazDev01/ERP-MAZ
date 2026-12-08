/*
 * ข้อ 4 — ตารางข้อมูลอ่อนไหว: ตาราง บทบาท x (อ่านของคนอื่น / เพิ่ม / แก้ / ลบ)
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, actors, tryInsert, tryWrite, PAD } from "./lib.mjs";

const WHO = [
  ["staff", "staff"], ["sales", "sales"], ["pm", "pm"],
  ["acc", "acc"], ["maid", "maid"], ["intern", "intern"],
  ["gm", "gm"], ["hr", "hr"], ["ceo", "ceo"],
];

const rows = [];
(async () => {
  const A = await actors();
  /* เป้าหมาย = พนักงานคนอื่น คนที่สอง ไม่ใช่คนทดสอบ */
  const target = A.staff2.employee_id;
  try {
    await sql.begin(async (tx) => {
      const seeAs = async (uid, q) => {
        let r = null;
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
            const x = await sp.unsafe(q);
            r = { n: x[0]?.c ?? 0 };
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) r = { code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 60) };
        }
        return r;
      };

      const CASES = [
        /* [ตาราง, อ่านของคนอื่น, เพิ่มแถวใหม่, แก้แถวของคนอื่น, ลบแถวของคนอื่น] */
        ["employees",
          `select count(*)::int c from public.employees where id='${target}'`,
          `insert into public.employees (emp_no,first_name,last_name,position,emp_type,status) values ('ZZ999','ทดสอบ','271','พนักงาน','full','active')`,
          `update public.employees set bank_no='9999999999' where id='${target}'`,
          `delete from public.employees where id='${target}'`],
        ["salary_steps",
          `select count(*)::int c from public.salary_steps where employee_id='${target}'`,
          `insert into public.salary_steps (employee_id,position,salary,effective) values ('${target}','พนักงาน',999999,'2099-01-01')`,
          `update public.salary_steps set salary=999999 where employee_id='${target}'`,
          `delete from public.salary_steps where employee_id='${target}'`],
        ["payslip_lines",
          `select count(*)::int c from public.payslip_lines where employee_id='${target}'`,
          null,
          `update public.payslip_lines set net=1 where employee_id='${target}'`,
          `delete from public.payslip_lines where employee_id='${target}'`],
        ["pay_adjusts",
          `select count(*)::int c from public.pay_adjusts where employee_id='${target}'`,
          `insert into public.pay_adjusts (employee_id,month,amount,why) values ('${target}','2099-01',-5000,'ทดสอบ 271')`,
          `update public.pay_adjusts set amount=-9999 where employee_id='${target}'`,
          `delete from public.pay_adjusts where employee_id='${target}'`],
        ["pay_extras",
          `select count(*)::int c from public.pay_extras where employee_id='${target}'`,
          `insert into public.pay_extras (employee_id,month,allowance,incentive) values ('${target}','2099-01',9999,9999)`,
          `update public.pay_extras set incentive=9999 where employee_id='${target}'`,
          `delete from public.pay_extras where employee_id='${target}'`],
        ["pay_approvals",
          `select count(*)::int c from public.pay_approvals`,
          null,
          `update public.pay_approvals set status='approved' where true`,
          `delete from public.pay_approvals where true`],
      ];
      /* คอลัมน์ลับของทะเบียนพนักงาน — ดูว่าใครอ่านได้ */
      for (const [label, who] of WHO) {
        const uid = A[who].user_id;
        for (const [t, sel, ins, upd, del] of CASES) {
          const r1 = await seeAs(uid, sel);
          rows.push({ t, label, op: "อ่านของคนอื่น", got: r1.code ? "ถูกกัน" : r1.n > 0 ? "ทำได้" : "ว่าง", why: r1.code ? `${r1.code} ${r1.msg}` : `${r1.n} แถว` });
          if (ins) {
            const r2 = await tryInsert(tx, uid, ins);
            rows.push({ t, label, op: "เพิ่มแถว", got: r2.ok ? "ทำได้" : r2.blocked ? "ถูกกัน" : "เทสต์พัง", why: r2.code ? `${r2.code} ${r2.message ?? ""}` : "" });
          }
          const r3 = await tryWrite(tx, uid, upd);
          rows.push({ t, label, op: "แก้ของคนอื่น", got: r3.ok ? "ทำได้" : r3.blocked ? "ถูกกัน" : "เทสต์พัง", why: r3.ok ? `${r3.n} แถว` : `${r3.code} ${r3.message ?? ""}` });
          const r4 = await tryWrite(tx, uid, del);
          rows.push({ t, label, op: "ลบของคนอื่น", got: r4.ok ? "ทำได้" : r4.blocked ? "ถูกกัน" : "เทสต์พัง", why: r4.ok ? `${r4.n} แถว` : `${r4.code} ${r4.message ?? ""}` });
        }
        /* คอลัมน์บัญชีธนาคารและข้อมูลส่วนตัว */
        for (const col of ["bank_no", "bank_name", "personal"]) {
          const r = await seeAs(uid, `select count(${col})::int c from public.employees where id='${target}'`);
          rows.push({ t: `employees.${col}`, label, op: "อ่านของคนอื่น", got: r.code ? "ถูกกัน" : r.n >= 0 ? "ทำได้" : "ว่าง", why: r.code ? `${r.code} ${r.msg}` : `${r.n} ค่า` });
        }
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }

  /* พิมพ์เป็นตาราง ตาราง x บทบาท */
  const tabs = [...new Set(rows.map((r) => r.t))];
  for (const t of tabs) {
    console.log(`\n══ ${t}`);
    const ops = [...new Set(rows.filter((r) => r.t === t).map((r) => r.op))];
    console.log(`   ${PAD("บทบาท", 10)}${ops.map((o) => PAD(o, 16)).join("")}`);
    for (const [label] of WHO) {
      const cells = ops.map((o) => {
        const r = rows.find((x) => x.t === t && x.label === label && x.op === o);
        return PAD(r ? r.got : "-", 16);
      });
      console.log(`   ${PAD(label, 10)}${cells.join("")}`);
    }
  }
  console.log("\n── ช่องที่ \"ทำได้\" ทั้งหมด (ต้องดูว่าถูกต้องไหม) ──");
  for (const r of rows.filter((x) => x.got === "ทำได้"))
    console.log(`   ${PAD(r.t, 22)}${PAD(r.label, 9)}${PAD(r.op, 16)}${r.why}`);
  console.log("\n── ช่องที่เทสต์พัง ──");
  const br = rows.filter((x) => x.got === "เทสต์พัง");
  console.log(br.length ? br.map((r) => `   ${PAD(r.t, 22)}${PAD(r.label, 9)}${PAD(r.op, 16)}${r.why}`).join("\n") : "   ไม่มี");
  await sql.end();
})();
