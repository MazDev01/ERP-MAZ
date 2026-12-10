#!/usr/bin/env node
/*
 * ส่งยอดซ้ำหลังปิดรอบไม่ได้ และประวัติการอนุมัติไม่ถูกเขียนทับ (#34 · รอบที่ 301)
 *
 *   node tools/ci/payroll-history-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ของเดิม send_payroll ไม่ดูว่ารอบจ่ายปิดแล้ว ส่งซ้ำได้ ล้างชื่อผู้อนุมัติของรอบที่จ่ายไปแล้ว
 */
import { CEO, check, emp, HR, run, user } from "./payroll-fixture.mjs";

const MONTH = "2026-10";
const G = "month";

await run("หลักฐานการอนุมัติของรอบที่จ่ายแล้วไม่หาย", async (t, tx) => {
  await t.clearMonth(MONTH);
  await t.staff(emp(8), "full", 15000);
  const ap = async () =>
    (await t.asUser(HR, `select status, decided_at is not null as decided from public.pay_approvals
                          where month = '${MONTH}' and pay_group = '${G}'`))[0];
  const history = async (uid) => {
    const r = await t.asUser(uid, `select status, decided_by, by_user from public.pay_approval_history
                                    where month = '${MONTH}' and pay_group = '${G}' order by id`);
    return r.error ? [] : r;
  };

  check("ปิดครบ", await t.payThrough(MONTH, G), "ok,ok,ok,ok");

  check("ส่งยอดซ้ำหลังปิดรอบ", t.word(await t.send(MONTH, G)), "already_closed");
  check("สถานะยังเป็นอนุมัติแล้ว", (await ap()).status, "approved");
  check("เวลาที่อนุมัติยังอยู่", (await ap()).decided, true);
  check("CEO กดไม่อนุมัติย้อนหลัง", t.word(await t.decide(MONTH, G, false, "ย้อนหลัง")), "already_closed");

  /* ถึงมีใบค้างรออยู่จากของเดิม ก็ตัดสินรอบที่จ่ายแล้วไม่ได้ */
  await tx`update public.pay_approvals set status = 'waiting' where month = ${MONTH} and pay_group = ${G}`;
  check("ใบค้างของรอบที่ปิดแล้ว ตัดสินไม่ได้", t.word(await t.decide(MONTH, G)), "already_closed");
  await tx`update public.pay_approvals set status = 'approved' where month = ${MONTH} and pay_group = ${G}`;

  /* เปิดรอบแล้วส่งใหม่ได้ และประวัติเดิมยังอ่านได้ */
  check("เปิดรอบจ่าย", t.word(await t.reopen(MONTH, G)), "ok");
  check("ส่งยอดใหม่", t.word(await t.send(MONTH, G)), "ok");
  const h = await history(HR);
  check("มีประวัติว่าเคยรออนุมัติ", h.some((r) => r.status === "waiting"), true);
  const first = h.find((r) => r.status === "approved");
  check("ประวัติเก็บว่าใครอนุมัติรอบที่จ่ายไป", first?.by_user, CEO);
  check("แถวล่าสุดคือรออนุมัติของฝ่ายบุคคล", `${h.at(-1)?.status}/${h.at(-1)?.by_user}`, `waiting/${HR}`);
  check("ผู้บริหารอ่านประวัติได้", (await history(CEO)).length, h.length);
  check("พนักงานทั่วไปอ่านไม่ได้", (await history(user(8))).length, 0);

  const del = await t.asUser(HR, `delete from public.pay_approval_history where month = '${MONTH}' returning id`);
  check("ฝ่ายบุคคลลบประวัติไม่ได้", Boolean(del.error) || del.length === 0, true);
  const ins = await t.asUser(HR, `insert into public.pay_approval_history (month, pay_group, status)
                                  values ('${MONTH}', '${G}', 'approved') returning id`);
  check("ฝ่ายบุคคลเติมประวัติเองไม่ได้", Boolean(ins.error), true);
});
