import "server-only";

import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, hasBackend } from "./supabase/env";

/*
 * จำกัดอัตราเรียก API (SEC-04 · รอบความปลอดภัยที่ 2)
 *
 * ของเดิมไม่มีการจำกัดเลยทั้งระบบ ใครก็ยิง /api/review, /api/ocr/bill,
 * /api/push/* หรือ /api/login รัวได้เท่าที่เครื่องรับได้
 *
 * ตัวนับอยู่ในฐานข้อมูล ไม่ใช่ในหน่วยความจำของ process
 *   แอปอยู่บน Vercel ซึ่งรันหลายตัวพร้อมกันและตายทิ้งได้ตลอดเวลา
 *   ตัวนับในหน่วยความจำจะนับแยกกันต่อเครื่อง คนยิงแค่กระจายคำขอก็หลุดไปเฉย ๆ
 *   และ deploy ใหม่ทีเดียวตัวนับก็ศูนย์หมด
 */

const admin = () => {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!hasBackend || !key) return null;
  return createClient(SUPABASE_URL, key, { auth: { persistSession: false } });
};

/*
 * หาที่มาของคำขอ — เชื่อเฉพาะตัวแทนที่เรารู้จัก (R4-05)
 *
 * ส่วนหัวทุกตัวที่บอก "ที่อยู่ของผู้เรียก" ล้วนเป็นข้อความที่ผู้เรียกใส่มาเองได้
 * ค่าพวกนี้เชื่อถือได้ต่อเมื่อมีตัวแทนด้านหน้า "เขียนทับ" ให้ทุกคำขอเท่านั้น
 * ถ้าไม่มีตัวแทนด้านหน้า แล้วยังอ่านส่วนหัวต่อไป คนยิงก็สลับเลขหนีด่านได้ทุกครั้ง
 * (พิสูจน์แล้วตอนตรวจรอบ 4: สลับ x-real-ip 8 ครั้ง ได้ 8 ถังแยกกันทันที)
 *
 * โหมดที่รองรับ — เลือกด้วยตัวแปร TRUSTED_PROXY
 *   vercel  เชื่อแค่ x-vercel-forwarded-for ซึ่ง Vercel เขียนเองทุกคำขอ
 *           ค่าที่ผู้เรียกใส่มาในชื่อนี้ถูกเขียนทับที่ขอบเครือข่ายก่อนถึงโค้ดเรา
 *           ส่วนหัวอื่นไม่อ่านเลย เพราะไม่มีใครรับประกันว่าใครเขียน
 *   proxy   อยู่หลังตัวแทนของตัวเอง (nginx, Cloudflare) ที่เขียน x-real-ip
 *           หรือเติมต่อท้าย x-forwarded-for ให้ — อ่าน x-real-ip แล้วตามด้วย
 *           x-forwarded-for ตัวขวาสุด (ซ้ายสุดคือค่าที่ผู้เรียกอ้าง จึงไม่ใช้)
 *   none    ไม่มีตัวแทนด้านหน้า — ไม่เชื่อส่วนหัวใด ๆ ทุกคำขอลงถังเดียวกัน
 *
 * ค่าเริ่มต้น: อยู่บน Vercel (process.env.VERCEL) = vercel · ที่อื่น = none
 * จงใจให้ค่าเริ่มต้นเป็นแบบเข้มที่สุด การเปิดให้เชื่อส่วนหัวต้องสั่งเอง
 *
 * หา Node runtime ของ Next ไม่มีทางอ่านที่อยู่ปลายสายของ socket ได้
 * (request.ip ถูกถอดออกไปแล้ว) โหมด none จึงใช้ถังรวมชื่อ "ไม่ทราบที่มา"
 * แปลว่าทุกคนแชร์โควตากัน ซึ่งเข้มกว่าแต่กระทบคนใช้งานร่วมกัน
 * — ไม่เหมาะกับของจริงที่มีคนใช้หลายคน ให้ตั้ง TRUSTED_PROXY ให้ตรงกับที่ติดตั้ง
 */
export type ProxyMode = "vercel" | "proxy" | "none";

export function proxyMode(): ProxyMode {
  const raw = (process.env.TRUSTED_PROXY ?? "").trim().toLowerCase();
  if (raw === "vercel" || raw === "proxy" || raw === "none") return raw;
  if (raw) {
    console.error(`TRUSTED_PROXY ตั้งค่าไม่ถูก (${raw}) — ใช้ค่าเข้มที่สุดแทน`);
    return "none";
  }
  return process.env.VERCEL ? "vercel" : "none";
}

const UNKNOWN = "ไม่ทราบที่มา";

