import { passwordOk } from "../password-rule";
import "server-only";

import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL, hasBackend } from "./env";
import { serverSupabase } from "./server";

/*
 * งานบัญชีผู้ใช้ที่ทำเป็นฟังก์ชันใน SQL ไม่ได้
 *
 * ผู้ใช้อยู่ในระบบ auth ของ Supabase ซึ่งเขียนตรงจาก SQL ไม่ปลอดภัย
 * ต้องเรียกผ่าน Admin API ด้วยกุญแจ service role ซึ่งข้าม RLS ได้ทั้งหมด
 * กุญแจนี้จึงอยู่ฝั่งเซิร์ฟเวอร์เท่านั้น และทุกเส้นทางต้องตรวจเองว่าคนเรียกเป็นใคร
 */

/** ตัวต่อที่ข้าม RLS — ใช้เฉพาะในไฟล์นี้ */
function adminAuth() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!hasBackend || !key) return null;
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/*
 * อีเมลแฝงของบัญชี — ชื่อผู้ใช้จริงมีอักษรไทยได้ จึงใช้เป็นอีเมลตรง ๆ ไม่ได้
 *
 * ไม่คิดจากรหัสพนักงานอีกแล้ว เพราะบัญชีไม่จำเป็นต้องผูกกับพนักงาน
 * (ผู้บริหารมีบัญชีแต่ไม่มีแถวในทะเบียน · เจ้าของสั่ง 2 พ.ย. 2569)
 * ไม่มีใครต้องพิมพ์อีเมลนี้ ขอแค่ไม่ซ้ำกับใคร — ตอนล็อกอินอ่านคืนจากระบบ auth
 */
const aliasEmail = () => `acc-${crypto.randomUUID()}@maz.local`;

export type AccountResult = { ok: true; data?: unknown } | { ok: false; reason: string };

/**
 * คนที่กำลังเรียกเป็นฝ่ายบุคคลหรือไม่ — ถามฐานข้อมูลด้วยสิทธิ์ของเขาเอง ไม่เชื่อค่าใน token
 * คืนรหัสผู้ใช้ของเขาไว้ลง audit_log (รอบที่ 305) · ไม่ใช่ฝ่ายบุคคลคืน null
 */
/**
 * รหัสผู้ใช้ของคนที่ล็อกอินอยู่ — ไว้ให้ด่านจำกัดอัตรานับรายคน ไม่ใช่นับแต่ตามที่อยู่อินเทอร์เน็ต
 * ทั้งออฟฟิศออกเน็ตทางเดียวกัน ถ้านับแต่ IP คนหนึ่งเดารหัสจนเต็มโควตาแล้วคนอื่นพลอยโดนด้วย
 * (รายงานปัญหา ACT-P14 ข้อ 5)
 */
export async function callerAuthId(): Promise<string | null> {
  const sb = await serverSupabase();
  if (!sb) return null;
  return (await sb.auth.getUser()).data.user?.id ?? null;
}

/*
 * ใครสั่งงานจัดการบัญชีได้ — ฝ่ายบุคคล และผู้บริหาร
 *
 * ของเดิมรับจากฝ่ายบุคคลอย่างเดียว พอมีฝ่ายบุคคลคนเดียวและเขาแก้บัญชีตัวเองไม่ได้
 * ก็ไม่มีใครรีเซ็ตรหัสหรือแก้เมนูของบัญชีนั้นได้เลย ทั้งที่ข้อความบอกให้ "ผู้บริหารทำแทน"
 * (รายงานปัญหา HRM-P05) · ด่านจริงอยู่ที่ can_set_account ในฐานข้อมูลอีกชั้น
 */
async function hrCaller(): Promise<string | null> {
  const sb = await serverSupabase();
  if (!sb) return null;
  const [hr, ceo] = await Promise.all([
    sb.rpc("has_role", { r: "hr" }),
    sb.rpc("has_role", { r: "ceo" }),
  ]);
  if (hr.data !== true && ceo.data !== true) return null;
  return (await sb.auth.getUser()).data.user?.id ?? null;
}

/*
 * บันทึกงานจัดการบัญชี — เขียนด้วยกุญแจระบบ จึงต้องบอกเองว่าใครสั่ง (actor)
 * target เป็นช่อง uuid ของพนักงาน ใส่รหัสแบบ E05 ลงไปแล้ว insert ล้มทั้งแถว
 */
