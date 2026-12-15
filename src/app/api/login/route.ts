import { csrfGuard } from "@/lib/csrf";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, hasBackend } from "@/lib/supabase/env";
import { serverSupabase } from "@/lib/supabase/server";
import { LIMITS, clientIp, rateHit, tooMany } from "@/lib/rate-limit";
import { todayIso } from "@/lib/format";

/*
 * ล็อกอินด้วยชื่อผู้ใช้ — ต้องผ่านฝั่งเซิร์ฟเวอร์ ทำบนเบราว์เซอร์ตรง ๆ ไม่ได้
 *
 * เหตุผลสามข้อ
 *   ชื่อผู้ใช้มีอักษรไทยได้ (suggestUser ใน hr-data.ts) จึงใช้เป็นอีเมลไม่ได้
 *   อีเมลที่ระบบ auth ใช้เป็นอีเมลแฝงจากรหัสพนักงาน ซึ่งคนยังไม่ล็อกอินอ่านไม่ได้ตาม RLS
 *   การนับรหัสผิดและระงับบัญชีต้องใช้กุญแจ service role
 */

const admin = () => {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!hasBackend || !key) return null;
  return createClient(SUPABASE_URL, key, { auth: { persistSession: false } });
};

/*
 * คำตอบเดียวสำหรับทุกกรณีที่เข้าไม่ได้เพราะรหัสไม่ถูก (SEC-05)
 *
 * ของเดิมแยกเหตุผลออกมาหลายแบบและส่งจำนวนครั้งที่ผิดกลับไปด้วย
 * ซึ่งเท่ากับยืนยันให้คนเดารู้ว่าชื่อผู้ใช้นี้มีอยู่จริงในระบบ
 *   ไม่มีชื่อนี้        -> bad_credentials
 *   มีชื่อแต่รหัสผิด   -> bad_credentials + attempts: 3
 *   มีชื่อแต่ไม่มีอีเมล -> no_login (400)
 * สามอย่างนี้ต่างกันพอให้ไล่ชื่อผู้ใช้ทั้งบริษัทได้จากคำตอบเพียว ๆ
 */
const DENY = () => Response.json({ ok: false, reason: "bad_credentials" }, { status: 401 });

/*
 * ถ่วงเวลาให้ทุกเส้นทางที่ปฏิเสธใช้เวลาใกล้กัน
 *
 * ชื่อที่ไม่มีในระบบจะตอบเร็วกว่ามาก เพราะข้ามขั้นถามอีเมลและขั้นลองรหัสไปเลย
 * ส่วนต่างนั้นวัดได้จากข้างนอก และใช้ไล่ว่าชื่อไหนมีอยู่จริงได้เหมือนกัน
 */
const FLOOR_MS = 350;
async function evenOut(startedAt: number) {
  const left = FLOOR_MS - (Date.now() - startedAt);
  if (left > 0) await new Promise((done) => setTimeout(done, left));
}