/** ที่อยู่ของผู้เรียกตามที่ตัวแทนที่เชื่อถือได้บอก — ไม่มีใครรับประกัน = ถังรวม */
export function clientIp(request: Request): string {
  const h = request.headers;
  const mode = proxyMode();

  if (mode === "none") return UNKNOWN;

  /* Vercel: อ่านตัวเดียวเท่านั้น ไม่ถอยไปอ่านส่วนหัวที่ผู้เรียกเขียนได้
     ถ้าวันหนึ่งไม่มีค่านี้ แปลว่าไม่ได้วิ่งอยู่หลัง Vercel จริง = ลงถังรวม */
  const vercel = (h.get("x-vercel-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
  if (mode === "vercel") return vercel || UNKNOWN;

  /* หลังตัวแทนของตัวเอง */
  if (vercel) return vercel;
  const real = (h.get("x-real-ip") ?? "").split(",")[0]?.trim() ?? "";
  if (real) return real;
  const chain = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  /* ขวาสุด = ที่อยู่ที่ตัวแทนชั้นสุดท้ายเห็นจริง ไม่ใช่ที่ผู้เรียกอ้าง */
  return chain.length ? chain[chain.length - 1]! : UNKNOWN;
}

export type RateVerdict = {
  ok: boolean;
  remaining: number;
  retryAfter: number;
};

/*
 * ด่านล่มแล้วต้องมีใครรู้ (R3-05)
 *
 * นโยบายยังเป็นปล่อยผ่านเหมือนเดิม และต้องเป็นอย่างนั้นต่อไป
 * ถ้าเปลี่ยนเป็นปิดทาง ฐานข้อมูลสะดุดหนึ่งนาทีคือคนทั้งบริษัทใช้ระบบไม่ได้
 *
 * ของเดิมปล่อยผ่านแบบเงียบ ไม่เขียนอะไรเลย
 * ปิด PostgREST ทิ้งหนึ่งนาที ที่มาที่เพิ่งถูกกันก็ผ่านเข้ามาได้ทันทีโดยไม่มีร่องรอย
 * ผู้โจมตีที่ทำให้ฐานข้อมูลสะดุดได้ จึงปลดด่านทั้งระบบได้พร้อมกันโดยไม่มีใครเห็น
 *
 * เขียนเป็น console.error เพราะ Vercel เก็บ stderr ของทุกอินสแตนซ์ไว้ที่เดียว
 * และตั้ง alert จาก log drain ได้ โดยไม่ต้องพึ่งฐานข้อมูลที่กำลังล่มอยู่
 * ขึ้นต้นด้วยคำเดียวกันทุกครั้งเพื่อให้ตั้งเงื่อนไขแจ้งเตือนจับคำนี้ได้
 */
const FAIL_OPEN = "ด่านจำกัดอัตราใช้งานไม่ได้ ปล่อยผ่าน";
function sayFailOpen(bucket: string, why: string) {
  console.error(`${FAIL_OPEN} · ถัง ${bucket} · เหตุ ${why}`);
}

/**
 * นับหนึ่งครั้งในถัง `bucket` ของกุญแจ `key`
 *
 * ต่อฐานข้อมูลไม่ได้ = ปล่อยผ่าน ไม่ใช่ปิดระบบ แต่ต้องเขียนบันทึกไว้ทุกครั้ง
 */
export async function rateHit(
  bucket: string,
  key: string,
  limit: number,
  windowSec: number,
): Promise<RateVerdict> {
  const sv = admin();
  if (!sv) {
    sayFailOpen(bucket, "ไม่มีกุญแจของระบบหรือยังไม่ได้ต่อฐานข้อมูล");
    return { ok: true, remaining: limit, retryAfter: 0 };
  }

  let data: unknown = null;
  let error: { message?: string; code?: string } | null = null;
  try {
    const out = await sv.rpc("rate_hit", {
      p_bucket: bucket,
      p_key: key,
      p_limit: limit,
      p_window: windowSec,
    });
    data = out.data;
    error = out.error;
  } catch (e) {
    /* ต่อไม่ติดเลยจะโยนออกมา ไม่ได้คืน error — ถ้าไม่จับ คำขอจะพังทั้งเส้นทาง */
    error = { message: e instanceof Error ? e.message : String(e) };
  }
  if (error || !data) {
    sayFailOpen(bucket, error?.message ?? "ฐานข้อมูลไม่ตอบค่ากลับมา");
    return { ok: true, remaining: limit, retryAfter: 0 };
  }

  const d = data as { ok?: boolean; remaining?: number; retry_after?: number };
  return {
    ok: d.ok !== false,
    remaining: d.remaining ?? 0,
    retryAfter: d.retry_after ?? windowSec,
  };
}

/**
 * นับทั้งสองชั้นในคำขอเดียว — ชั้นที่มาของคำขอ และชั้นบัญชีผู้ใช้
 *
 * ต้องมีสองชั้นเพราะกันคนละเรื่องกัน
 *   ชั้นที่มา   กันคนนอกยิงรัว และกันคนที่ยังไม่ล็อกอิน
 *   ชั้นบัญชี   กันคนในที่ล็อกอินแล้วยิงรัว ซึ่งเปลี่ยนที่มาได้ด้วยมือถือกับไวไฟ
 *               และทำให้คนทั้งออฟฟิศที่ออกเน็ตทางเดียวกันไม่ต้องแชร์โควตากัน
 *
 * ชั้นบัญชีตั้งโควตาเป็นสองในสามของชั้นที่มา เพราะคนเดียวไม่ควรกินโควตาทั้งออฟฟิศ
 */
export async function rateGate(
  request: Request,
  bucket: string,
  gate: { limit: number; window: number },
  userId?: string | null,
): Promise<RateVerdict> {
  const byIp = await rateHit(bucket, clientIp(request), gate.limit, gate.window);
  if (!byIp.ok) return byIp;
  if (!userId) return byIp;
  const share = Math.max(1, Math.ceil((gate.limit * 2) / 3));
  const byUser = await rateHit(`${bucket}:ผู้ใช้`, userId, share, gate.window);
  return byUser.ok ? byIp : byUser;
}

/** คำตอบมาตรฐานเมื่อเกินโควตา — ต้องมี Retry-After ให้ผู้เรียกรู้ว่าควรรอนานเท่าไร */
export function tooMany(retryAfter: number) {
  return Response.json(
    { ok: false, reason: "too_many", retryAfter },
    {
      status: 429,
      headers: {
        "retry-after": String(Math.max(1, Math.ceil(retryAfter))),
        "cache-control": "no-store",
      },
    },
  );
}

/*
 * โควตาของแต่ละเส้นทาง
 *
 * ตั้งให้สูงกว่าการใช้งานจริงหลายเท่า เพื่อไม่ให้คนทำงานปกติโดนบล็อก
 * ตัวเลขอ้างจากการใช้งานจริง: พนักงาน 11 คน ออกเน็ตทางเดียวกันทั้งออฟฟิศ
 * จึงต้องเผื่อให้ทั้งออฟฟิศนับรวมเป็นที่มาเดียวได้โดยไม่ติดโควตา
 *
 * ชั้นบัญชีตั้งต่ำกว่าชั้นที่มาได้ เพราะคนเดียวใช้ไม่ถึงอยู่ดี
 */
export const LIMITS = {
  /* ลิงก์ตรวจงานของลูกค้า — เปิดดูได้บ่อย แต่ไม่ควรถึงร้อยครั้งต่อนาที */
  reviewOpen: { limit: 60, window: 60 },
  /* เดารหัสของลิงก์ตรวจงาน — ชั้นนี้กันการยิงรัว ส่วนการถ่วงเวลาอยู่ในฐานข้อมูล */
  reviewPass: { limit: 10, window: 300 },
  /* ล็อกอิน — ทั้งออฟฟิศเข้างานพร้อมกันตอนเช้าได้สบาย แต่ยิงรัวไม่ได้ */
  login: { limit: 30, window: 300 },
  /* สำรองข้อมูล — ไฟล์ใหญ่และอ่านทุกตาราง หนักกับฐานข้อมูลมาก */
  backup: { limit: 3, window: 3600 },
  /* อ่านใบเสร็จด้วย OCR — มีค่าใช้จ่ายต่อครั้งกับผู้ให้บริการภายนอก */
  ocr: { limit: 40, window: 3600 },
  /* ลงทะเบียนเครื่องรับแจ้งเตือนและส่งแจ้งเตือน */
  pushDevice: { limit: 30, window: 3600 },
  pushSend: { limit: 60, window: 300 },
  /* ตั้งรหัสใหม่และรีเซ็ตรหัส — งานของฝ่ายบุคคล ทำทีละคน */
  account: { limit: 20, window: 3600 },
  /* ส่งรหัสผูกบัญชี LINE (รอบที่ 305) — รหัสหกหลักอายุสิบนาที ต้องจำกัดจำนวนครั้งที่เดาได้
     ต่อบัญชี LINE หนึ่งบัญชี และรวมทุกบัญชี เพราะบัญชี LINE สมัครใหม่ได้เรื่อย ๆ */
  lineLink: { limit: 5, window: 600 },
  lineLinkAll: { limit: 30, window: 600 },
} as const;
