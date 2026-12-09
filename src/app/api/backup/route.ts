import { createHash } from "node:crypto";
import { adminSupabase, serverSupabase } from "@/lib/supabase/server";
import { LIMITS, clientIp, rateGate, rateHit, tooMany } from "@/lib/rate-limit";

/*
 * สำรองข้อมูลจริงจากฐานข้อมูล (รอบที่ 159)
 *
 * ของเดิมหน้า "ข้อมูลตัวอย่าง" มีแต่ปุ่มสำรอง localStorage ของเครื่องที่เปิดอยู่
 * ตั้งแต่ข้อมูลจริงย้ายขึ้นคลาวด์ ไฟล์นั้นจึงไม่ใช่การสำรองงานของบริษัทเลย
 * ถ้าเข้าใจผิดว่ามีไฟล์สำรองอยู่แล้ว วันที่ข้อมูลหายจะไม่มีอะไรให้กู้
 *
 * ทางนี้อ่านตารางงานทั้งหมดด้วยกุญแจของระบบ แล้วส่งกลับเป็นไฟล์ JSON ก้อนเดียว
 * ใครเรียกได้: ฝ่ายบุคคลและผู้บริหารเท่านั้น — ถามฐานข้อมูลด้วยสิทธิ์ของคนเรียกเอง
 * ไม่เชื่อค่าที่ส่งมาจากหน้าจอ
 *
 * ไม่รวม: รหัสผ่าน (อยู่ในระบบยืนยันตัวตนของ Supabase ไม่ได้อยู่ในตารางพวกนี้)
 * ตัวไฟล์แนบ (อยู่ในถัง — ไฟล์จะใหญ่เกินจะใส่มา เก็บแต่ที่อยู่ไฟล์ไว้ให้)
 * และค่ากุญแจของระบบ (hook_config)
 *
 * ไม่รวมตัวนับของด่านความปลอดภัย (api_rate, login_tries, review_tries)
 * เพราะเป็นของชั่วคราวตามช่วงเวลา ไม่ใช่ข้อมูลธุรกิจ
 * กู้คืนมาแล้วเริ่มนับใหม่ เป็นผลดี: คนที่ถูกล็อกหลังกู้คืนกลับเข้าได้
 */

/** ตารางที่สำรอง — ระบุชื่อตรง ๆ ไม่กวาดทั้ง schema เพื่อไม่ให้ของใหม่หลุดมาโดยไม่ได้ตรวจ */
const TABLES = [
  /* ทะเบียนคนและบัญชีเข้าระบบ */
  "employees", "user_accounts", "salary_steps", "work_hours",
  /* เวลาทำงานและคำขอ */
  "punches", "time_edits", "time_reviews", "wfh_notices",
  "leave_requests", "leave_entitlements", "leave_types", "leave_clash_ok",
  "ot_requests", "expense_claims", "expense_fuel_rows", "expense_income_rows", "expense_other_rows",
  /* เงินเดือน */
  "pay_periods", "pay_approvals", "pay_adjusts", "pay_extras", "pay_reopens",
  "payruns", "payslips", "payslip_lines", "payslip_reads",
  /* ค่าคอมมิชชันที่ผู้จัดการทั่วไปอนุมัติแล้ว — เป็นเงินที่ต้องจ่าย ถ้าหายต้องคิดใหม่ทั้งเดือน
     (ตกสำรวจมาตั้งแต่รอบที่ 238 ที่เพิ่งเพิ่มตารางนี้ · เจอตอน QA Round 7) */
  "commissions",
  /* งานขาย */
  "customers", "customer_activities", "customer_changes",
  "presales_requests", "presales_rounds", "presales_notes", "presales_templates", "proposal_templates",
  "quotations", "quotation_revisions", "deals", "deal_contracts", "deal_contract_docs", "deal_installments",
  "followup_cols", "followup_cards", "followup_moves",
  /* โครงการ */
  "projects", "project_tasks", "project_acts", "project_chat", "project_docs",
  "project_drafts", "project_inbox", "project_transfers",
  "pm_events", "pm_event_edits", "task_asks", "task_reviews", "task_talks",
  "review_rounds", "review_comments", "review_files",
  /* บัญชี */
  "invoices", "invoice_collections", "payments", "receipts", "wht_rows",
  "billing_requests", "bill_scans", "job_orders", "ad_contents", "ad_runs",
  /* ของระบบ */
  "system_settings", "approval_routes", "approval_routes_pos", "expense_kind_routes",
  /* ใครยื่นคำขอชนิดไหนได้บ้าง — ฝ่ายบุคคลตั้งไว้ ถ้าหายทุกคนกลับไปยื่นได้หมดหรือยื่นไม่ได้เลย
     (ตกสำรวจมาแต่แรก · เจอตอนแก้ BUG-01) */
  "request_rights",
  "holidays", "work_areas", "doc_counters", "announcements",
  "attachments", "lead_files", "notify_settings", "user_prefs",
  "setting_log", "audit_log",
  /* การผูกกลุ่มและบัญชี LINE — ไม่มีสองตารางนี้ ต้องเชิญบอทเข้ากลุ่มใหม่
     และให้พนักงานทุกคนผูกบัญชีใหม่ทีละคน (รอบที่ 261) */
  "line_chats", "line_users",
] as const;

