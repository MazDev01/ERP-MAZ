#!/usr/bin/env node
/*
 * ชุดทดสอบ "กุญแจของลิงก์ลูกค้าเป็นของฝ่ายโครงการเท่านั้น" (#42 · รอบที่ 304)
 *
 *   node tools/ci/review-link-gate-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ฝ่ายขาย/บัญชีอ่าน token กับ pass_hash ได้ แล้วเรียก review_submit อนุมัติงานในนามลูกค้า
 * และรอบเก่าที่ยังเปิดอยู่อนุมัติงานของรอบใหม่ได้ เพราะจับคู่งานด้วยชื่อ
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

/* ทำในฐานะผู้ใช้คนนั้น — คืนจำนวนแถว / ค่าของคอลัมน์เดียว / "ถูกกัน:<code>" */
async function asUser(tx, userId, stmt) {
  try {
    let out;
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      out = r.length === 1 && Object.keys(r[0]).length === 1 ? Object.values(r[0])[0] : r.length;
      await sp.unsafe(`reset role`);
      await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}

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
    const who = async (role) => (await tx`select a.user_id from public.user_accounts a
       where a.status = 'active' and ${role} = any(a.roles) order by a.username limit 1`)[0];
    const pm = await who("pm");
    const sales = await who("sales");
    const acc = await who("acc");
    if (!pm || !sales || !acc) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm/sales/acc ให้ทดสอบ");

    const [pj] = await tx`insert into public.projects (pj, name)
      values (${"PJ-RL-" + newToken().slice(0, 5)}, 'งานทดสอบลิงก์ลูกค้า') returning id`;
    const mkTask = async (idx, name) => (await tx`insert into public.project_tasks (project_id, idx, name, status)
      values (${pj.id}, ${idx}, ${name}, 'wait') returning id`)[0].id;
    const mkRound = async (name, round) => {
      const token = newToken();
      const [r] = await tx`insert into public.review_rounds
        (token, project_id, task_name, round, expires_at, project, pass_hash)
        values (${token}, ${pj.id}, ${name}, ${round}, (now() at time zone 'Asia/Bangkok')::date + 7, 'ทดสอบ', null)
        returning id`;
      await tx`insert into public.review_files (round_id, name, path) values (${r.id}, 'ภาพ.png', ${token + "/1-ภาพ.png"})`;
      return { id: r.id, token };
    };
    const statusOf = async (id) => (await tx`select status from public.project_tasks where id = ${id}`)[0].status;
    const submit = (token) => asAnon(tx, async () => (await tx`select public.review_submit(${token}, true) r`)[0].r);

    const t1 = await mkTask(0, "ออกแบบหน้าแรก");
    const r1 = await mkRound("ออกแบบหน้าแรก", 1);
    await tx`insert into storage.objects (bucket_id, name) values ('review', ${r1.token + "/1-ภาพ.png"})`;

    /* ── 1. ใครอ่านกุญแจได้ ── */
    for (const [label, u] of [["ฝ่ายขาย", sales], ["ฝ่ายบัญชี", acc], ["ฝ่ายโครงการ", pm]]) {
      check(`${label} อ่าน token จากตารางตรง ๆ`,
        await asUser(tx, u.user_id, `select token from public.review_rounds where id = '${r1.id}'`), "ถูกกัน:42501");
    }
    check("ฝ่ายขายอ่าน pass_hash",
      await asUser(tx, sales.user_id, `select pass_hash from public.review_rounds`), "ถูกกัน:42501");
    check("ฝ่ายขายอ่านที่อยู่ไฟล์ (ขึ้นต้นด้วย token)",
      await asUser(tx, sales.user_id, `select path from public.review_files where round_id = '${r1.id}'`),
      "ถูกกัน:42501");
    check("ฝ่ายขายไล่ดูชื่อไฟล์ในถัง",
      await asUser(tx, sales.user_id, `select name from storage.objects where bucket_id = 'review' and name like '${r1.token}/%'`), 0);
    check("ฝ่ายขายยังอ่านข้อมูลรอบตรวจได้",
      await asUser(tx, sales.user_id, `select status from public.review_rounds where id = '${r1.id}'`), "open");

    const linkOf = (u) => asUser(tx, u.user_id, `select public.review_links()`);
    const forSales = await linkOf(sales);
    check("ฝ่ายขายขอลิงก์ผ่านฟังก์ชันได้ของว่าง", Object.keys(forSales?.tokens ?? { x: 1 }).length, 0);
    const forPm = await linkOf(pm);
    check("ฝ่ายโครงการได้ลิงก์ผ่านฟังก์ชัน", forPm?.tokens?.[r1.id] === r1.token, true);
    check("ฝ่ายโครงการได้ที่อยู่ไฟล์ผ่านฟังก์ชัน",
      Object.values(forPm?.paths ?? {}).includes(r1.token + "/1-ภาพ.png"), true);
    check("ฝ่ายโครงการยังเปิดไฟล์ในถังได้",
      await asUser(tx, pm.user_id, `select name from storage.objects where bucket_id = 'review' and name like '${r1.token}/%'`),
      r1.token + "/1-ภาพ.png");
    check("ฝ่ายโครงการยังอัปโหลดไฟล์ของรอบได้",
      await asUser(tx, pm.user_id,
        `insert into storage.objects (bucket_id, name) values ('review', '${r1.token}/2-ใหม่.png') returning bucket_id`),
      "review");
    check("อัปโหลดใต้ token ที่ไม่มีจริงไม่ได้",
      await asUser(tx, pm.user_id,
        `insert into storage.objects (bucket_id, name) values ('review', '${newToken()}/x.png') returning bucket_id`),
      "ถูกกัน:42501");

    /* ── 2. ออกรอบใหม่แล้วรอบเก่าต้องปิด ── */
    const r2 = await mkRound("ออกแบบหน้าแรก", 2);
    const old = await submit(r1.token);
    check("รอบเก่าอนุมัติงานของรอบใหม่ไม่ได้", old.reason ?? old.status, "closed");
    check("งานยังรอลูกค้าอยู่", await statusOf(t1), "wait");
    const cur = await submit(r2.token);
    check("รอบล่าสุดยังอนุมัติได้", cur.status, "approved");
    check("งานเป็นเสร็จ", await statusOf(t1), "done");

    /* ── 3. จับคู่งานด้วยใบงาน ไม่ใช่ชื่อ ── */
    const a = await mkTask(1, "แบนเนอร์");
    const rb = await mkRound("แบนเนอร์", 1);
    await tx`update public.project_tasks set name = 'แบนเนอร์ (เปลี่ยนชื่อ)' where id = ${a}`;
    const b = await mkTask(2, "แบนเนอร์");
    await submit(rb.token);
    check("อนุมัติลงใบงานของรอบ แม้เปลี่ยนชื่อไปแล้ว", await statusOf(a), "done");
    check("ใบอื่นที่ชื่อซ้ำกันไม่ถูกแตะ", await statusOf(b), "wait");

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