async function audit(
  admin: NonNullable<ReturnType<typeof adminAuth>>,
  actor: string,
  action: string,
  target: string,
  detail: Record<string, unknown> = {},
) {
  const { error } = await admin.from("audit_log").insert({ actor, action, target, detail });
  /* งานทำไปแล้ว ย้อนไม่ได้ แต่ห้ามเงียบ */
  if (error) console.error(`ลง audit_log (${action}) ไม่สำเร็จ:`, error.message);
}

/**
 * FIX-2 ด่านที่สอง: ฐานข้อมูลตอบด้วยสิทธิ์ของคนเรียกเองว่าแก้บัญชีนี้ได้ไหม (can_set_account)
 * - ฝ่ายบุคคลแก้/สร้าง/ลบ/รีเซ็ตบัญชีของตัวเองไม่ได้
 * - ให้หรือถอดบทบาท ceo ได้เฉพาะคนที่เป็น ceo
 * เดิมตรวจแค่ "เป็น HR" แล้วใช้กุญแจ service role เขียนต่อ HR จึงเพิ่ม ceo ให้ตัวเองแล้วอนุมัติเงินเดือนเองได้
 */
async function guardAccount(employeeId: string, roles?: string[]): Promise<string | null> {
  const sb = await serverSupabase();
  if (!sb) return "no_backend";
  const { data, error } = await sb.rpc("can_set_account", {
    p_employee: employeeId,
    p_roles: roles ?? null,
  });
  if (error) return "guard_failed";
  return (data as string | null) ?? null;
}

const IS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * พนักงานคนนี้เป็นใคร และมีบัญชีอยู่แล้วหรือยัง
 * หน้าจออ้างคนด้วยรหัสพนักงาน (E05) ส่วนฐานข้อมูลใช้ uuid — รับได้ทั้งสองแบบ
 */
async function employeeOf(admin: NonNullable<ReturnType<typeof adminAuth>>, employeeId: string) {
  const { data: emp } = await admin
    .from("employees")
    .select("id, emp_no, first_name, nick")
    .eq(IS_UUID.test(employeeId) ? "id" : "emp_no", employeeId)
    .maybeSingle();
  if (!emp) return null;
  const { data: acc } = await admin
    .from("user_accounts")
    .select("user_id")
    .eq("employee_id", emp.id)
    .maybeSingle();
  return { emp, acc };
}

/**
 * ฝ่ายบุคคลสร้างบัญชีให้พนักงานใหม่
 * บัญชีใหม่ต้องตั้งรหัสเองครั้งแรก รหัสที่ให้ไปจึงเป็นรหัสชั่วคราว
 */
export async function createAccount(input: {
  employeeId: string;
  username: string;
  roles: string[];
  tempPassword: string;
}): Promise<AccountResult> {
  const admin = adminAuth();
  if (!admin) return { ok: false, reason: "no_backend" };
  const actor = await hrCaller();
  if (!actor) return { ok: false, reason: "not_hr" };
  {
    const denied = await guardAccount(input.employeeId, input.roles);
    if (denied) return { ok: false, reason: denied };
  }

  const username = input.username.trim();
  if (!/^[^\s@]{2,40}$/.test(username)) return { ok: false, reason: "bad_username" };
  if (input.roles.length < 1 || input.roles.length > 2) return { ok: false, reason: "bad_roles" };
  /* รหัสชั่วคราวต้องผ่านกติกาเดียวกับรหัสจริง (รอบที่ 150) — ตัวสร้างอัตโนมัติผ่านอยู่แล้ว */
  if (!passwordOk(input.tempPassword)) return { ok: false, reason: "weak_password" };

  const found = await employeeOf(admin, input.employeeId);
  if (!found) return { ok: false, reason: "no_employee" };
  if (found.acc) return { ok: false, reason: "has_account" };

  const { data: created, error } = await admin.auth.admin.createUser({
    email: aliasEmail(),
    password: input.tempPassword,
    email_confirm: true,
  });
  if (error || !created.user) return { ok: false, reason: error?.message ?? "create_failed" };

  const { error: linkErr } = await admin.from("user_accounts").insert({
    user_id: created.user.id,
    employee_id: found.emp.id,
    username,
    roles: input.roles,
    must_change_password: true,
  });
  if (linkErr) {
    /* ผูกไม่สำเร็จแล้วปล่อยผู้ใช้ค้างไว้จะกลายเป็นบัญชีผี ลบทิ้งให้สะอาด */
    await admin.auth.admin.deleteUser(created.user.id);
    return { ok: false, reason: linkErr.message };
  }

  await audit(admin, actor, "create_account", found.emp.id, { username, roles: input.roles });
  return { ok: true, data: { username } };
}