/*
 * ตารางที่ตั้งใจไม่สำรอง พร้อมเหตุผล — อย่าเพิ่มโดยไม่อ่านตรงนี้ก่อน
 *
 *   hook_config       กุญแจลับที่ฐานข้อมูลใช้เรียกเว็บ ถ้าอยู่ในไฟล์ที่ดาวน์โหลดได้ กุญแจก็ไม่ลับอีกต่อไป
 *   line_link_codes   รหัสยืนยันผูกบัญชี อายุสิบนาทีและใช้ได้ครั้งเดียว เก็บไปก็หมดอายุก่อนได้ใช้
 *                     ที่สำคัญกว่าคือถ้าหลุด คนอื่นเอาไปผูกบัญชี LINE แทนเจ้าตัวได้
 *   push_devices      เก็บที่อยู่เครื่องกับกุญแจ (endpoint, p256dh, auth_key) ที่ใช้ยิงแจ้งเตือนเข้าเครื่องนั้น
 *                     ใครถือไฟล์นี้ก็ส่งข้อความปลอมเข้ามือถือพนักงานได้ จึงไม่ควรอยู่ในไฟล์ที่ดาวน์โหลดได้
 *                     และไม่จำเป็น เพราะแอปลงทะเบียนเครื่องใหม่เองเมื่อเปิดครั้งถัดไป
 *   punch_sent        คิวกันเตือนซ้ำของนาฬิกาตอกบัตร ใช้ได้แค่ภายในวัน
 *   push_outbox       คิวข้อความที่รอส่ง กู้มาก็ส่งของเก่าซ้ำ
 *   push_sent         บันทึกว่าส่งอะไรไปแล้ว ใช้คู่กับคิวข้างบน
 *   task_due_sent     กันเตือนงานเลยกำหนดซ้ำในวันเดียวกัน ไม่มีก็แค่เตือนซ้ำได้หนึ่งครั้งในวันแรก
 *   notification_reads / talk_reads
 *                     สถานะ "อ่านแล้ว" ของกระดิ่งและห้องแชทงาน ไม่ใช่ข้อมูลธุรกิจ
 *                     ไม่มีก็แค่ขึ้นว่ายังไม่อ่านอีกครั้ง แล้วกลับมาเองเมื่อคนเปิดดู
 */

/** กันไฟล์บวมเกินจนดาวน์โหลดไม่สำเร็จ — ตารางที่โตเกินนี้คือคำขอที่ล้มเหลว ไม่ใช่ไฟล์ที่ตัดมา */
const MAX_ROWS = 100_000;

/*
 * ขนาดหน้าที่ขอทีละรอบ
 *
 * PostgREST มีเพดานของตัวเอง (db-max-rows ของ Supabase ตั้งไว้ 1000)
 * สั่ง .limit(20000) ครั้งเดียวจึงได้กลับมาแค่ 1000 แถวเงียบ ๆ
 * ตารางไหนเกินพันแถวก็สำรองไม่ครบทั้งที่ไม่มีอะไรฟ้องว่าผิด (R3-01)
 * ต้องไล่ทีละหน้าด้วย .range() แล้วเทียบกับจำนวนจริงทุกครั้ง
 */
const PAGE = 1_000;

/**
 * อ่านตารางหนึ่งให้ครบทุกแถว โดยไล่ทีละหน้า
 *
 * คืน rows กับ total เพื่อให้ผู้เรียกเทียบได้เอง
 * ไม่ครบเท่าไรก็คืนเท่าที่ได้ พร้อมจำนวนจริง ผู้เรียกเป็นคนตัดสินว่าจะล้มคำขอ
 */
