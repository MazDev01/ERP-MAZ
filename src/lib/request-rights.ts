"use client";

/*
 * สิทธิ์ยื่นใบของแต่ละบทบาท (รอบที่ 270)
 *
 * ต้นฉบับอยู่ในตาราง request_rights ของฐานข้อมูล ซึ่งกติกาแถวใช้กันการยื่นใบด้วย
 * หน้าจอซ่อนเมนูจากข้อมูลชุดเดียวกันนี้ ไม่ใช่รายการที่เขียนค้างไว้ในโค้ดแยกต่างหาก
 *
 * ก่อนได้คำตอบจากฐานข้อมูล (ตอนวาดฝั่งเซิร์ฟเวอร์ · ตอน hydrate · เครื่องที่ยังไม่ต่อฐานข้อมูล)
 * ใช้ค่าเริ่มต้นจาก request-rights.json ซึ่งเป็นไฟล์เดียวกับที่ใช้ลงค่าตั้งต้นใน migration
 * ชุดทดสอบใน CI เทียบไฟล์นี้กับตารางจริงทุกครั้ง ถ้าเริ่มไม่ตรงกันจะแดงทันที
 */

import { useSyncExternalStore } from "react";
import DEFAULTS from "./request-rights.json";
import { fetchRequestRights, type RequestRights } from "./supabase/request-rights";

/** ประเภทใบที่มีสิทธิ์แยกตามบทบาท */
export type RightKind = "leave" | "ot" | "expense" | "payslip";

const FALLBACK: RequestRights = Object.fromEntries(
  Object.entries(DEFAULTS as Record<string, unknown>).filter(([k]) => !k.startsWith("_")),
) as RequestRights;

let current: RequestRights = FALLBACK;
let loaded = false;
const listeners = new Set<() => void>();

function tell() {
  for (const l of listeners) l();
}

/** ค่าที่อ่านได้ตอนนี้ — ใช้นอกคอมโพเนนต์ */
export function rightsNow(): RequestRights {
  return current;
}

/* ฝั่งเซิร์ฟเวอร์ต้องได้ค่าตั้งต้นเสมอ ไม่งั้น HTML ที่ส่งมากับที่วาดใหม่จะไม่ตรงกัน */
const serverSnapshot = () => FALLBACK;

export function useRequestRights(): RequestRights {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    rightsNow,
    serverSnapshot,
  );
}

/** เรียกครั้งเดียวหลัง hydrate — จากนั้นเมนูใช้สิทธิ์ชุดเดียวกับที่ฐานข้อมูลบังคับ */
export function loadRequestRights() {
  if (loaded) return;
  loaded = true;
  void fetchRequestRights()
    .then((r) => {
      if (!r) return;
      current = r;
      tell();
    })
    .catch(() => {});
}

/** บทบาทนี้ยื่นใบประเภทนี้ได้ไหม — ไม่มีข้อมูลของประเภทนั้นถือว่ายื่นได้ */
export function mayFile(kind: string, role: string, rights: RequestRights = current): boolean {
  const row = rights[kind];
  if (!row || !(role in row)) return true;
  return row[role];
}