/** ฝ่ายบุคคลรีเซ็ตรหัสผ่าน — บัญชีนั้นต้องตั้งรหัสใหม่ก่อนใช้งานต่อ */
export async function resetPassword(input: {
  employeeId: string;
  tempPassword: string;
}): Promise<AccountResult> {
  const admin = adminAuth();
  if (!admin) return { ok: false, reason: "no_backend" };
  const actor = await hrCaller();
  if (!actor) return { ok: false, reason: "not_hr" };
  {
    const denied = await guardAccount(input.employeeId);
    if (denied) return { ok: false, reason: denied };
  }
  /* รหัสชั่วคราวต้องผ่านกติกาเดียวกับรหัสจริง (รอบที่ 150) — ตัวสร้างอัตโนมัติผ่านอยู่แล้ว */
  if (!passwordOk(input.tempPassword)) return { ok: false, reason: "weak_password" };

  const found = await employeeOf(admin, input.employeeId);
  if (!found?.acc) return { ok: false, reason: "no_account" };

  const { error } = await admin.auth.admin.updateUserById(found.acc.user_id, {
    password: input.tempPassword,
  });
  if (error) return { ok: false, reason: error.message };

  /*
   * ห้ามคืนสถานะบัญชี — ของเดิมตั้ง status เป็น active ทุกครั้ง (รายงานปัญหา HRM-P07)
   * บัญชีที่ฝ่ายบุคคลระงับไว้ (เช่นพักงาน) จึงกลับมาเข้าระบบได้ทันทีเพียงเพราะมีคนกดรีเซ็ตรหัส
   * การปลดล็อกจากการเดารหัสอยู่ที่ locked_until ซึ่งมีหน้าปลดล็อกของตัวเองอยู่แล้ว
   */
  await admin
    .from("user_accounts")
    .update({ must_change_password: true, failed_attempts: 0 })
    .eq("user_id", found.acc.user_id);

  await audit(admin, actor, "reset_password", found.emp.id);
  return { ok: true };
}

/**
 * เจ้าตัวตั้งรหัสใหม่ — ใช้ทั้งตอนเข้าระบบครั้งแรกและตอนอยากเปลี่ยนเอง
 * ต้องล็อกอินอยู่แล้ว จึงเปลี่ยนผ่าน session ของตัวเอง ไม่ใช่กุญแจ service role
 */
export async function setOwnPassword(
  newPassword: string,
  /* รหัสเดิม — หน้าโปรไฟล์ส่งมาด้วย ตอนตั้งรหัสครั้งแรก (/set-password) ไม่มี */
  currentPassword = "",
): Promise<AccountResult> {
  const sb = await serverSupabase();
  const admin = adminAuth();
  if (!sb || !admin) return { ok: false, reason: "no_backend" };
  /* ตรวจชุดเดียวกับหน้าจอ (รอบที่ 150) — ซ่อนปุ่มอย่างเดียวไม่พอ ยิงคำสั่งตรงยังตั้งรหัสง่าย ๆ ได้ */
  if (!passwordOk(newPassword)) return { ok: false, reason: "weak_password" };

  const { data: me } = await sb.auth.getUser();
  if (!me.user) return { ok: false, reason: "not_signed_in" };

  /*
   * ต้องมีรหัสเดิมเสมอ ยกเว้นตอนถูกบังคับให้ตั้งรหัสใหม่ (รอบที่ 305)
   * ธงอ่านจากฐานข้อมูล ไม่ใช่จากคำขอ — ของเดิมแค่ไม่ส่งรหัสเดิมมาก็ข้ามการตรวจได้
   */
  const { data: flag } = await admin
    .from("user_accounts")
    .select("must_change_password")
    .eq("user_id", me.user.id)
    .maybeSingle();
  const forced = (flag as { must_change_password?: boolean } | null)?.must_change_password === true;
  if (!forced && !currentPassword) return { ok: false, reason: "need_current" };

  /*
   * ส่งรหัสเดิมมาด้วย = ต้องถูกจริงก่อนจึงเปลี่ยนให้
   * ตรวจด้วยตัวต่อชั่วคราว (ไม่เก็บ session) จะได้ไม่เตะ session ที่ผู้ใช้ถืออยู่
   * เครื่องที่เปิดค้างไว้แล้วมีคนมาเปลี่ยนรหัสผ่านต่อหน้าจึงทำไม่ได้
   */
  if (currentPassword) {
    if (!me.user.email) return { ok: false, reason: "no_account" };
    const probe = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: wrong } = await probe.auth.signInWithPassword({
      email: me.user.email,
      password: currentPassword,
    });
    if (wrong) return { ok: false, reason: "bad_current" };
  }

  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) return { ok: false, reason: error.message };

  /* ปลดธง "ต้องตั้งรหัสใหม่" — คอลัมน์นี้เจ้าตัวแก้เองไม่ได้ จึงต้องผ่านฝั่งเซิร์ฟเวอร์ */
  await admin.from("user_accounts").update({ must_change_password: false }).eq("user_id", me.user.id);
  return { ok: true };
}

