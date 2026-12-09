#!/usr/bin/env node
/*
 * ทดสอบรอบที่ 275 ที่ฝั่งฐานข้อมูล (R3-02, R3-03, R3-06, R3-07)
 *
 *   node tools/qa/r275/sec-round3-test.mjs --url "postgresql://...localhost..."
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวที่ถอยคืนตอนจบ ไม่แตะข้อมูลจริง
 * ปฏิเสธที่อยู่ของฐานข้อมูลบนคลาวด์
 */
import postgres from "postgres";

const argv = process.argv.slice(2);
const arg = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : "";
};
const URL_ = arg("--url") || process.env.DB_URL || "";
if (!URL_) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
if (/supabase\.co|pooler\.supabase\.com/i.test(URL_)) {
  console.error("ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ สคริปต์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

let fail = 0;
const PAD = (s, n) => String(s).padEnd(n);
const check = (ok, name, why = "") => {
  if (!ok) fail += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${PAD(name, 56)} ${why}`);
};
const head = (s) => console.log(`\n── ${s} ──`);

const sql = postgres(URL_, { max: 1, prepare: false, onnotice: () => {} });
const TOK = (s) => `qa-r275-${s}-${Math.random().toString(36).slice(2, 10)}`;

try {
  await sql.begin(async (tx) => {
    /* ══ R3-07 ด่านเขียน HTML ══ */
    head("R3-07 javascript: ที่อำพรางไว้ ต้องถูกจับได้");
    const EVIL = [
      ["แท็บคาในชื่อ scheme", `<a href="java\tscript:alert(1)">x</a>`],
      ["entity เลขฐานสิบ", `<a href="java&#09;script:alert(1)">x</a>`],
      ["entity ตัวอักษรแรก", `<a href="&#106;avascript:alert(1)">x</a>`],
      ["entity ฐานสิบหก", `<a href="&#x6A;avascript:alert(1)">x</a>`],
      ["entity ชื่อ colon", `<a href="javascript&colon;alert(1)">x</a>`],
      ["ขึ้นบรรทัดใหม่คา", `<a href="java\nscript:alert(1)">x</a>`],
      ["ช่องว่างหน้า scheme", `<a href="  javascript:alert(1)">x</a>`],
      ["ตัวพิมพ์ใหญ่ปน", `<a href="JaVaScRiPt:alert(1)">x</a>`],
      ["ไม่มีเครื่องหมายคำพูด", `<a href=javascript:alert(1)>x</a>`],
      ["เครื่องหมายคำพูดเดี่ยว", `<a href='javascript:alert(1)'>x</a>`],
      ["vbscript", `<a href="vbscript:msgbox(1)">x</a>`],
      ["style expression", `<div style="width:expression(alert(1))">x</div>`],
      ["style url(javascript)", `<div style="background:url(javascript:alert(1))">x</div>`],
      ["style -moz-binding", `<div style="-moz-binding:url(http://evil.example/x.xml)">x</div>`],
      ["style @import", `<div style="@import 'http://evil.example/x.css'">x</div>`],
      ["data:text/html อำพราง", `<a href="data&colon;text/html;base64,PHM+">x</a>`],
      ["svg ใน data:", `<a href="data:image/svg+xml;base64,PHN2Zz4=">x</a>`],
    ];
    for (const [name, html] of EVIL) {
      const [r] = await tx`select public.html_has_script(${html}) v`;
      check(r.v === true, name, r.v ? "จับได้" : "หลุด!");
    }

    /* อักขระ null เข้าคอลัมน์ text ของ Postgres ไม่ได้เลย ฐานข้อมูลปฏิเสธก่อนถึงด่านของเรา */
    let nulOk = false;
    try {
      await tx.savepoint(async (sp) => {
        await sp`select public.html_has_script(${`<a href="java\u0000script:alert(1)">x</a>`})`;
      });
    } catch (e) {
      nulOk = e.code === "22021";
    }
    check(nulOk, "อักขระ null ถูกฐานข้อมูลปฏิเสธก่อนถึงด่าน", nulOk ? "22021" : "เข้าไปได้!");

    head("R3-07 เอกสารจริงต้องไม่ติดด่าน (ห้ามจับผิดคน)");
    const GOOD = [
      ["ข้อความที่มีคำว่า java script", `<p>อบรม java script: เริ่มต้น 2 วัน</p>`],
      ["ตารางงวดงาน", `<table data-g="1"><thead><tr><th colspan="2">งวด</th></tr></thead><tbody><tr><td>1</td><td>มัดจำ</td></tr></tbody></table>`],
      ["รายการเลขต่อ", `<ol start="3"><li>ส่งแบบ</li><li>ตรวจงาน</li></ol>`],
      ["ตัวหนาเอียงขีดเส้น", `<p><strong>ก</strong> <em>ข</em> <u>ค</u> <s>ง</s></p>`],
      ["จุดขึ้นหน้าใหม่", `<p>หน้าแรก</p><hr data-u="2"><p>หน้าสอง</p>`],
      ["ข้อความมีอัญประกาศและ &", `<p>ค่าบริการ "รวม VAT" &amp; ค่าเดินทาง</p>`],
      ["ข้อความมีเครื่องหมาย :", `<p>หมายเหตุ: ชำระภายใน 30 วัน</p>`],
      ["ข้อความพูดถึง data:", `<p>ส่งไฟล์แนบ ไม่ใช้ data: url</p>`],
      ["ว่างเปล่า", ``],
    ];
    for (const [name, html] of GOOD) {
      const [r] = await tx`select public.html_has_script(${html}) v`;
      check(r.v === false, name, r.v ? "ติดด่านผิด!" : "ผ่านปกติ");
    }

    /* ══ R3-02 / R3-03 ลิงก์ตรวจงาน ══ */
    head("R3-03 เหลือ review_open ตัวเดียว");
    const [cnt] = await tx`
      select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public' and p.proname = 'review_open'`;
    check(cnt.n === 1, "review_open มีตัวเดียว (ตัวเก่าถูกลบ)", `${cnt.n} ตัว`);
    const [acl] = await tx`
      select coalesce(array_to_string(p.proacl, ' '), '(ปริยาย)') a
        from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public' and p.proname = 'review_live'`;
    check(!/anon=X|authenticated=X/.test(acl.a), "review_live ไม่เปิดให้ anon และ authenticated เรียกตรง", acl.a);

    /* ข้อมูลทดสอบ */
    await tx`insert into public.projects (pj, name, service) values ('QA-R275-T', 'ทดสอบรอบ 275', 'ทดสอบ')`;
    const [pj] = await tx`select id from public.projects where pj = 'QA-R275-T'`;
    let seq = 0;
    const mkRound = async (token, days = 7) => {
      seq += 1;
      await tx`insert into public.review_rounds (token, project_id, task_name, round, status, expires_at)
               values (${token}, ${pj.id}, ${"qa-" + seq}, 1, 'open', (current_date + (${days}::int))::date)`;
      return token;
    };
    const setSha = (t, p) => tx`update public.review_rounds set pass_hash = public.review_pass_hash(${t}, ${p}) where token = ${t}`;
    const setBcrypt = (t, p) => tx`update public.review_rounds set pass_hash = extensions.crypt(${p}, extensions.gen_salt('bf', 10)) where token = ${t}`;
    const live = async (t, p) => (await tx`select public.review_live(${t}, ${p}) v`)[0].v;

    head("R3-02 review_live รับรหัสทั้งสองแบบ");
    const t1 = await mkRound(TOK("sha"));
    await setSha(t1, "qaPass123");
    check((await live(t1, "qaPass123")) !== null, "รหัสเก่าแบบ sha256 ผ่านด่าน", "");
    check((await live(t1, "ผิด")) === null, "รหัส sha256 ผิด ไม่ผ่าน", "");

    const t2 = await mkRound(TOK("bcrypt"));
    await setBcrypt(t2, "qaPass123");
    check((await live(t2, "qaPass123")) !== null, "รหัสใหม่แบบ bcrypt ผ่านด่าน", "");
    check((await live(t2, "ผิด")) === null, "รหัส bcrypt ผิด ไม่ผ่าน", "");

    const t3 = await mkRound(TOK("nopass"));
    check((await live(t3, "")) !== null, "ลิงก์ที่ไม่ได้ตั้งรหัส เปิดได้", "");

    const t4 = await mkRound(TOK("exp"), -3);
    await setBcrypt(t4, "qaPass123");
    check((await live(t4, "qaPass123")) === null, "ลิงก์หมดอายุ เขียนไม่ได้แม้รหัสถูก", "");

    head("R3-02 ยกรหัสขึ้น bcrypt แล้วเส้นทางเขียนทั้งห้าต้องยังทำงาน");
    const t5 = await mkRound(TOK("flow"));
    await setSha(t5, "qaPass123");
    await tx`select public.review_open(${t5}, 'qaPass123', '203.0.113.9')`;
    const [up] = await tx`select public.review_pass_is_bcrypt(pass_hash) v from public.review_rounds where token = ${t5}`;
    check(up.v === true, "เปิดลิงก์สำเร็จแล้วรหัสถูกยกขึ้น bcrypt", "");
    await tx`set local role anon`;
    const fid = (await tx`select gen_random_uuid() v`)[0].v;
    const rpc = async (label, q) => {
      const [r] = await q;
      return [label, r.v];
    };
    const outs = [
      await rpc("comment_add", tx`select public.review_comment_add(${t5}, ${fid}, 'ลูกค้า', 'ข้อความ', 1, '', '{}'::jsonb, 0, '{}'::jsonb, 'qaPass123') v`),
      await rpc("file_approve", tx`select public.review_file_approve(${t5}, ${fid}, true, 'qaPass123') v`),
      await rpc("submit", tx`select public.review_submit(${t5}, true, 'qaPass123') v`),
    ];
    await tx`reset role`;
    for (const [label, v] of outs) {
      /* ผ่านด่านรหัสแล้ว = ต้องไม่ใช่ closed อีก (ที่เหลือเป็นเหตุผลของงาน เช่นไม่มีไฟล์นั้น) */
      check(v?.reason !== "closed", `${label} ผ่านด่านรหัสหลังยกเป็น bcrypt`, JSON.stringify(v).slice(0, 60));
    }

    head("R3-02 ด่านกันเดารหัสทำงานแม้เรียก RPC ตรง");
    const t6 = await mkRound(TOK("brute"));
    await setBcrypt(t6, "qaPass123");
    const tries = [];
    for (let i = 0; i < 8; i += 1) tries.push(await live(t6, "ผิด" + i));
    const [st] = await tx`select public.review_try_state(${t6}, '') v`;
    check(st.v.locked === true, "เดาผิดรัวผ่าน review_live แล้วลิงก์ถูกล็อก", `รออีก ${st.v.retry_after}s`);
    check((await live(t6, "qaPass123")) === null, "ระหว่างถูกล็อก รหัสถูกก็ยังไม่ผ่าน", "");
    check(tries.every((x) => x === null), "ทุกครั้งที่เดาผิดคืน null เหมือนกันหมด ไม่บอกว่าผิดเพราะอะไร", "");

    head("R3-02 โควตาต่อลิงก์ กันยิงรัวแม้เปลี่ยนที่มา");
    const t7 = await mkRound(TOK("quota"));
    let blocked = 0;
    for (let i = 0; i < 70; i += 1) if ((await live(t7, "")) === null) blocked += 1;
    check(blocked > 0 && blocked <= 15, "ยิง 70 ครั้งบนลิงก์ไม่มีรหัส ส่วนเกินโควตา 60 ถูกกัน", `ถูกกัน ${blocked} ครั้ง`);
    const [bucket] = await tx`select hits from public.api_rate where bucket = 'review-rpc' and key = ${t7}`;
    check(bucket?.hits === 70, "ตัวนับโควตาอยู่ที่ฐานข้อมูล นับครบทุกคำขอ", `${bucket?.hits} ครั้ง`);

    /* ══ R3-06 ล็อกอินตามคู่ บัญชี+ที่มา ══ */
    head("R3-06 คนยิงถูกล็อกเอง เจ้าของบัญชีไม่โดนลูกหลง");
    const [who] = await tx`select username from public.user_accounts where status = 'active' order by username limit 1`;
    const U = who.username;
    const ATK = "198.51.100.66";
    const OWN = "198.51.100.77";
    await tx`delete from public.login_pairs where username = lower(${U})`;
    await tx`delete from public.login_tries where who in (${ATK}, ${OWN})`;
    await tx`update public.user_accounts set locked_until = null, lock_level = 0, lock_at = null where lower(username) = lower(${U})`;

    const failFrom = async (ip, n) => {
      let last = null;
      for (let i = 0; i < n; i += 1) last = (await tx`select public.register_login_failure(${U}, ${ip}) v`)[0].v;
      return last;
    };
    const gate = async (ip) => (await tx`select public.login_gate(${U}, ${ip}) v`)[0].v;

    const after6 = await failFrom(ATK, 6);
    check(after6.retry_after > 0, "คนยิงจากที่มาเดียว ผิด 6 ครั้ง ถูกล็อก", `รออีก ${after6.retry_after}s`);
    check((await gate(ATK)).ok === false, "ที่มาของคนยิงเข้าไม่ได้", "");
    check((await gate(OWN)).ok === true, "เจ้าของบัญชีจากที่มาของตัวเอง ยังเข้าได้", "");
    const [accLock] = await tx`select locked_until from public.user_accounts where lower(username) = lower(${U})`;
    check(accLock.locked_until === null, "บัญชีทั้งใบไม่ถูกล็อกจากการยิงที่มาเดียว", String(accLock.locked_until));

    head("R3-06 สลับที่มาทุกครั้งเพื่อหลบด่านรายคู่ ก็ยังชนด่านชั้นบัญชี");
    const V2 = (await tx`select username from public.user_accounts where status = 'active' and lower(username) <> lower(${U}) order by username limit 1`)[0].username;
    let hitAt = 0;
    for (let i = 0; i < 20; i += 1) {
      await tx`select public.register_login_failure(${V2}, ${"203.0.113." + (120 + i)}) v`;
      if (!hitAt && (await tx`select public.login_gate(${V2}, '203.0.113.250') v`)[0].v.ok === false) hitAt = i + 1;
    }
    check(hitAt > 0 && hitAt <= 14, "สลับที่มา 20 ครั้ง บัญชีถูกล็อกจากยอดรวม", `ล็อกที่ครั้งที่ ${hitAt || "ไม่ล็อกเลย"}`);
    /* ไม่นับแถวสรุป who = '*' ซึ่งเก็บยอดรวมของชื่อนั้น ไม่ใช่ที่มาจริง */
    const [p1] = await tx`select max(tries)::int n from public.login_pairs where username = lower(${V2}) and who <> '*'`;
    check(p1.n < 5, "ไม่มีคู่ไหนถึงเกณฑ์รายคู่เลย (จึงต้องมีเกณฑ์ยอดรวม)", `สูงสุด ${p1.n} ครั้งต่อคู่`);

    head("R3-06 ถ้าโจมตีแบบกระจายหลายที่มา จึงล็อกบัญชีทั้งใบ");
    await failFrom("203.0.113.31", 3);
    await failFrom("203.0.113.32", 3);
    const spread = await failFrom("203.0.113.33", 3);
    const [accLock2] = await tx`select locked_until, lock_level from public.user_accounts where lower(username) = lower(${U})`;
    check(accLock2.locked_until !== null, "ที่มา 3 แห่งขึ้นไป บัญชีทั้งใบถูกล็อกชั่วคราว", `ระดับ ${accLock2.lock_level} · รออีก ${spread.retry_after}s`);
    check((await gate("198.51.100.88")).ok === false, "ตอนถูกโจมตีกระจาย ที่มาใหม่ก็เข้าไม่ได้", "");
    check(accLock2.lock_level >= 5, "ยังเป็นการล็อกชั่วคราวแบบมีระดับ ไม่ใช่ระงับบัญชีถาวร", `ระดับ ${accLock2.lock_level}`);
    const [sus] = await tx`select status from public.user_accounts where lower(username) = lower(${U})`;
    check(sus.status === "active", "สถานะบัญชียังเป็น active ไม่ถูกระงับ", sus.status);

    head("R3-06 เข้าได้แล้วล้างเฉพาะที่มาที่เข้าสำเร็จ");
    /*
     * ห้ามล้างคู่ทั้งหมด ไม่งั้นคนยิงแค่รอให้เจ้าตัวล็อกอินสักครั้ง
     * ด่านถ่วงเวลาของที่มาตัวเองก็หายไปฟรี ๆ (เจอตอนทดสอบผ่าน HTTP)
     */
    await tx`insert into public.login_pairs (username, who, tries, locked_until)
             values (lower(${U}), ${OWN}, 2, null)
             on conflict (username, who) do update set tries = 2, locked_until = null`;
    const [uid] = await tx`select user_id from public.user_accounts where lower(username) = lower(${U})`;
    await tx`select public.register_login_success(${uid.user_id}, ${OWN})`;
    const [mine] = await tx`select count(*)::int n from public.login_pairs where username = lower(${U}) and who = ${OWN}`;
    const [atk] = await tx`select locked_until from public.login_pairs where username = lower(${U}) and who = ${ATK}`;
    const [accAfter] = await tx`select locked_until, lock_level, failed_attempts from public.user_accounts where lower(username) = lower(${U})`;
    check(mine.n === 0, "ประวัติของที่มาที่เข้าสำเร็จถูกล้าง", `${mine.n} แถว`);
    check(atk?.locked_until !== null && atk?.locked_until !== undefined,
      "ที่มาของคนยิงยังถูกล็อกอยู่ ไม่ถูกปลดให้ฟรี", `ถึง ${atk?.locked_until}`);
    check(accAfter.locked_until === null && accAfter.lock_level === 0 && accAfter.failed_attempts === 0,
      "ตัวนับของบัญชีถูกล้างครบ", JSON.stringify(accAfter));

    head("R3-06 ไม่บอกว่าชื่อบัญชีมีจริงหรือไม่");
    const g1 = await (async () => (await tx`select public.login_gate('ไม่มีคนนี้แน่นอน-qa', '203.0.113.99') v`)[0].v)();
    const g2 = await gate("203.0.113.99");
    check(JSON.stringify(Object.keys(g1).sort()) === JSON.stringify(Object.keys(g2).sort()),
      "รูปคำตอบของ login_gate เหมือนกันทั้งชื่อที่มีและไม่มี", `${JSON.stringify(g1)} / ${JSON.stringify(g2)}`);
    const f1 = (await tx`select public.register_login_failure('ไม่มีคนนี้แน่นอน-qa', '203.0.113.98') v`)[0].v;
    check(JSON.stringify(Object.keys(f1).sort()) === '["ok","retry_after"]',
      "register_login_failure คืนแค่ ok กับ retry_after", JSON.stringify(f1));

    head("สิทธิ์ของตารางและฟังก์ชันใหม่");
    const [rls] = await tx`select relrowsecurity r from pg_class where oid = 'public.login_pairs'::regclass`;
    check(rls.r === true, "login_pairs เปิด RLS", "");
    const [pol] = await tx`select count(*)::int n from pg_policy where polrelid = 'public.login_pairs'::regclass`;
    check(pol.n === 0, "login_pairs ไม่มี policy (เข้าได้แค่ผ่านฟังก์ชัน)", `${pol.n} policy`);
    const bad = await tx`
      select p.oid::regprocedure::text sig
        from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public'
         and p.proname in ('login_gate','register_login_failure','register_login_success','review_live')
         and (has_function_privilege('anon', p.oid, 'execute')
              or has_function_privilege('authenticated', p.oid, 'execute'))`;
    check(bad.length === 0, "ด่านความปลอดภัยไม่เปิดให้ anon/authenticated", bad.map((x) => x.sig).join(", ") || "ปิดครบ");
    const noPath = await tx`
      select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public' and p.prosecdef
         and p.proname in ('review_live','login_gate','register_login_failure','register_login_success','html_attr_norm','html_attr_danger','html_has_script')
         and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))`;
    check(noPath.length === 0, "SECURITY DEFINER ทุกตัวตั้ง search_path", noPath.map((x) => x.proname).join(", ") || "ตั้งครบ");

    throw new Error("__ถอยคืน__");
  });
} catch (e) {
  if (!String(e.message).includes("__ถอยคืน__")) {
    fail += 1;
    console.error("\nหยุดกลางทาง", e.code ?? "", String(e.message).split("\n")[0].slice(0, 180));
  }
} finally {
  try {
    await sql`delete from public.api_rate where bucket = 'review-rpc' and key like 'qa-r275-%'`;
  } catch {
    /* ไม่สำคัญ ของเก่าถูกเก็บกวาดเองตามอายุ */
  }
  await sql.end();
}

console.log("");
console.log(fail === 0 ? "ผลรวมรอบที่ 3 (ฐานข้อมูล): ผ่านทั้งหมด" : `ผลรวมรอบที่ 3 (ฐานข้อมูล): ไม่ผ่าน ${fail} ข้อ`);
process.exit(fail === 0 ? 0 : 1);
