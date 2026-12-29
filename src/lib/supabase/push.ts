import "server-only";

import webpush from "web-push";
import { lineOf, lineSay, mentionLine } from "../line/send";
import type { PushPayload } from "../push-scenarios";
import { adminSupabase, serverSupabase } from "./server";
import { APP_URL } from "../app-url";

/*
 * แจ้งเตือนเข้าเครื่อง (Web Push) — ฝั่งเซิร์ฟเวอร์
 *
 * เครื่องของผู้ใช้ลงทะเบียน endpoint ไว้ในตาราง push_devices แล้วเซิร์ฟเวอร์
 * ส่งข้อความเข้าเครื่องผ่านบริการของเจ้าของเบราว์เซอร์ (FCM ของ Chrome ·
 * Mozilla autopush · Apple Push ของ Safari) โดยเซ็นด้วยกุญแจ VAPID คู่เดียว
 * ของระบบนี้ บริการเหล่านั้นจึงรู้ว่าใครเป็นคนส่งและปฏิเสธคนอื่นได้
 *
 * ของเดิมงานนี้อยู่ที่ตัวส่งทดสอบบนคอมที่ /__push/* (ลบทิ้งแล้ว 17 พ.ย. 2569)
 * ซึ่งต้องรันเองและถือกุญแจของตัวเอง เปิดระบบตามปกติจึงไม่มีทางส่งถึงมือถือได้
 *
 * กุญแจลับอยู่ใน VAPID_PRIVATE_KEY ห้ามหลุดไปฝั่งเบราว์เซอร์
 * (ไฟล์นี้ import "server-only" ไว้ เผลอ import จากฝั่ง client แล้ว build พัง)
 */

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "";
const SUBJECT = process.env.VAPID_SUBJECT || "mailto:admin@maz.local";

/** มีกุญแจครบไหม — ไม่ครบก็ส่งไม่ได้ และหน้าจอต้องบอกเหตุ ไม่ใช่เงียบ */
export const hasPush = Boolean(PUBLIC_KEY && PRIVATE_KEY);

if (hasPush) webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);

export function pushPublicKey() {
  return PUBLIC_KEY;
}

export const PUSH_REASON: Record<string, string> = {
  no_push: "ระบบยังไม่ได้ตั้งกุญแจแจ้งเตือน",
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  no_account: "บัญชีนี้ยังไม่ผูกกับพนักงาน — แจ้งฝ่ายบุคคล",
  bad_subscription: "ข้อมูลเครื่องไม่ครบ",
  no_device: "เครื่องนี้ยังไม่ได้เปิดรับแจ้งเตือน",
  /* ยังไม่ได้เข้าสู่ระบบ — ของเดิมตอบ no_account ปนกับบัญชีที่ไม่มีทะเบียนพนักงาน (ACT-P13) */
  no_session: "เข้าสู่ระบบก่อน แล้วจึงเปิดรับแจ้งเตือนบนเครื่องนี้",
  device_busy: "เครื่องนี้ยังเปิดรับแจ้งเตือนในชื่อบัญชีก่อนหน้า ลองใหม่อีกครั้ง",
};

type Sub = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

/** รหัสพนักงานของคนที่ยิงคำขอนี้มา — ถามฐานข้อมูลด้วยสิทธิ์ของเขาเอง */
async function myEmployeeId() {
  const sb = await serverSupabase();
  if (!sb) return null;
  const { data } = await sb.rpc("my_employee_id");
  return typeof data === "string" && data ? data : null;
}

/*
 * บัญชีเข้าระบบของคนที่ยิงคำขอนี้มา (รายงานปัญหา ACT-P05)
 * บัญชีผู้บริหารตั้งใจไม่ผูกทะเบียนพนักงาน จึงไม่มี employee_id ให้ใช้
 * เครื่องรับแจ้งเตือนของเขาผูกกับบัญชีแทน (push_devices.user_id · รอบที่ 342)
 */
async function myUserId() {
  const sb = await serverSupabase();
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data.user?.id ?? null;
}

export type PushResult = { ok: true; sent?: number } | { ok: false; reason: string };

/**
 * จำเครื่องนี้ไว้ว่ารับแจ้งเตือนได้
 * บันทึกผ่าน session ของผู้ใช้เอง RLS จึงกันไม่ให้ลงทะเบียนในชื่อคนอื่น
 * endpoint เป็น unique — เครื่องเดิมลงซ้ำก็ทับรายการเดิม ไม่เกิดแถวซ้ำ
 */
