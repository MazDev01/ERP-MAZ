/*
 * ตัวช่วยของชุดตรวจรอบที่ 302 — เรียกคำสั่งในฐานะผู้ใช้คนหนึ่งผ่านกติกาแถวจริง
 * ทุกชุดรันในธุรกรรมเดียวแล้วถอยคืนหมด ฐานข้อมูลหลังรันเหมือนก่อนรัน
 */
import postgres from "postgres";

const uid = (n) => `00000000-0000-4000-8000-0000000000${n}`;
const eid = (n) => `00000000-0000-4000-9000-0000000000${n}`;

/* บัญชีและพนักงานจำลองจาก tools/ci/seed.sql (U = รหัสบัญชี · E = รหัสพนักงาน) */
export const U = {
  gm: uid("01"), hr: uid("02"), acc: uid("03"), sales: uid("04"), pm: uid("05"),
  maid: uid("07"), staff: uid("08"), website: uid("09"), probation: uid("10"),
  intern: uid("11"), ceo: uid("ce"),
};
export const E = {
  gm: eid("01"), hr: eid("02"), acc: eid("03"), sales: eid("04"), pm: eid("05"),
  maid: eid("07"), staff: eid("08"), website: eid("09"), probation: eid("10"), intern: eid("11"),
};

export async function run(scene) {
  const i = process.argv.indexOf("--url");
  const url = i > 0 ? process.argv[i + 1] : process.env.DB_URL;
  if (!url || /supabase\.co|pooler\.supabase/.test(url)) {
    console.error("ต้องเป็นฐานข้อมูลทดสอบในเครื่อง — ห้ามชี้ไปที่ระบบจริง (--url <...>)");
    process.exit(2);
  }
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

  let failed = 0;
  const check = (name, got, want) => {
    const ok = String(got) === String(want);
    if (!ok) failed += 1;
    console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(60)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
  };

  try {
    await sql.begin(async (tx) => {
      /*
       * เรียกหนึ่งคำสั่งในฐานะผู้ใช้ — พังแล้ว savepoint ถอยเอง ธุรกรรมไม่ค้าง
       * คืน { rows } หรือ { error: <SQLSTATE>, message }
       * headers = ส่วนหัวคำขอที่ PostgREST ใส่ให้ในของจริง
       */
      const as = async (user, stmt, headers) => {
        let out;
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${user}","role":"authenticated"}', true)`);
            if (headers) await sp.unsafe(`select set_config('request.headers', '${JSON.stringify(headers)}', true)`);
            out = { rows: await sp.unsafe(stmt) };
            await sp.unsafe(`reset role`);
            await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
            await sp.unsafe(`select set_config('request.headers', '', true)`);
          });
        } catch (e) {
          out = { error: e.code ?? "-", message: String(e.message).split("\n")[0] };
        }
        return out;
      };
      /* ผลของ RPC ที่คืน jsonb {ok, reason} — คืน "ok" หรือเหตุที่ถูกปฏิเสธ */
      const rpc = async (user, call, headers) => {
        const r = await as(user, `select public.${call} r`, headers);
        if (r.error) return `error:${r.error}`;
        const v = r.rows[0].r;
        return v.ok ? "ok" : v.reason;
      };
      await scene({ tx, as, rpc, check });
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") {
      failed += 1;
      console.log(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.code ?? ""} ${e.message}`);
    }
  } finally {
    await sql.end();
  }
  console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
  process.exit(failed === 0 ? 0 : 1);
}
