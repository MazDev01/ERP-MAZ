"use client";

import { supabase } from "./client";

/*
 * เวลาเซิร์ฟเวอร์จริง — สำหรับ "ป้ายเวลา" บนจอถ่ายเซลฟี่ (ตาม mockup โอที)
 *
 * เวลาบนเครื่องผู้ใช้เชื่อ 100% ไม่ได้ (ตั้งเองได้) จึงดึงเวลาจากเซิร์ฟเวอร์
 * ด้วย RPC server_now() (รอบ 385) — อ่านจาก body ได้ตรง ๆ ไม่ติด CORS
 * เหมือน HTTP Date header · คืน "ส่วนต่าง" (เวลาเซิร์ฟเวอร์ − เวลาอุปกรณ์)
 * เป็นมิลลิวินาที เพื่อให้หน้าจอเดินนาฬิกาต่อเองได้โดยไม่ต้องยิงซ้ำทุกวินาที
 * ดึงไม่ได้ = null (ไม่โชว์ป้าย)
 *
 * นี่เป็นเวลาสำหรับ "แสดงผล" เท่านั้น — เวลาที่ผูกกับหลักฐานจริงยังตีตราที่
 * เซิร์ฟเวอร์ตอนอัปรูป (taken_at) เสมอ
 */
export async function fetchServerOffsetMs(): Promise<number | null> {
  const sb = supabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb.rpc("server_now");
    if (error || !data) return null;
    const serverMs = new Date(data as string).getTime();
    if (!Number.isFinite(serverMs)) return null;
    return serverMs - Date.now();
  } catch {
    return null;
  }
}