export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  const began = Date.now();
  const sv = admin();
  if (!sv) return Response.json({ ok: false, reason: "no_backend" }, { status: 400 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }
  const username = String(body.username ?? "").trim();
  const password = String(body.password ?? "");
  if (!username || !password) {
    return Response.json({ ok: false, reason: "missing" }, { status: 400 });
  }

  /*
   * ด่านอัตราต่อที่มาของคำขอ (SEC-04) — กันการยิงรัวก่อนถึงฐานข้อมูล
   * ทั้งออฟฟิศออกเน็ตทางเดียวกัน จึงตั้งเผื่อให้เข้างานพร้อมกันตอนเช้าได้
   */
  const ip = clientIp(request);
  const quota = await rateHit("login", ip, LIMITS.login.limit, LIMITS.login.window);
  if (!quota.ok) return tooMany(quota.retryAfter);

  /*
   * หาเจ้าของชื่อผู้ใช้ — ชื่อตรงตัว ไม่สนตัวพิมพ์เล็กใหญ่เหมือน index ในฐานข้อมูล
   *
   * ห้ามกรองด้วย ilike: % _ และ * ในชื่อที่ส่งมาเป็น wildcard จึงเข้าบัญชีคนอื่นด้วยชื่อ
   * บางส่วนได้ และตัวนับรหัสผิดแยกกันต่อข้อความ (รอบที่ 305)
   */
  const { data: found } = await sv.rpc("login_account", { p_username: username });
  const acc = found as {
    user_id: string;
    username: string;
    roles: string[];
    status: string;
    must_change_password: boolean;
    /* สถานะในทะเบียนพนักงาน — บัญชีผู้บริหารไม่มีแถวในทะเบียน ค่าจะเป็น null */
    emp_status: string | null;
    left_at: string | null;
  } | null;
  /* ตัวนับรหัสผิดใช้ชื่อบัญชีจริงเป็นคีย์เสมอ ชื่อที่ไม่มีจริงจึงนับตามที่ส่งมา */
  const key = acc?.username ?? username;

  /*
   * ด่านล็อกชั่วคราว (SEC-05)
   *
   * ถามก่อนลองรหัส และถามทั้งชื่อที่มีจริงและไม่มีจริง
   * คำตอบจึงหน้าตาเหมือนกันทั้งสองกรณี ใช้ไล่ชื่อผู้ใช้ไม่ได้
   */
  const { data: gate } = await sv.rpc("login_gate", { p_username: key, p_ip: ip });
  const g = gate as { ok?: boolean; retry_after?: number } | null;
  if (g && g.ok === false) {
    await evenOut(began);
    return tooMany(g.retry_after ?? 60);
  }

  /*
   * ไม่มีชื่อนี้ — ต้องนับเป็นรหัสผิดของที่มานั้นด้วย
   * ไม่งั้นคนยิงเดาชื่อผู้ใช้ไปเรื่อย ๆ โดยไม่มีตัวนับไหนขึ้นเลย
   */
  if (!acc) {
    await sv.rpc("register_login_failure", { p_username: key, p_ip: ip });
    await evenOut(began);
    return DENY();
  }
  /* บัญชีที่ฝ่ายบุคคลระงับด้วยมือ — บอกตรง ๆ ได้ เพราะเจ้าตัวต้องรู้ว่าต้องไปหาใคร
     การใส่รหัสผิดไม่ทำให้มาถึงตรงนี้อีกแล้ว (เปลี่ยนเป็นล็อกชั่วคราวใน SEC-05) */
  if (acc.status === "suspended") {
    return Response.json({ ok: false, reason: "suspended" }, { status: 403 });
  }
  /*
   * พ้นสภาพแล้วเข้าระบบไม่ได้ ถึงบัญชีจะยังไม่ถูกระงับ (รายงานปัญหา HRM-P01)
   * วันพ้นสภาพล่วงหน้ายังเข้าได้จนถึงวันนั้น — ด่านนี้จึงดูวันที่ ไม่ใช่สถานะอย่างเดียว
   */
  if (acc.emp_status === "left" && (acc.left_at ?? "").slice(0, 10) <= todayIso()) {
    return Response.json({ ok: false, reason: "suspended" }, { status: 403 });
  }

  /*
   * อีเมลแฝงของบัญชีอยู่ในระบบ auth ไม่ได้คิดจากรหัสพนักงาน
   *
   * เมื่อก่อนประกอบเป็น "<รหัสพนักงาน>@maz.local" ซึ่งใช้ไม่ได้แล้ว
   * เพราะบัญชีของผู้บริหารไม่มีแถวในทะเบียนพนักงาน (เจ้าของสั่ง 2 พ.ย. 2569)
   * ถามจากบัญชีผู้ใช้ตรง ๆ จึงใช้ได้กับทั้งสองแบบ
   */
  const { data: user } = await sv.auth.admin.getUserById(acc.user_id);
  const email = user?.user?.email ?? "";
  /* บัญชีที่ยังไม่มีอีเมลแฝง เคยตอบ no_login 400 ซึ่งต่างจากคำตอบของชื่อที่ไม่มีจริง
     จึงใช้ไล่ชื่อผู้ใช้ได้ — ตอบเหมือนรหัสผิดเหมือนกันหมด */
  if (!email) {
    await evenOut(began);
    return DENY();
  }

  /* เข้าระบบผ่านตัวต่อฝั่งเซิร์ฟเวอร์ เพื่อให้ cookie ของ session ถูกตั้งให้เบราว์เซอร์ */
  const sb = await serverSupabase();
  if (!sb) return Response.json({ ok: false, reason: "no_backend" }, { status: 400 });

  const { error } = await sb.auth.signInWithPassword({ email, password });

  /*
   * ระบบยืนยันตัวตนจำกัดจำนวนครั้งต่อหนึ่งที่อยู่อินเทอร์เน็ต (429) — ทั้งออฟฟิศออกเน็ตทางเดียวกัน
   * ถ้านับรวมเป็น "รหัสผิด" คนที่พิมพ์รหัสถูกแต่โดนจำกัดจะถูกนับไปเรื่อย ๆ ครบ 5 ครั้ง
   * บัญชีจะถูกระงับทั้งที่ไม่ได้ทำอะไรผิด (ตรวจระบบ 3 ธ.ค. 2569)
   */
  if (error?.status === 429) {
    return Response.json({ ok: false, reason: "too_many" }, { status: 429 });
  }

  if (error) {
    const { data: fail } = await sv.rpc("register_login_failure", { p_username: key, p_ip: ip });
    const wait = (fail as { retry_after?: number } | null)?.retry_after ?? 0;
    /*
     * แจ้งเตือนเมื่อบัญชีถูกล็อกทั้งใบ (R4-04)
     *
     * ล็อกทั้งใบเกิดได้จากการเดารหัสกระจายหลายที่มา ซึ่งเป็นเรื่องที่ต้องมีคนรู้
     * ไม่ใช่ปล่อยให้เจ้าของบัญชีเป็นคนมาบอกทีหลังว่าเข้าไม่ได้
     *
     * เขียนลง stderr เหมือนบรรทัดแจ้งเตือนของด่านจำกัดอัตรา เพราะ Vercel เก็บ
     * stderr ของทุกอินสแตนซ์ไว้ที่เดียวและตั้ง alert จับคำได้
     * ไม่ใส่ชื่อผู้ใช้ลงไป เพราะบันทึกของเครื่องไม่ใช่ที่เก็บชื่อคน
     * — รายละเอียดครบอยู่ใน audit_log (account.throttled) ให้ฝ่ายบุคคลดูอยู่แล้ว
     */
    if (wait > 0) {
      const { data: lock } = await sv.rpc("account_lock_state", { p_username: key });
      const st = lock as { account_locked?: boolean; lock_level?: number } | null;
      if (st?.account_locked) {
        console.error(
          `บัญชีถูกล็อกจากการเดารหัส · ระดับ ${st.lock_level ?? "?"} · ต้องรอ ${wait} วินาที` +
            " · ฝ่ายบุคคลปลดได้ที่หน้าบัญชีผู้ใช้ (ดู audit_log account.throttled)",
        );
      }
    }
    await evenOut(began);
    /* ติดล็อกชั่วคราวแล้ว — บอกแค่ว่าต้องรออีกนานเท่าไร ไม่บอกว่าผิดมาแล้วกี่ครั้ง
       และไม่บอกว่าล็อกเพราะบัญชีนี้หรือเพราะที่มานี้ */
    if (wait > 0) return tooMany(wait);
    return DENY();
  }

  /* ส่งที่มาไปด้วย — ล้างประวัติเฉพาะที่มาที่เข้าสำเร็จ ไม่ปลดด่านของคนที่กำลังเดารหัสอยู่ */
  await sv.rpc("register_login_success", { p_user: acc.user_id, p_ip: ip });

  return Response.json({
    ok: true,
    roles: acc.roles,
    mustChange: acc.must_change_password,
  });
}