export async function saveDevice(subscription: Sub, label: string): Promise<PushResult> {
  const endpoint = subscription?.endpoint ?? "";
  const p256dh = subscription?.keys?.p256dh ?? "";
  const auth = subscription?.keys?.auth ?? "";
  if (!endpoint || !p256dh || !auth) return { ok: false, reason: "bad_subscription" };

  const sb = await serverSupabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  /* แยก "ยังไม่ได้เข้าสู่ระบบ" ออกจาก "บัญชีไม่มีทะเบียนพนักงาน" — คำแนะนำคนละเรื่อง (ACT-P13) */
  const { data: who } = await sb.auth.getUser();
  if (!who.user) return { ok: false, reason: "no_session" };
  const uid = who.user.id;
  /* บัญชีที่ไม่มีทะเบียนพนักงาน (ผู้บริหาร) ลงทะเบียนเครื่องในชื่อบัญชีได้ (ACT-P05) */
  const me = await myEmployeeId();

  /*
   * เครื่องเดียวกันเปลี่ยนมือผู้ใช้ (ACT-P06)
   * endpoint เป็นของเบราว์เซอร์เครื่องนี้ ไม่ใช่ของคน — คนก่อนออกจากระบบโดยไม่ปิดรับแจ้งเตือน
   * แถวเดิมจึงค้างในชื่อเขา และนโยบาย device_own ให้แก้ได้เฉพาะแถวของตัวเอง
   * upsert ของคนใหม่จึงถูกตีกลับเป็นข้อความอังกฤษจากฐานข้อมูล
   * ที่นี่เป็นฝั่งเซิร์ฟเวอร์ และคำขอนี้ถือ endpoint+กุญแจของเครื่องมาด้วย (พิสูจน์ว่าเป็นเครื่องนี้จริง)
   * จึงยกแถวเก่าออกด้วยกุญแจระบบก่อน แล้วค่อยลงใหม่ในชื่อคนที่เข้าระบบอยู่
   */
  const admin = adminSupabase();
  if (admin) await admin.from("push_devices").delete().eq("endpoint", endpoint).neq("user_id", uid);

  const { error } = await sb
    .from("push_devices")
    .upsert(
      {
        employee_id: me,
        user_id: uid,
        endpoint,
        p256dh,
        auth_key: auth,
        label: label.slice(0, 80),
        last_seen: new Date().toISOString(),
      },
      { onConflict: "endpoint" },
    );
  if (!error) return { ok: true };
  /* อย่าโยนข้อความภาษาอังกฤษจากฐานข้อมูลขึ้นหน้าจอ (ACT-P06) */
  return { ok: false, reason: error.code === "42501" ? "device_busy" : "save_failed" };
}

/** เลิกรับแจ้งเตือนบนเครื่องนี้ */
export async function dropDevice(endpoint: string): Promise<PushResult> {
  const sb = await serverSupabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  const { error } = await sb.from("push_devices").delete().eq("endpoint", endpoint);
  return error ? { ok: false, reason: "drop_failed" } : { ok: true };
}

type DeviceRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth_key: string;
  employee_id: string | null;
  user_id: string | null;
};

/*
 * ค่าตั้งค่าแจ้งเตือนของผู้รับ (รายงานปัญหา ACT-P07)
 *
 * ของเดิมฝั่งเซิร์ฟเวอร์ส่งด้วยรูปแบบตายตัว ไม่เคยอ่านตาราง notify_settings เลย
 * สวิตช์ "เสียง" "สั่น" และเรื่อง "ผลอนุมัติใบลา" ในหน้าโปรไฟล์จึงปิดไปก็เท่านั้น
 * อ่านด้วยกุญแจระบบ เพราะคนส่งไม่ใช่เจ้าของค่าตั้งค่า (RLS ให้เห็นแต่ของตัวเอง)
 */
type Prefs = { on: boolean; channels: Record<string, Record<string, boolean>> };

