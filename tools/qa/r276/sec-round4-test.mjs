#!/usr/bin/env node
/*
 * ชุดทดสอบความปลอดภัยรอบที่ 4 (R4-04 ปลดล็อกโดยฝ่ายบุคคล · R4-05 ที่มาของคำขอ)
 *
 *   node tools/qa/r276/sec-round4-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ทุกข้ออยู่ในธุรกรรมเดียวที่ถอยคืนตอนจบ ฐานข้อมูลกลับเป็นเหมือนก่อนเริ่มทุกประการ
 * ปฏิเสธที่อยู่ของคลาวด์ตั้งแต่ต้น ห้ามเผลอรันกับของจริง
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || "";
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.(co|com)|pooler\./i.test(URL_IN)) {
  console.error("ปลายทางดูเหมือนคลาวด์ — ชุดทดสอบนี้รันกับฐานข้อมูลในเครื่องเท่านั้น");
  process.exit(2);
}

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });
let fails = 0;
const say = (ok, name, why = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${String(name).padEnd(56)} ${why}`);
};

/* เรียกด้วยสิทธิ์ของผู้ใช้คนหนึ่ง แล้วคืนสิทธิ์กลับเสมอ */
async function asUser(tx, uid, stmt) {
  await tx.unsafe(`set local role authenticated`);
  await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
  try {
    return await tx.unsafe(stmt);
  } finally {
    await tx.unsafe(`reset role`);
    await tx.unsafe(`select set_config('request.jwt.claims','',true)`);
  }
}

