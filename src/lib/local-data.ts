"use client";

/*
 * ล้างข้อมูลที่แอปเก็บไว้ในเครื่อง (ตรวจระบบ 5 ต.ค. 2569 · SEC-002)
 *
 * ข้อมูลงานอยู่ที่เซิร์ฟเวอร์แล้ว แต่เครื่องยังเก็บของไว้หลายอย่าง — ชื่อผู้ใช้ที่จดจำ
 * บทบาทที่เลือก ร่างที่กรอกค้าง ไฟล์โปรเจคใน IndexedDB และหน้าที่แคชไว้ใช้ตอนออฟไลน์
 * ออกจากระบบแล้วไม่ล้าง คนที่มาใช้เครื่องต่อยังเห็นของเหล่านี้
 *
 * แยกเป็นสองระดับ เพราะเครื่องส่วนตัวกับเครื่องที่ใช้ร่วมกันต้องการคนละอย่าง
 *   clearSession  — ลืมว่าใครล็อกอินอยู่ (ทำทุกครั้งที่ออกจากระบบ)
 *   clearAllLocal — ล้างข้อมูลทั้งหมดในเครื่องนี้ (ผู้ใช้ติ๊กเลือกเอง เพราะข้อมูลที่กรอกไว้จะหายด้วย)
 *
 * โทเคนของ Supabase ถูกล้างโดยตัวมันเองตอนออกจากระบบ ที่นี่ดูแลของที่แอปเก็บเอง
 */

import { forgetRole } from "./role";

/*
 * ธงว่าแท็บนี้ล็อกอินอยู่ไหม — เก็บใน sessionStorage ของแท็บ
 * ปิดแท็บ = ออกจากระบบไปในตัว · ออกจากระบบแล้วกดย้อนกลับจะไม่หลุดเข้ามาได้อีก
 */
const SIGNED_KEY = "maz-erp.signed-in.v1";

/** เพิ่งเข้าสู่ระบบสำเร็จ — หน้าเข้าสู่ระบบเรียกตัวนี้ */
export function signIn() {
  touchSession();
  try {
    window.sessionStorage.setItem(SIGNED_KEY, "1");
  } catch {
    // โหมดส่วนตัว — ใช้งานต่อได้ แต่จำข้ามหน้าไม่ได้
  }
}

/** ยังล็อกอินอยู่ไหม — เปลือกหน้าจอใช้ตัดสินว่าต้องพาไปหน้าเข้าสู่ระบบหรือยัง */
export function isSignedIn() {
  try {
    return window.sessionStorage.getItem(SIGNED_KEY) === "1";
  } catch {
    return false;
  }
}

/*
 * ตัดเซสชันเมื่อไม่ได้ใช้งาน (ด่านก่อนเปิดใช้จริง ข้อ 7 · ตั๋ว #27)
 *
 * เดิมปิดแท็บเท่านั้นที่ออกจากระบบ เครื่องที่ใช้ร่วมกันจึงเปิดค้างทิ้งไว้ได้ทั้งวัน
 * คนที่มาใช้เครื่องต่อเปิดดูเงินเดือนและทะเบียนพนักงานได้ทันทีโดยไม่ต้องรู้รหัส
 *
 * จดเวลาที่ใช้งานครั้งล่าสุดไว้ใน sessionStorage ของแท็บ เปลือกหน้าจอเรียก sessionExpired()
 * มาถามเป็นช่วง ๆ ครบเวลาแล้วล้างเซสชันแล้วพาไปหน้าเข้าสู่ระบบ
 * นี่คือด่านฝั่งเบราว์เซอร์ — โทเคนของ Supabase หมดอายุตามกติกาของมันเองอีกชั้น
 */
export const SESSION_IDLE_MS = 30 * 60 * 1000;
const SEEN_KEY = "maz-erp.last-seen.v1";

/** จดว่าเพิ่งใช้งาน — เรียกตอนเข้าสู่ระบบและตอนผู้ใช้ขยับ (คลิก กดแป้น เลื่อนจอ) */
export function touchSession() {
  try {
    window.sessionStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    // โหมดส่วนตัว — จดไม่ได้ ก็ไม่ตัดเซสชัน (ปิดแท็บยังออกจากระบบตามเดิม)
  }
}