async function readAll(
  admin: NonNullable<ReturnType<typeof adminSupabase>>,
  name: string,
): Promise<{ rows: unknown[]; total: number; error?: string }> {
  const rows: unknown[] = [];
  let total = 0;
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error, count } = await admin
      .from(name)
      .select("*", { count: "exact" })
      .range(from, from + PAGE - 1);
    if (error) return { rows, total, error: error.message };
    if (typeof count === "number") total = count;
    const got = data ?? [];
    rows.push(...got);
    /* หน้าสุดท้ายคือหน้าที่ได้ไม่เต็ม หรือเก็บครบจำนวนจริงแล้ว */
    if (got.length < PAGE) break;
    if (total > 0 && rows.length >= total) break;
  }
  return { rows, total: Math.max(total, rows.length) };
}

/*
 * ทะเบียนผู้ใช้ของระบบยืนยันตัวตน (auth.users)
 *
 * user_accounts.user_id ชี้ไปที่ auth.users.id ด้วย foreign key
 * ไฟล์สำรองที่ไม่มีทะเบียนนี้จึงกู้คืนไม่ได้เลย — ใส่ user_accounts กลับไปเมื่อไร
 * ฐานข้อมูลก็ปฏิเสธทั้งตาราง (23503) แล้วทุกอย่างที่ตามมาก็ล้มตาม
 *
 * เก็บเท่าที่ใช้ผูกความสัมพันธ์และสร้างบัญชีใหม่ได้ ไม่เก็บค่าที่เอาไปสวมรอยได้:
 * ไม่มีรหัสผ่านที่เข้ารหัสไว้ ไม่มี token รีเซ็ตรหัสผ่านหรือยืนยันอีเมล
 * กู้คืนแล้วทุกคนต้องตั้งรหัสผ่านใหม่ — ตรงนี้ตั้งใจให้เป็นแบบนั้น
 */
type AuthUserRow = {
  id: string;
  email: string | null;
  phone: string | null;
  created_at: string | null;
  raw_user_meta_data: unknown;
  raw_app_meta_data: unknown;
};

async function readAuthUsers(
  admin: NonNullable<ReturnType<typeof adminSupabase>>,
  trouble: string[],
): Promise<AuthUserRow[]> {
  const out: AuthUserRow[] = [];
  const perPage = 1000;
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) {
      trouble.push(`auth.users: ${error.message}`);
      return out;
    }
    const list = data?.users ?? [];
    for (const u of list) {
      out.push({
        id: u.id,
        email: u.email ?? null,
        phone: u.phone ?? null,
        created_at: u.created_at ?? null,
        raw_user_meta_data: u.user_metadata ?? {},
        raw_app_meta_data: u.app_metadata ?? {},
      });
    }
    if (list.length < perPage) return out;
  }
  trouble.push("auth.users: เกิน 50000 บัญชี อ่านมาไม่ครบ");
  return out;
}