async function prefsOf(ids: string[]): Promise<Record<string, Prefs>> {
  const sv = adminSupabase();
  if (!sv || ids.length === 0) return {};
  const { data } = await sv.from("notify_settings").select("employee_id, data").in("employee_id", ids);
  const out: Record<string, Prefs> = {};
  for (const row of (data ?? []) as { employee_id: string; data: unknown }[]) {
    const d = (row.data ?? {}) as Partial<Prefs>;
    out[row.employee_id] = {
      on: d.on !== false,
      channels: (d.channels ?? {}) as Record<string, Record<string, boolean>>,
    };
  }
  return out;
}

/** ช่องทางนี้เปิดอยู่ไหมสำหรับเรื่องนี้ — ไม่เคยตั้งค่าถือว่าเปิด */
function chanOn(p: Prefs | undefined, event: string | undefined, chan: string): boolean {
  if (!p || !event) return true;
  return p.channels[event]?.[chan] ?? true;
}

/**
 * ส่งเข้าทุกเครื่องของพนักงานกลุ่มนี้
 * ใช้กุญแจระบบอ่านรายชื่อเครื่อง เพราะคนส่งไม่ใช่เจ้าของเครื่อง (RLS ให้เห็นแต่ของตัวเอง)
 * ตอบ 404/410 = เครื่องถอนสิทธิ์หรือลบแอปแล้ว เก็บไว้ก็ส่งไม่ถึงอีก ลบทิ้ง
 */
export async function pushToEmployees(ids: string[], payload: Omit<PushPayload, "sentAt">): Promise<PushResult> {
  return pushTo({ employees: ids, users: [] }, payload);
}

/**
 * ส่งเข้าเครื่องของพนักงานกลุ่มนี้ และของบัญชีกลุ่มนี้
 * บัญชีที่ไม่มีทะเบียนพนักงาน (ผู้บริหาร) มีเครื่องผูกกับบัญชีอย่างเดียว (ACT-P05)
 */
export async function pushTo(
  target: { employees: string[]; users: string[] },
  payload: Omit<PushPayload, "sentAt">,
): Promise<PushResult> {
  if (!hasPush) return { ok: false, reason: "no_push" };
  const sv = adminSupabase();
  if (!sv) return { ok: false, reason: "no_backend" };
  const ids = target.employees.filter(Boolean);
  const users = target.users.filter(Boolean);
  if (ids.length === 0 && users.length === 0) return { ok: false, reason: "no_device" };

  const or: string[] = [];
  if (ids.length) or.push(`employee_id.in.(${ids.join(",")})`);
  if (users.length) or.push(`user_id.in.(${users.join(",")})`);
  const { data } = await sv
    .from("push_devices")
    .select("id, endpoint, p256dh, auth_key, employee_id, user_id")
    .or(or.join(","));
  const devices = (data ?? []) as DeviceRow[];
  if (devices.length === 0) return { ok: false, reason: "no_device" };

  /*
   * ทำตามค่าตั้งค่าของผู้รับแต่ละคน (รายงานปัญหา ACT-P07)
   *   สวิตช์ใหญ่ปิด / ป๊อปอัปของเรื่องนี้ปิด → ไม่ส่งเข้าเครื่องเขาเลย
   *   สั่นปิด → ไม่ส่งรูปแบบสั่นไปด้วย
   *   เสียงปิด → silent (เว็บไม่มีทางปิดเฉพาะเสียง · Android ห้าม silent คู่กับ vibrate)
   */
  const prefs = await prefsOf(devices.map((d) => d.employee_id).filter((x): x is string => Boolean(x)));
  const bodyFor = new Map<string, string>();
  const sentAt = Date.now();
  const bodyOf = (who: string): string | null => {
    const hit = bodyFor.get(who);
    if (hit !== undefined) return hit || null;
    const p = prefs[who];
    if (p && !p.on) {
      bodyFor.set(who, "");
      return null;
    }
    if (!chanOn(p, payload.event, "popup")) {
      bodyFor.set(who, "");
      return null;
    }
    const buzz = chanOn(p, payload.event, "vibrate");
    const sound = chanOn(p, payload.event, "sound");
    const made = JSON.stringify({
      ...payload,
      sentAt,
      vibrate: buzz ? payload.vibrate : undefined,
      /* ช่วงพักกลางวันสั่งเงียบมาเป็น false ชัด ๆ ได้ — ?? จึงใช้ไม่ได้ ต้องเทียบ true ตรง ๆ */
      silent: payload.silent === true || (!sound && !buzz),
    });
    bodyFor.set(who, made);
    return made;
  };
  const dead: string[] = [];
  const failed: string[] = [];
  let sent = 0;

  await Promise.all(
    devices.map(async (d) => {
      /* ค่าตั้งค่าแจ้งเตือนเก็บตามพนักงาน — บัญชีที่ไม่มีทะเบียนใช้ค่าตั้งต้น */
      const body = bodyOf(d.employee_id ?? `user:${d.user_id ?? ""}`);
      /* เจ้าของเครื่องปิดเรื่องนี้ไว้ — ไม่ส่ง ไม่นับว่าพลาด */
      if (!body) return;
      try {
        /* high = ปลุกเครื่องที่ล็อกจออยู่ให้ขึ้นทันที · TTL 1 ชม. เผื่อเครื่องไม่มีเน็ตชั่วคราว */
        await webpush.sendNotification(
          { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth_key } },
          body,
          { TTL: 3600, urgency: "high" },
        );
        sent += 1;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) dead.push(d.id);
        else failed.push(String((e as { body?: string; message?: string }).body ?? (e as Error).message).slice(0, 120));
      }
    }),
  );

  if (dead.length) await sv.from("push_devices").delete().in("id", dead);
  /* ทุกคนปิดเรื่องนี้ไว้ — เป็นไปตามที่เขาตั้ง ไม่ใช่ความผิดพลาด (ACT-P07) */
  if (sent === 0 && failed.length === 0 && [...bodyFor.values()].every((v) => !v))
    return { ok: true, sent: 0 };
  /* ส่งไม่ถึงเครื่องไหนเลย ต้องบอกเหตุ ไม่ใช่ตอบว่าสำเร็จแล้วเงียบ */
  if (sent === 0) return { ok: false, reason: failed[0] ?? "no_device" };
  return { ok: true, sent };
}

