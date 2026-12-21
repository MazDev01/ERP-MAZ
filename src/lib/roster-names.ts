"use client";

/*
 * ทะเบียนชื่อย่อร่วม (PRJ-P01/P02/P36)
 *
 * บัญชี PM/พนักงาน/SA/BD อ่านตาราง employees ได้แค่แถวตัวเอง จึงแปลงรหัส (เช่น E22) เป็นชื่อ
 * ไม่ได้ · โมดูลนี้ดึงรายชื่อย่อ (รหัส ชื่อ ชื่อเล่น ตำแหน่ง) ของพนักงานที่ยังทำงานอยู่ทุกคน
 * ผ่าน RPC invitable_staff() ครั้งเดียวต่อเซสชัน แล้วให้ตัวแปลงชื่อ (emp-name, pm-store)
 * และรายชื่อมอบงาน/โอน/ตั้งผู้ตรวจ ใช้ร่วมกัน
 *
 * โหลดฝั่งเบราว์เซอร์แบบ async — เรนเดอร์ครั้งแรก (hydrate) ยังว่าง ตรงกับฝั่งเซิร์ฟเวอร์
 * โหลดเสร็จค่อยอัปเดตผ่าน subscriber จึงไม่ชนกับ hydration
 */

import { useSyncExternalStore } from "react";
import { hasBackend } from "./supabase/env";
import { sbInvitableStaff, type RosterRow } from "./supabase/roster";

let rows: RosterRow[] = [];
let loaded = false;
let loading = false;
const byNo = new Map<string, RosterRow>();
const subs = new Set<() => void>();

function reindex() {
  byNo.clear();
  for (const r of rows) {
    byNo.set(r.empNo, r);
    /* อ้างด้วย id ของแถวก็หาได้ เผื่อข้อมูลเก่าเก็บเป็น uuid */
    if (r.id && r.id !== r.empNo) byNo.set(r.id, r);
  }
}

export function loadRosterNames() {
  if (!hasBackend || loaded || loading || typeof window === "undefined") return;
  loading = true;
  sbInvitableStaff().then(
    (r) => {
      rows = r;
      reindex();
      loaded = true;
      loading = false;
      subs.forEach((f) => f());
    },
    () => {
      loading = false;
    },
  );
}

/** แถวทะเบียนของรหัส/ไอดีที่ให้มา — undefined ถ้าไม่เจอ (หรือยังโหลดไม่เสร็จ) */
export function rosterRowOf(key: string | null | undefined): RosterRow | undefined {
  if (!key) return undefined;
  return byNo.get(key.trim());
}

/** รายชื่อทะเบียนทั้งหมดที่โหลดมาแล้ว (อ่านนอก React) */
export function rosterRowsNow(): RosterRow[] {
  return rows;
}

export function subscribeRoster(cb: () => void): () => void {
  subs.add(cb);
  loadRosterNames();
  return () => void subs.delete(cb);
}

/** ฮุกคืนรายชื่อทะเบียนจริง — อัปเดตเองเมื่อโหลดเสร็จ */
export function useRoster(): RosterRow[] {
  return useSyncExternalStore(
    subscribeRoster,
    () => rows,
    () => rows,
  );
}