const UNDO = "__ถอยคืน__";
try {
  await sql.begin(async (tx) => {
    /* ── คนที่ใช้ทดสอบ ──────────────────────────────────────── */
    const who = async (role) => {
      const [r] = await tx.unsafe(
        `select user_id, username from public.user_accounts where $1 = any(roles) and status='active' limit 1`,
        [role],
      );
      return r ?? null;
    };
    const hr = await who("hr");
    const ceo = await who("ceo");
    const staff = (await who("staff")) ?? (await who("sales")) ?? (await who("pm"));
    if (!hr || !staff) {
      say(false, "ต้องมีบัญชีฝ่ายบุคคลและพนักงานในฐานข้อมูลทดสอบ", "ไม่เจอ");
      throw new Error(UNDO);
    }

    /* ── ก. ล็อกบัญชีของพนักงานขึ้นมาก่อน (เลียนแบบการถูกยิงจากหลายที่มา) ── */
    const victim = staff.username;
    for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
      for (let i = 0; i < 5; i++) {
        await tx.unsafe(`select public.register_login_failure($1, $2)`, [victim, ip]);
      }
    }
    const [st0] = await tx.unsafe(`select public.account_lock_state($1) s`, [victim]);
    say(st0.s.account_locked === true, "ยิงจาก 3 ที่มา 15 ครั้ง บัญชีถูกล็อกทั้งใบ",
      `ระดับ ${st0.s.lock_level} · ถึง ${String(st0.s.locked_until).slice(11, 19)}`);

    const [gate0] = await tx.unsafe(`select public.login_gate($1,$2) g`, [victim, "203.0.113.9"]);
    say(gate0.g.ok === false, "เจ้าของบัญชีจากที่มาใหม่ก็เข้าไม่ได้ (เหตุของ R4-04)",
      `ต้องรอ ${gate0.g.retry_after ?? "-"} วินาที`);

    /* ── ข. ใครปลดล็อกได้ ──────────────────────────────────── */
    const [a1] = await asUser(tx, staff.user_id, `select public.unlock_account(${lit(victim)}, ${lit("พนักงานโทรมาแจ้งว่าเข้าไม่ได้ ยืนยันตัวตนแล้ว")}) r`);
    say(a1.r.ok === false && a1.r.reason === "not_hr", "พนักงานทั่วไปปลดล็อกไม่ได้", JSON.stringify(a1.r));

    /* กุญแจสาธารณะต้องชนกำแพงสิทธิ์ (42501) — ต้องอยู่ใน savepoint ไม่งั้นธุรกรรมพัง */
    let anonCode = "";
    try {
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`set local role anon`);
        await sp.unsafe(`select public.unlock_account(${lit(victim)}, ${lit("ยืนยันตัวตนทางโทรศัพท์แล้ว")}) r`);
      });
      anonCode = "เรียกได้ (ผิดคาด)";
    } catch (e) {
      anonCode = e.code ?? String(e.message ?? e);
    }
    say(anonCode === "42501", "กุญแจสาธารณะ (anon) ปลดล็อกไม่ได้", `ผล ${anonCode}`);

    const [a3] = await asUser(tx, hr.user_id, `select public.unlock_account(${lit(victim)}, ${lit("สั้นไป")}) r`);
    say(a3.r.ok === false && a3.r.reason === "reason_required", "ไม่เขียนเหตุผลให้ยาวพอ = ปลดไม่ได้", JSON.stringify(a3.r));

    const [a4] = await asUser(tx, hr.user_id, `select public.unlock_account(${lit(hr.username)}, ${lit("อยากปลดบัญชีตัวเอง")}) r`);
    say(a4.r.ok === false && a4.r.reason === "not_self", "ฝ่ายบุคคลปลดล็อกบัญชีตัวเองไม่ได้", JSON.stringify(a4.r));

    const [a5] = await asUser(tx, hr.user_id, `select public.unlock_account(${lit("ไม่มีชื่อนี้ในระบบ")}, ${lit("ยืนยันตัวตนทางโทรศัพท์แล้ว")}) r`);
    say(a5.r.ok === false && a5.r.reason === "no_account", "ชื่อที่ไม่มีบัญชี = no_account", JSON.stringify(a5.r));

    /* ── ค. ฝ่ายบุคคลเห็นรายการบัญชีที่ติดล็อก ────────────────── */
    const list = await asUser(tx, hr.user_id, `select * from public.locked_accounts()`);
    say(list.some((r) => r.username === victim), "ฝ่ายบุคคลเห็นบัญชีที่ติดล็อกในรายการ",
      `${list.length} บัญชี · ที่มา ${list[0]?.sources ?? "-"} · ผิดรวม ${list[0]?.tries ?? "-"}`);
    const listStaff = await asUser(tx, staff.user_id, `select * from public.locked_accounts()`);
    say(listStaff.length === 0, "พนักงานทั่วไปเรียกรายการแล้วได้ค่าว่าง", `${listStaff.length} แถว`);

    /* ── ง. ปลดล็อกจริง ─────────────────────────────────────── */
    const [before] = await tx.unsafe(`select count(*)::int c from public.login_tries`);
    const [ok] = await asUser(tx, hr.user_id, `select public.unlock_account(${lit(victim)}, ${lit("พนักงานโทรมาแจ้ง ยืนยันตัวตนด้วยรหัสพนักงานและวันเกิดแล้ว")}) r`);
    say(ok.r.ok === true, "ฝ่ายบุคคลปลดล็อกได้", JSON.stringify(ok.r));

    const [st1] = await tx.unsafe(`select public.account_lock_state($1) s`, [victim]);
    say(st1.s.account_locked === false && st1.s.lock_level === 0, "หลังปลด บัญชีไม่ติดล็อกแล้ว", JSON.stringify(st1.s));

    const [gate1] = await tx.unsafe(`select public.login_gate($1,$2) g`, [victim, "203.0.113.9"]);
    say(gate1.g.ok === true, "เจ้าของบัญชีกลับเข้าได้ทันที", JSON.stringify(gate1.g));

    /* ── จ. ไม่ลดระดับความปลอดภัยของด่านอื่น ──────────────────── */
    const [after] = await tx.unsafe(`select count(*)::int c from public.login_tries`);
    say(after.c === before.c, "ไม่แตะด่านรายที่มา (login_tries) ตอนปลดล็อก",
      `ก่อน ${before.c} หลัง ${after.c} แถว`);

    const [pairs] = await tx.unsafe(`select count(*)::int c from public.login_pairs where lower(username)=lower($1)`, [victim]);
    say(pairs.c === 0, "ล้างแถวด่านของชื่อนี้ครบ (รวมแถว who='*')", `${pairs.c} แถว`);

    /* คนที่กำลังยิงอยู่ต้องยังถูกกันต่อ — ยิงอีก 5 ครั้งจากที่มาเดิมแล้วต้องติดล็อกรายคู่อีก */
    for (let i = 0; i < 5; i++) {
      await tx.unsafe(`select public.register_login_failure($1,$2)`, [victim, "198.51.100.1"]);
    }
    const [gate2] = await tx.unsafe(`select public.login_gate($1,$2) g`, [victim, "198.51.100.1"]);
    say(gate2.g.ok === false, "ปลดล็อกแล้วคนยิงยังถูกกันเหมือนเดิม", JSON.stringify(gate2.g));
    const [gate3] = await tx.unsafe(`select public.login_gate($1,$2) g`, [victim, "203.0.113.77"]);
    say(gate3.g.ok === true, "แต่เจ้าของบัญชีจากที่มาอื่นยังเข้าได้", JSON.stringify(gate3.g));

    /* ── ฉ. ประวัติ ─────────────────────────────────────────── */
    const [log] = await tx.unsafe(
      `select actor, detail from public.audit_log where action='account.unlocked' order by at desc limit 1`,
    );
    say(Boolean(log), "ลงประวัติ account.unlocked");
    say(log?.actor === hr.user_id, "ประวัติบันทึกว่าใครเป็นคนปลด", `actor ตรงกับฝ่ายบุคคล ${log?.actor === hr.user_id}`);
    say(String(log?.detail?.["เหตุผล"] ?? "").length >= 10, "ประวัติเก็บเหตุผลที่ระบุไว้",
      `ยาว ${String(log?.detail?.["เหตุผล"] ?? "").length} ตัวอักษร`);
    const [lockLog] = await tx.unsafe(
      `select count(*)::int c from public.audit_log where action='account.throttled'`,
    );
    say(lockLog.c > 0, "ตอนบัญชีถูกล็อกมีบันทึกไว้ให้แจ้งเตือน (account.throttled)", `${lockLog.c} รายการ`);

    /* ── ช. ผู้บริหารก็ปลดได้ (กันฝ่ายบุคคลคนเดียวติดล็อกแล้วตัน) ── */
    if (ceo) {
      for (const ip of ["198.51.100.4", "198.51.100.5", "198.51.100.6"]) {
        for (let i = 0; i < 5; i++) await tx.unsafe(`select public.register_login_failure($1,$2)`, [victim, ip]);
      }
      const [c1] = await asUser(tx, ceo.user_id, `select public.unlock_account(${lit(victim)}, ${lit("ฝ่ายบุคคลลาพัก ผู้บริหารยืนยันตัวตนให้เอง")}) r`);
      say(c1.r.ok === true, "ผู้บริหารปลดล็อกได้ด้วย", JSON.stringify(c1.r));
    } else {
      say(true, "ไม่มีบัญชีผู้บริหารในฐานข้อมูลทดสอบ ข้ามข้อนี้", "ข้าม");
    }

    /* ── ซ. search_path ของฟังก์ชันใหม่ ─────────────────────── */
    const bad = await tx.unsafe(`
      select p.proname from pg_proc p
       where p.pronamespace='public'::regnamespace
         and p.proname in ('unlock_account','may_unlock_account','locked_accounts','account_lock_state')
         and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))`);
    say(bad.length === 0, "ฟังก์ชันใหม่ทุกตัวตั้ง search_path", bad.length ? bad.map((b) => b.proname).join(",") : "ตั้งครบ");

    const g = await tx.unsafe(`
      select p.proname, has_function_privilege('anon', p.oid, 'execute') anon
        from pg_proc p where p.pronamespace='public'::regnamespace
         and p.proname in ('unlock_account','may_unlock_account','locked_accounts','account_lock_state')`);
    say(g.every((x) => x.anon === false), "ฟังก์ชันใหม่ไม่เปิดให้กุญแจสาธารณะ", `${g.length} ตัว ปิดครบ`);
    const [sv] = await tx.unsafe(`
      select has_function_privilege('authenticated', 'public.account_lock_state(text)', 'execute') a`);
    say(sv.a === false, "account_lock_state เรียกได้แค่ฝั่งเซิร์ฟเวอร์", `authenticated=${sv.a}`);

    throw new Error(UNDO);
  });
} catch (e) {
  if (e.message !== UNDO) {
    console.error("ชุดทดสอบล้ม: " + (e.message ?? e));
    fails++;
  }
}

/* ใส่ค่าลงคำสั่งแบบปลอดภัย — ชุดนี้ต้องประกอบ SQL เองเพราะ set local role ใช้พารามิเตอร์ไม่ได้ */
function lit(s) {
  return "'" + String(s).split("'").join("''") + "'";
}

await sql.end();
console.log("");
console.log(fails === 0 ? "ผลรวมรอบที่ 4 (ฐานข้อมูล): ผ่านทั้งหมด" : `ผลรวมรอบที่ 4 (ฐานข้อมูล): ไม่ผ่าน ${fails} ข้อ`);
process.exit(fails === 0 ? 0 : 1);