/**
 * ลบบัญชีเข้าระบบของพนักงานคนนี้ — ลบแค่บัญชี ไม่ใช่ลบคน
 * พนักงานยังอยู่ในทะเบียน เวลาทำงานและเงินเดือนไม่หาย (BR-02)
 * ลบผู้ใช้ในระบบ auth แล้วแถวใน user_accounts หายตามเอง (on delete cascade)
 */
export async function removeAccount(input: { employeeId: string }): Promise<AccountResult> {
  const admin = adminAuth();
  if (!admin) return { ok: false, reason: "no_backend" };
  const actor = await hrCaller();
  if (!actor) return { ok: false, reason: "not_hr" };
  {
    const denied = await guardAccount(input.employeeId);
    if (denied) return { ok: false, reason: denied };
  }

  const found = await employeeOf(admin, input.employeeId);
  if (!found?.acc) return { ok: false, reason: "no_account" };

  const { error } = await admin.auth.admin.deleteUser(found.acc.user_id);
  if (error) return { ok: false, reason: error.message };

  await audit(admin, actor, "delete_account", found.emp.id);
  return { ok: true };
}

/** เปลี่ยนบทบาทที่บัญชีนี้เข้าใช้ได้ — คนควบสองตำแหน่งได้สองบทบาท */
export async function setAccountRoles(input: {
  employeeId: string;
  roles: string[];
}): Promise<AccountResult> {
  const admin = adminAuth();
  if (!admin) return { ok: false, reason: "no_backend" };
  const actor = await hrCaller();
  if (!actor) return { ok: false, reason: "not_hr" };
  {
    const denied = await guardAccount(input.employeeId, input.roles);
    if (denied) return { ok: false, reason: denied };
  }
  if (input.roles.length < 1 || input.roles.length > 2) return { ok: false, reason: "bad_roles" };

  const found = await employeeOf(admin, input.employeeId);
  if (!found?.acc) return { ok: false, reason: "no_account" };

  const { error } = await admin
    .from("user_accounts")
    .update({ roles: input.roles })
    .eq("user_id", found.acc.user_id);
  if (error) return { ok: false, reason: error.message };

  await audit(admin, actor, "set_account_roles", found.emp.id, { roles: input.roles });
  return { ok: true };
}

/** ระงับหรือคืนสิทธิ์บัญชี — ระงับแล้วหน้าเข้าสู่ระบบจะไม่ให้ผ่าน */
export async function setAccountStatus(input: {
  employeeId: string;
  status: "active" | "suspended";
}): Promise<AccountResult> {
  const admin = adminAuth();
  if (!admin) return { ok: false, reason: "no_backend" };
  const actor = await hrCaller();
  if (!actor) return { ok: false, reason: "not_hr" };
  {
    const denied = await guardAccount(input.employeeId);
    if (denied) return { ok: false, reason: denied };
  }

  const found = await employeeOf(admin, input.employeeId);
  if (!found?.acc) return { ok: false, reason: "no_account" };

  const { error } = await admin
    .from("user_accounts")
    .update({
      status: input.status,
      /* คืนสิทธิ์แล้วต้องล้างจำนวนครั้งที่กรอกรหัสผิด ไม่งั้นโดนระงับซ้ำทันที */
      ...(input.status === "active" ? { failed_attempts: 0 } : {}),
    })
    .eq("user_id", found.acc.user_id);
  if (error) return { ok: false, reason: error.message };

  await audit(admin, actor, "set_account_status", found.emp.id, { status: input.status });
  return { ok: true };
}
