#!/usr/bin/env node
/*
 * ยิงค่าที่ผิดรูปแบบเข้าทุกฟังก์ชันที่หน้าเว็บเรียกได้ (รอบที่ 325)
 *
 *   node --env-file=.env.local tools/qa/r325/rpc-input-fuzz.mjs
 *
 * ที่มา: บั๊กสามตัวของวันที่ 14 ธ.ค. เป็นตระกูลเดียวกันหมด
 * คือด่านอยู่บนหน้าจอ แต่ฟังก์ชันที่เปิดให้ authenticated เรียกตรงไม่ได้กัน
 * ชุดนี้จึงไล่ทุกฟังก์ชันในตระกูลนั้น ด้วยค่าว่างและค่ามั่ว
 *
 * สิ่งที่ถือว่าไม่ผ่าน: ฟังก์ชันพังด้วย error ดิบของฐานข้อมูล
 *   22xxx ค่าผิดชนิด · 23xxx ชนกับด่านของตาราง · XX000 ภายใน
 * สิ่งที่ถือว่าถูกต้อง:
 *   - ตอบ jsonb กลับมา (ไม่ว่าจะ ok หรือ reason อะไร)
 *   - P0001 ซึ่งเป็นด่านที่ระบบตั้งใจโยนเอง พร้อมข้อความภาษาไทย
 *   - 42501 ซึ่งแปลว่าบทบาทนั้นไม่มีสิทธิ์เรียก เป็นเรื่องถูกต้อง
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในระบบ
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const found = [];

/* ฟังก์ชันของระบบยืนยันตัวตน ไม่ใช่ของหน้าเว็บ */
const SKIP = new Set(["custom_access_token_hook"]);

/* ค่าที่ยิงเข้าไปตามชนิดของอาร์กิวเมนต์ — ชุด "ว่าง" กับชุด "มั่ว" */
const VAL = {
  empty: {
    text: "''", uuid: "'00000000-0000-4000-a000-000000000000'::uuid", date: "null",
    jsonb: "'{}'::jsonb", boolean: "true", numeric: "0", integer: "0",
    "double precision": "0", "text[]": "'{}'::text[]", "integer[]": "'{}'::int[]",
    "timestamp with time zone": "now()",
  },
  junk: {
    text: "'zz-ค่ามั่วที่ไม่มีจริง'", uuid: "'00000000-0000-4000-a000-000000000001'::uuid",
    date: "date '1900-01-01'", jsonb: "'[]'::jsonb", boolean: "false", numeric: "-1",
    integer: "-1", "double precision": "-1", "text[]": "'{zz-ไม่มีจริง}'::text[]",
    "integer[]": "'{-1}'::int[]", "timestamp with time zone": "'2100-01-01'::timestamptz",
  },
};

const ROLES = ["hr", "ceo", "staff"];
const uid = (i) => `00000000-0000-4000-8000-${String(925000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(925000000000 + i)}`;

const fns = await sql`
  select p.proname, pg_get_function_identity_arguments(p.oid) args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.prokind = 'f' and pg_get_function_result(p.oid) = 'jsonb'
     and pg_get_function_identity_arguments(p.oid) <> ''
   order by p.proname`;

const argTypes = (args) =>
  args.split(/,\s*(?![^(]*\))/).map((a) => a.trim().replace(/^\w+\s+/, "").replace(/\s+DEFAULT.*$/i, "").trim());

try {
  await sql.begin(async (tx) => {
    /* ลองฟังก์ชันที่ยังไม่ได้ลงจริงได้ด้วย — ใส่ชื่อไฟล์ migration ไว้ใน RPC_PRELOAD (ใช้ตอนตรวจก่อน merge) */
    if (process.env.RPC_PRELOAD) {
      const { readFileSync } = await import("node:fs");
      await tx.unsafe(readFileSync(process.env.RPC_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.RPC_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-fuzz-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZF${i}', 'ทดสอบ', 'ค่ามั่ว', '${ROLES[i]}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-fuzz-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }

    const call = async (i, stmt) => {
      try {
        let out;
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(i)}","role":"authenticated"}', true)`);
          out = (await sp.unsafe(stmt))[0];
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
        return { ok: true, out };
      } catch (e) { return { ok: false, code: e.code ?? "-", msg: String(e.message).slice(0, 70) }; }
    };

    let tried = 0;
    for (const f of fns) {
      if (SKIP.has(f.proname)) continue;
      const types = argTypes(f.args);
      for (const kind of ["empty", "junk"]) {
        const vals = types.map((t) => VAL[kind][t] ?? VAL[kind].text);
        if (vals.some((v, k) => !VAL[kind][types[k]])) {
          /* ชนิดที่ยังไม่รู้จัก — ข้ามไปแล้วรายงานไว้ ดีกว่าเดาแล้วตีความผิด */
          found.push({ fn: f.proname, kind, code: "ชนิดไม่รู้จัก", msg: types.join(", ") });
          continue;
        }
        for (let i = 0; i < ROLES.length; i += 1) {
          tried += 1;
          const r = await call(i, `select public.${f.proname}(${vals.join(", ")}) r`);
          if (r.ok) continue;
          /* P0001 = ด่านที่ระบบโยนเอง · 42501 = ไม่มีสิทธิ์เรียก — ทั้งคู่ถูกต้อง */
          if (r.code === "P0001" || r.code === "42501") continue;
          bad += 1;
          found.push({ fn: `${f.proname}(${vals.join(", ")})`, kind, role: ROLES[i], code: r.code, msg: r.msg });
        }
      }
    }
    console.log(`ยิงทั้งหมด ${tried} ครั้ง · ${fns.length - SKIP.size} ฟังก์ชัน × 2 ชุดค่า × ${ROLES.length} บทบาท`);
    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = (await sql`select count(*) n from public.user_accounts where username like 'zz-fuzz-%'`)[0].n;
console.log(`ถอยคืนแล้วไม่มีบัญชีทดสอบค้าง: เหลือ ${left}`);

if (found.length === 0) {
  console.log("\nไม่มีฟังก์ชันไหนพังด้วย error ดิบ — ทุกตัวตอบเหตุผลกลับมาเสมอ");
} else {
  console.log(`\nฟังก์ชันที่พังด้วย error ดิบ ${found.length} รายการ`);
  for (const x of found) console.log(`  [${x.code}] ${x.kind.padEnd(5)} ${x.role ?? ""} ${x.fn}\n          ${x.msg}`);
}
await sql.end();
process.exit(bad === 0 ? 0 : 1);