export async function GET(request: Request) {
  /*
   * ด่านชั้นที่มาของคำขอ มาก่อนด่านสิทธิ์ (R3-04)
   *
   * ของเดิมตรวจสิทธิ์ก่อน คนนอกยิงรัวได้ไม่จำกัดและได้ 403 ทุกครั้ง
   * แต่ทุกคำขอเสียการถามฐานข้อมูลไปหนึ่งรอบ จึงใช้ถล่มฐานข้อมูลได้ฟรี ๆ
   * โควตาชั้นนี้คิดเฉพาะที่มา ยังไม่รู้ว่าใครเรียก
   */
  const byIp = await rateHit("backup-ip", clientIp(request), LIMITS.backup.limit, LIMITS.backup.window);
  if (!byIp.ok) return tooMany(byIp.retryAfter);

  const sb = await serverSupabase();
  if (!sb) return Response.json({ ok: false, reason: "no_backend" }, { status: 503 });

  /* ด่านเดียวที่เชื่อถือได้: ถามฐานข้อมูลด้วยสิทธิ์ของคนเรียก */
  const [hr, ceo] = await Promise.all([
    sb.rpc("has_role", { r: "hr" }),
    sb.rpc("has_role", { r: "ceo" }),
  ]);
  if (hr.data !== true && ceo.data !== true) {
    return Response.json({ ok: false, reason: "not_allowed" }, { status: 403 });
  }

  /*
   * ชั้นบัญชี — รู้ตัวตนแล้วจึงคิดโควตาต่อคน (SEC-04)
   *
   * ไฟล์นี้อ่านทุกตารางด้วยกุญแจของระบบและส่งกลับเป็นก้อนเดียว
   * กดรัว ๆ สิบครั้งคือฐานข้อมูลอ่านทั้งระบบสิบรอบพร้อมกัน
   */
  const { data: me } = await sb.auth.getUser();
  const quota = await rateGate(request, "backup", LIMITS.backup, me?.user?.id ?? null);
  if (!quota.ok) return tooMany(quota.retryAfter);

  const admin = adminSupabase();
  if (!admin) return Response.json({ ok: false, reason: "no_backend" }, { status: 503 });

  const tables: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  const trouble: string[] = [];
  /* จำนวนแถวจริงในฐานข้อมูล เทียบกับที่อ่านมาได้ ใช้ตรวจว่าโดน MAX_ROWS ตัดหรือเปล่า */
  const total: Record<string, number> = {};
  for (const name of TABLES) {
    const got = await readAll(admin, name);
    if (got.error) {
      /* ตารางที่อ่านไม่ได้ต้องบอกไว้ ไม่ใช่เงียบแล้วให้คนเข้าใจว่าสำรองครบ */
      trouble.push(`${name}: ${got.error}`);
      continue;
    }
    tables[name] = got.rows;
    counts[name] = got.rows.length;
    total[name] = got.total;
    /* ไล่ทุกหน้าแล้วยังไม่ครบ = ไฟล์นี้ใช้กู้ไม่ได้ ต้องฟ้อง ไม่ใช่บอกว่าสำเร็จ */
    if (got.total > got.rows.length) {
      trouble.push(`${name}: มี ${got.total} แถว อ่านมาได้ ${got.rows.length} แถว`);
    }
  }

  /* ทะเบียนผู้ใช้ต้องมาก่อนทุกตารางตอนกู้คืน เก็บแยกช่องไว้ไม่ปนกับตารางงาน */
  const authUsers = await readAuthUsers(admin, trouble);
  counts["auth.users"] = authUsers.length;
  total["auth.users"] = authUsers.length;

  const rows = Object.values(counts).reduce((a, b) => a + b, 0);

  /*
   * อ่านมาไม่ครบ = ไม่ส่งไฟล์ออกไปเลย (R3-01)
   *
   * ของเดิมส่งไฟล์พร้อมธง complete:false ซึ่งอ่านง่ายเฉพาะคนที่เปิดไฟล์ดู
   * คนกดปุ่มสำรองข้อมูลเห็นไฟล์ถูกดาวน์โหลดก็เข้าใจว่าเรียบร้อย
   * ไฟล์ที่กู้ไม่ได้อันตรายกว่าไม่มีไฟล์ เพราะทำให้คนเลิกหาทางสำรองทางอื่น
   */
  if (trouble.length > 0) {
    return Response.json(
      {
        ok: false,
        reason: "incomplete",
        rows,
        counts,
        total,
        trouble,
        note: "อ่านข้อมูลมาไม่ครบ จึงไม่สร้างไฟล์สำรอง — แจ้งผู้ดูแลระบบพร้อมรายการข้างบน",
      },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }

  /*
   * ลายนิ้วมือของเนื้อไฟล์ (R4-01)
   *
   * ตัวกู้คืนต้องรู้ได้ว่าไฟล์ถูกแก้หลังสำรองหรือถูกตัดกลางทาง
   * เรียงชื่อตารางก่อนเสมอ ตัวกู้คืนจึงคิดค่าเดิมได้แม้ลำดับช่องใน JSON ต่างไป
   *
   * นี่คือลายนิ้วมือ ไม่ใช่ลายเซ็น — คนที่แก้ไฟล์แล้วคิดค่าใหม่เองก็ทำได้
   * มีไว้จับไฟล์เสียกับไฟล์ที่ถูกแก้โดยไม่ตั้งใจ ถ้าต้องกันการปลอมจริงจัง
   * ต้องเก็บค่านี้ไว้ที่อื่นแยกจากไฟล์ แล้วเทียบตอนกู้
   */
  const digestBody: Record<string, unknown> = { counts, auth_users: authUsers };
  for (const name of Object.keys(tables).sort()) digestBody[`t:${name}`] = tables[name];
  const digest =
    "sha256:" + createHash("sha256").update(JSON.stringify(digestBody)).digest("hex");

  return Response.json(
    {
      ok: true,
      app: "ERP MAZ",
      kind: "database",
      /* รุ่น 3 = มีช่อง digest · ตัวกู้คืนรับรุ่น 2 ต่อได้ แต่เตือนว่าตรวจการแก้ไฟล์ไม่ได้ */
      format: 3,
      at: new Date().toISOString(),
      rows,
      counts,
      total,
      trouble,
      complete: trouble.length === 0,
      digest,
      note: "ไฟล์นี้คือข้อมูลในฐานข้อมูล ไม่รวมตัวไฟล์แนบในถังและรหัสผ่าน",
      auth_users: authUsers,
      tables,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