/** ส่งเข้าเครื่องของตัวเอง — ปุ่มทดสอบในหน้าโปรไฟล์ใช้ทางนี้ */
export async function pushToMe(payload: Omit<PushPayload, "sentAt">): Promise<PushResult> {
  const me = await myEmployeeId();
  if (me) return pushToEmployees([me], payload);
  /* บัญชีที่ไม่มีทะเบียนพนักงาน — เครื่องผูกกับบัญชี (ACT-P05) */
  const uid = await myUserId();
  if (!uid) return { ok: false, reason: "no_session" };
  return pushTo({ employees: [], users: [uid] }, payload);
}

/* ── แจ้งเตือนตามเหตุการณ์จริงของระบบ ────────────────────────────── */

type Kind = "leave" | "ot" | "expense";

const TABLE: Record<Kind, string> = {
  leave: "leave_requests",
  ot: "ot_requests",
  expense: "expense_claims",
};

const DOC: Record<Kind, string> = { leave: "ใบลา", ot: "ใบขอโอที", expense: "ใบเบิกค่าใช้จ่าย" };

/** หน้าที่เปิดเมื่อกดแจ้งเตือน — ผู้อนุมัติไปที่คิวงาน ผู้ยื่นไปที่ใบของตัวเอง */
const MINE: Record<Kind, string> = { leave: "/leave", ot: "/ot", expense: "/expense" };

/**
 * บัญชีที่ถือบทบาทนี้อยู่ — ใช้กุญแจระบบ เพราะคนยื่นอ่านบัญชีคนอื่นไม่ได้ (RLS)
 *
 * คืนทั้งรหัสพนักงานและรหัสบัญชี (รายงานปัญหา ACT-P05)
 * ของเดิมคัดทิ้งบัญชีที่ไม่มี employee_id บัญชีผู้บริหารจึงหลุดจากรายชื่อผู้รับทุกครั้ง
 * ใบที่รอผู้บริหารอนุมัติเลยไม่เคยเด้งเข้าเครื่องเขา
 */
async function accountsWithRole(role: string): Promise<{ employees: string[]; users: string[] }> {
  const sv = adminSupabase();
  if (!sv || !role) return { employees: [], users: [] };
  const { data } = await sv
    .from("user_accounts")
    .select("user_id, employee_id, roles, status")
    .eq("status", "active");
  const rows = ((data ?? []) as { user_id: string; employee_id: string | null; roles: string[] | null }[])
    .filter((a) => (a.roles ?? []).includes(role));
  return {
    employees: rows.map((a) => a.employee_id).filter((x): x is string => Boolean(x)),
    /* บัญชีที่ไม่มีทะเบียนพนักงานต้องส่งทางบัญชี ส่วนคนที่มีทะเบียนส่งทางพนักงานพอ ไม่ต้องซ้ำ */
    users: rows.filter((a) => !a.employee_id).map((a) => a.user_id),
  };
}

