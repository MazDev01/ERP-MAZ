"use client";

import { createBrowserClient } from "@supabase/ssr";
import { SUPABASE_ANON_KEY, SUPABASE_URL, hasBackend } from "./env";

/*
 * ตัวต่อฐานข้อมูลฝั่งเบราว์เซอร์
 *
 * เก็บ session ไว้ใน cookie (ไม่ใช่ localStorage) เพราะฝั่งเซิร์ฟเวอร์ต้องอ่านได้ด้วย
 * ตอนวาดหน้าแรกและตอน proxy.ts ตรวจสิทธิ์ — createBrowserClient ของ @supabase/ssr
 * จัดการให้อยู่แล้ว ไม่ต้องตั้งเอง
 *
 * สร้างครั้งเดียวแล้วใช้ซ้ำ เปิดหลายตัวจะแย่งกันต่ออายุ token
 */
let cached: ReturnType<typeof createBrowserClient> | null = null;

/** ตัวต่อฐานข้อมูลของแท็บนี้ — คืน null เมื่อยังไม่ได้ตั้งค่าหลังบ้าน */
export function supabase() {
  if (!hasBackend) return null;
  cached ??= createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  return cached;
}

/*
 * ล็อกอินอยู่หรือยัง — อ่านจาก cookie ของเบราว์เซอร์ ไม่ยิงถามเซิร์ฟเวอร์
 *
 * มีไว้ให้ทุกตัวอ่านข้อมูลถามก่อนยิง เพราะสโตร์บางตัวทำงานทุกหน้า
 * รวมถึงหน้าล็อกอินที่ยังไม่มี session — ยิงไปก็ได้ 401 เปล่า ๆ และคอนโซลรุงรัง
 *
 * นี่เป็นแค่การกันคำขอที่รู้อยู่แล้วว่าไม่ผ่าน ไม่ใช่การตรวจสิทธิ์
 * สิทธิ์จริงตัดสินที่ฐานข้อมูล (RLS) เสมอ
 */
/**
 * ออกจากระบบจริงที่ฝั่ง Supabase — ปุ่มออกจากระบบเคยล้างแค่ธงในเครื่อง
 * การเข้าระบบของคนก่อนจึงยังอยู่ คนถัดไปบนเครื่องเดียวกันเห็นข้อมูลของคนก่อน (ATT-P06)
 */
export async function signOut(): Promise<void> {
  /*
   * ปิดรับแจ้งเตือนบนเครื่องนี้ก่อนออก (รายงานปัญหา ACT-P06)
   * ของเดิมออกจากระบบแล้วแถว push_devices ยังค้างในชื่อคนก่อน
   * คนถัดไปที่เข้าระบบบนเครื่องเดียวกันจึงลงทะเบียนทับไม่ได้
   * และแจ้งเตือนของคนก่อนยังเด้งขึ้นเครื่องนี้อยู่
   * โหลดแบบ dynamic เพราะ notify-test เรียกเฉพาะตอนออกจากระบบ
   */
  try {
    const { unregisterDevice } = await import("../notify-test");
    await unregisterDevice();
  } catch {
    /* ปิดไม่สำเร็จก็ต้องออกจากระบบต่อ */
  }

  const sb = supabase();
  if (!sb) return;
  try {
    /*
     * ออกเฉพาะเครื่องที่กด — ค่าเริ่มต้นของไลบรารีคือ global คือตัด session ทุกเครื่อง
     * คนที่กดออกจากคอมที่ออฟฟิศจึงหลุดจากมือถือตัวเองไปด้วย ทั้งที่ไม่ได้สั่ง
     * (รายงานปัญหา ACT-P17) · ถ้าอยากตัดทุกเครื่อง ต้องมีปุ่มของมันเองที่บอกให้ชัด
     */
    await sb.auth.signOut({ scope: "local" });
  } catch {
    /* ออกไม่สำเร็จ (เน็ตหลุด) — ฝั่งเครื่องยังล้างต่อได้ */
  }
}

export async function signedIn(): Promise<boolean> {
  const sb = supabase();
  if (!sb) return false;
  const { data } = await sb.auth.getSession();
  return Boolean(data.session);
}