/** ทิ้งไว้เกิน SESSION_IDLE_MS แล้วหรือยัง — ยังไม่ล็อกอินหรือจดเวลาไม่ได้ถือว่ายังไม่หมด */
export function sessionExpired() {
  if (!isSignedIn()) return false;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(SEEN_KEY);
  } catch {
    return false;
  }
  /* ยังไม่เคยจด = เซสชันเก่าก่อนมีกติกานี้ ให้จดเดี๋ยวนี้แล้วเริ่มนับใหม่ ไม่เตะคนที่กำลังใช้อยู่ */
  if (raw === null) {
    touchSession();
    return false;
  }
  const lastSeenAt = Number(raw);
  if (!Number.isFinite(lastSeenAt)) return false;
  return Date.now() - lastSeenAt > SESSION_IDLE_MS;
}

/*
 * คีย์ที่บอกว่าใครกำลังใช้ระบบอยู่ — ไม่ใช่ข้อมูลงาน
 *
 * ไม่มี maz-erp.remember-user.v1 อยู่ในนี้ตั้งใจ — นั่นคือชื่อผู้ใช้ที่เจ้าของเครื่อง
 * ติ๊ก "จดจำอุปกรณ์นี้" ไว้เอง ถ้าล้างทิ้งทุกครั้งที่ออกจากระบบ ช่องนั้นก็ไม่มีความหมาย
 * เจอจริง 11 ธ.ค. 2569: ถูกตัดเซสชันเพราะทิ้งไว้นาน แล้วช่องชื่อผู้ใช้ว่างเปล่า
 * ทั้งที่ติ๊กจดจำไว้ · คนที่อยากลืมทั้งเครื่องใช้ "ล้างข้อมูลทั้งหมดในเครื่องนี้" ซึ่งลบให้ครบ
 */
const SESSION_KEYS = [
  "maz-erp.role.v1",
  "maz-erp.staff-emp.v1",
  "maz-erp.ps-emp.v1",
  /* กระดิ่ง: รายการ "อ่านแล้ว" กับค่าตั้งการเตือน เป็นของคนที่เพิ่งออกไป ไม่ใช่ของเครื่อง
     ถ้าไม่ล้าง คนถัดไปบนเบราว์เซอร์เดียวกันเห็นประกาศเป็นอ่านแล้ว (ACT-P09 · ATT-P20) */
  "maz-erp.notice-read.v1",
  "maz-erp.notify.v1",
  /* ร่างใบเบิกเป็นของคนที่เพิ่งออกไป — เครื่องที่ใช้ร่วมกันต้องไม่เปิดเจอร่างของคนก่อน
     และต้องไม่กดส่งร่างของคนอื่นเป็นใบของตัวเองได้ (ME-P04) */
  "maz-erp.expense.draft.v1",
  "maz-erp.expense.draft.owner.v1",
];

/** ข้อมูลของแอปทั้งหมดใช้สองคำนำหน้านี้ */
const PREFIXES = ["maz-erp.", "maz-hrm."];

export function clearSession() {
  forgetRole();
  try {
    window.sessionStorage.removeItem(SIGNED_KEY);
    window.sessionStorage.removeItem(SEEN_KEY);
    for (const k of SESSION_KEYS) {
      window.localStorage.removeItem(k);
      window.sessionStorage.removeItem(k);
    }
  } catch {
    // เบราว์เซอร์ไม่ให้เข้าถึงที่เก็บข้อมูล — ไม่มีอะไรให้ล้างอยู่แล้ว
  }
}

/** ล้างทุกอย่างที่แอปเก็บไว้ในเครื่องนี้ รวมไฟล์โปรเจคและหน้าที่แคชไว้ใช้ตอนออฟไลน์ */
export async function clearAllLocal() {
  try {
    for (const k of Object.keys(window.localStorage)) {
      if (PREFIXES.some((p) => k.startsWith(p))) window.localStorage.removeItem(k);
    }
  } catch {
    // ข้ามไป ล้างส่วนอื่นต่อ
  }
  /* ไฟล์และรูปของโปรเจคอยู่ใน IndexedDB (ดู project-files.ts) */
  try {
    if (typeof indexedDB !== "undefined") indexedDB.deleteDatabase("maz-project-files");
  } catch {
    // เบราว์เซอร์บางตัวลบไม่ได้ตอนยังมีแท็บอื่นเปิดค้าง — ไม่ถือว่าล้มเหลวทั้งหมด
  }
  /* หน้าที่ service worker เก็บไว้ให้เปิดตอนไม่มีเน็ต ก็เป็นข้อมูลของคนเดิม */
  try {
    if (typeof caches !== "undefined") {
      for (const name of await caches.keys()) await caches.delete(name);
    }
  } catch {
    // ไม่มีแคชก็ไม่ต้องทำอะไร
  }
}