/** จองสิทธิ์ส่งของคู่ (ใบ, สถานะ) นี้ — จองได้แปลว่ายังไม่มีใครส่ง */
/*
 * ปิดงานในคิวของฐานข้อมูล (push_outbox) — ฐานข้อมูลยิงมาแล้วรอให้ปลายทางบอกว่าจบ
 * ถ้าไม่มีใครบอก ฐานข้อมูลจะยิงซ้ำทุกนาที เพราะการยิงพลาดเงียบ ๆ เคยทำให้แจ้งเตือนหาย
 * เรียกด้วยกุญแจระบบเสมอ ผู้ใช้ทั่วไปไม่มีสิทธิ์แตะคิวนี้
 */
async function markDone(docId: string, status: string) {
  const sv = adminSupabase();
  if (!sv) return;
  await sv.rpc("push_done", { p_doc: docId, p_status: status });
}

async function claimSend(docId: string, status: string): Promise<boolean> {
  const sv = adminSupabase();
  if (!sv) return true;
  const { error } = await sv.from("push_sent").insert({ doc_id: docId, status });
  /* ชนกุญแจหลัก = มีคนส่งไปแล้ว */
  return !error;
}

async function nameOf(employeeId: string): Promise<string> {
  const sv = adminSupabase();
  if (!sv) return "";
  const { data } = await sv
    .from("employees")
    .select("first_name, last_name")
    .eq("id", employeeId)
    .maybeSingle();
  const e = data as { first_name: string; last_name: string } | null;
  return e ? `${e.first_name} ${e.last_name}`.trim() : "";
}

/**
 * แจ้งเตือนตามสถานะของใบใบหนึ่ง
 *
 * อ่านใบด้วยสิทธิ์ของคนที่เรียก (RLS) ก่อนเสมอ — ใบที่เขาไม่มีสิทธิ์เห็น ก็สั่งแจ้งเตือนไม่ได้
 * แล้วดูสถานะจริงในฐานข้อมูลเป็นตัวตัดสินว่าจะส่งอะไร ไม่เชื่อสิ่งที่หน้าจอบอกมา
 *   รออนุมัติ      → เข้าเครื่องของผู้อนุมัติตามบทบาทที่ตรึงไว้บนใบ
 *   อนุมัติ/ตีกลับ → เข้าเครื่องของผู้ยื่น
 * ไม่ส่งเข้าเครื่องของคนที่เป็นต้นเหตุเอง — เพิ่งกดเองกับมือ ไม่ต้องเตือน
 */
/*
 * ข้อความเดียวกับที่เด้งบนเครื่อง แต่เขียนให้อ่านรู้เรื่องในกลุ่ม
 * แท็กรายคนเฉพาะคนที่ผูกบัญชี LINE ไว้แล้ว คนที่ยังไม่ผูกใส่เป็นชื่อธรรมดา
 */
async function sayOnLine(title: string, body: string, url: string, to: string[]) {
  const sb = adminSupabase();
  if (!sb || to.length === 0) return;
  const { data } = await sb.from("employees").select("id, first_name, nick").in("id", to);
  const people = (data ?? []) as { id: string; first_name: string | null; nick: string | null }[];
  const line = await lineOf(to);
  const who = people.map((p) => ({
    name: (p.nick || p.first_name || "").trim(),
    lineUserId: line[p.id] ?? null,
  })).filter((p) => p.name);

  const names = mentionLine(who);
  const text = `${title}
${body}${names ? `
ถึง: ${names}` : ""}
${APP_URL}${url}`;
  await lineSay(text, who);
}

export async function notifyDoc(kind: Kind, id: string, asSystem = false): Promise<PushResult> {
  if (!hasPush) return { ok: false, reason: "no_push" };
  /*
   * asSystem = คำขอมาจากฐานข้อมูลเอง (ทริกเกอร์) ไม่ใช่จากเบราว์เซอร์ของใคร จึงไม่มี session ให้ใช้
   * ทางนั้นผ่านการตรวจกุญแจลับมาแล้วที่ชั้น route
   */
  const sb = asSystem ? adminSupabase() : await serverSupabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  if (!TABLE[kind] || !id) return { ok: false, reason: "bad_doc" };

  const { data, error } = await sb
    .from(TABLE[kind])
    /* เวลาตัดสินและเวลาที่ถูกย้อน — ใช้แยก "รอบ" ของการตัดสิน (รายงานปัญหา APV-P18) */
    .select("id, no, employee_id, status, approver_role, decided_at, undone_at")
    .eq("id", id)
    .maybeSingle();
  const doc = data as
    | {
        id: string;
        no: string | null;
        employee_id: string;
        status: string;
        approver_role: string;
        decided_at: string | null;
        undone_at: string | null;
      }
    | null;
  if (!doc) {
    /*
     * ใบไม่มีอยู่แล้ว — ยิงซ้ำอีกกี่ครั้งก็ไม่เจอ ปิดงานในคิวทิ้งเลย
     *
     * เฉพาะทางของระบบ ซึ่งอ่านด้วยกุญแจระบบจึงแปลว่าไม่มีจริง (รอบที่ 305)
     * ทางของผู้ใช้อ่านผ่าน RLS "ไม่เจอ" อาจแปลว่าไม่มีสิทธิ์เห็นเท่านั้น
     * ของเดิมปิดคิวให้เหมือนกัน ใครรู้ uuid ของใบคนอื่นก็ลบการแจ้งเตือนของเขาได้
     */
    if (asSystem && !error) await sb.rpc("push_drop", { p_doc: id });
    return { ok: false, reason: "no_doc" };
  }

  /*
   * กันส่งซ้ำ — เรื่องเดียวกันมาได้สองทาง (หน้าจอบอกหลังกด และทริกเกอร์ของฐานข้อมูล)
   * ใครจองคู่ (ใบ, รอบ) นี้ได้ก่อนเป็นคนส่ง อีกทางเงียบไป เครื่องปลายทางจึงไม่สั่นสองรอบ
   *
   * "รอบ" = สถานะ + เวลาที่ตัดสิน/ถูกย้อน (รายงานปัญหา APV-P18)
   * ของเดิมจองคู่ (ใบ, สถานะ) ไว้ถาวร พอผู้อนุมัติย้อนแล้วตัดสินใหม่เป็นผลเดิม
   * กุญแจเดิมกันการส่งของรอบใหม่ทั้งหมด ผู้ยื่นจึงไม่ได้รับแจ้งเตือนอีกเลย
   */
  const round = `${doc.status}@${doc.decided_at ?? doc.undone_at ?? ""}`;
  if (!(await claimSend(doc.id, round))) {
    /* อีกทางส่งไปแล้ว งานนี้จบแล้วเหมือนกัน ไม่ต้องให้ฐานข้อมูลยิงซ้ำ */
    await markDone(doc.id, doc.status);
    return { ok: true, sent: 0 };
  }

  const me = asSystem ? null : await myEmployeeId();
  /* ไม่ส่งกลับเข้าเครื่องคนที่เพิ่งกดเอง — บัญชีที่ไม่มีทะเบียนต้องเทียบด้วยรหัสบัญชี (ACT-P05) */
  const myUid = asSystem ? null : await myUserId();
  const who = await nameOf(doc.employee_id);
  const label = DOC[kind];
  const no = doc.no ?? "";

  let to: string[] = [];
  /* บัญชีที่ไม่มีทะเบียนพนักงาน (ผู้บริหาร) — ส่งทางบัญชี (ACT-P05) */
  let toUsers: string[] = [];
  let title = "";
  let body = "";
  let url = "";

  if (doc.status === "pending") {
    const recv = await accountsWithRole(doc.approver_role);
    to = recv.employees;
    toUsers = recv.users;
    title = doc.undone_at ? `${label}ถูกดึงกลับมารออนุมัติ` : `${label}รออนุมัติ`;
    body = `${who} ยื่น${label} ${no}`.trim();
    url = `/approvals?kind=${kind}&find=${encodeURIComponent(no)}`;
  } else if (doc.status === "approved" || doc.status === "rejected") {
    to = [doc.employee_id];
    title = doc.status === "approved" ? `${label}ได้รับอนุมัติ` : `${label}ถูกตีกลับ`;
    body = no ? `${label} ${no}` : label;
    url = `${MINE[kind]}?find=${encodeURIComponent(no)}`;
  } else {
    return { ok: false, reason: "no_event" };
  }

  const list = to.filter((x) => x && x !== me);
  const users = toUsers.filter((x) => x && x !== myUid);
  if (list.length === 0 && users.length === 0) {
    await markDone(doc.id, doc.status);
    return { ok: true, sent: 0 };
  }

  /*
   * ส่งเข้ากลุ่ม LINE ควบคู่ไปด้วย (ทีมสรุป 4 ธ.ค. 2569 · รอบที่ 262)
   * ไม่ใช่แทนที่กระดิ่ง และไม่ให้ความล้มเหลวของ LINE ทำให้แจ้งเตือนในแอปพัง
   * ยังไม่ได้ใส่กุญแจหรือยังไม่ได้เชิญบอทเข้ากลุ่ม = เงียบไปเฉย ๆ
   */
  void sayOnLine(title, body, url, list).catch(() => {});

  const res = await pushTo({ employees: list, users }, {
    id: `${kind}-${doc.id}-${round}`,
    title,
    body,
    url,
    /* tag เดียวกันของใบเดิมทับกัน ไม่ให้ขึ้นซ้อนกันหลายใบ */
    tag: `maz-${kind}-${doc.id}`,
    level: doc.status === "rejected" ? "late" : "info",
    /* "ผลอนุมัติใบลา" เป็นเรื่องหนึ่งในหน้าตั้งค่าแจ้งเตือน — ผูกคีย์ไว้ให้ทำตามสวิตช์ได้ (ACT-P07)
       ใบโอทีกับใบเบิกยังไม่มีเรื่องของตัวเองในหน้านั้น จึงทำตามแค่สวิตช์ใหญ่ */
    event: kind === "leave" && doc.status !== "pending" ? "leave" : undefined,
    vibrate: [80, 40, 80],
  });

  /*
   * ถูกดึงกลับมารออนุมัติ — ผู้ยื่นต้องรู้ด้วย (รายงานปัญหา APV-P18)
   * ส่งแยกใบเพราะลิงก์คนละหน้า ผู้อนุมัติไปคิวงาน ผู้ยื่นไปใบของตัวเอง
   */
  if (doc.undone_at && doc.employee_id !== me) {
    void pushTo({ employees: [doc.employee_id], users: [] }, {
      id: `${kind}-${doc.id}-undone-${doc.undone_at}`,
      title: `${label}ถูกดึงกลับมารออนุมัติ`,
      body: no ? `${label} ${no} — ผู้อนุมัติยกเลิกการอนุมัติ` : label,
      url: `${MINE[kind]}?find=${encodeURIComponent(no)}`,
      tag: `maz-${kind}-${doc.id}-undone`,
      level: "late",
      vibrate: [80, 40, 80],
    }).catch(() => {});
  }

  /* ปลายทางยังไม่ได้เปิดรับแจ้งเตือนบนเครื่องไหนเลย — เป็นเรื่องปกติ ไม่ใช่ความผิดพลาด
     (ถ้าตอบเป็นข้อผิดพลาด จะมีบรรทัดแดงใน console ทุกครั้งที่มีคนยื่นใบ) */
  const noDevice = !res.ok && res.reason === "no_device";
  if (res.ok || noDevice) await markDone(doc.id, doc.status);
  return noDevice ? { ok: true, sent: 0 } : res;
}

/**
 * เซิร์ฟเวอร์รู้จักเครื่องนี้ไหม
 * เบราว์เซอร์จำ subscription ไว้เองแม้แถวในฐานข้อมูลจะหายไปแล้ว (ฝ่ายบุคคลลบ กู้ฐานข้อมูล ฯลฯ)
 * ถ้าไม่ถามก็จะขึ้นว่า "เปิดรับแจ้งเตือนแล้ว" ทั้งที่ไม่มีอะไรส่งถึงอีกเลย
 */
export async function knowsDevice(endpoint: string): Promise<boolean> {
  const sb = await serverSupabase();
  if (!sb || !endpoint) return false;
  const { data } = await sb.from("push_devices").select("id").eq("endpoint", endpoint).maybeSingle();
  return Boolean(data);
}
