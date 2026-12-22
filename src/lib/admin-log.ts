"use client";

/*
 * ประวัติการตั้งค่า — ทุกครั้งที่ผู้ดูแลระบบเปลี่ยนค่าที่มีผลกับบทบาทอื่น บันทึกไว้ที่นี่
 * ใช้ตอบคำถามว่า "ทำไมวันนี้เข้างานเก้าโมงครึ่งแล้วสาย" ได้ว่าใครเปลี่ยนเมื่อไร
 *
 * บันทึกจากหน้าจอของผู้ดูแล (หลังเรียกฟังก์ชันบันทึก) ไม่ได้ดักในสโตร์
 * เพราะข้อความต้องบอกเป็นภาษาคนว่าเปลี่ยนอะไรจากอะไรเป็นอะไร ซึ่งหน้าจอรู้ดีที่สุด
 * ต่อฐานข้อมูลแล้วลงที่ตาราง setting_log ซึ่งเขียนได้อย่างเดียว ห้ามแก้ห้ามลบ
 * ประวัติที่อยู่เฉพาะเครื่องคนที่แก้ไม่ใช่ประวัติ — คนอื่นตรวจย้อนไม่ได้เลย
 * ที่เก็บในเครื่องยังอยู่สำหรับโหมดไม่ต่อฐานข้อมูล และจำกัด LOG_LIMIT รายการเหมือนเดิม
 */

import { useSyncExternalStore } from "react";
import { bkkStamp } from "./format";
import { RETIRED_ADMIN_NAME, USERS } from "./mock-data";
import { createPersistedStore } from "./persisted-store";
import { hasBackend } from "./supabase/env";
import { fetchSettingNotices, fetchChangeLog, writeChangeLog } from "./supabase/audit";
import { hasAnyRole, subscribeMe } from "./supabase/me";
import { currentProfile } from "./profile-data";

export type LogArea =
  | "บัญชีผู้ใช้"
  | "บทบาทและสิทธิ์"
  | "เวลาทำงาน"
  | "วันหยุดบริษัท"
  | "การลา"
  | "พื้นที่เข้างาน"
  | "ข้อมูลบริษัท"
  | "อัตราและภาษี"
  | "เลขที่เอกสาร"
  | "ข้อมูลตัวอย่าง"
  | "การเชื่อมต่อ"
  | "ตัวเลือกในรายการ"
  /* หน้าตำแหน่งและสายอนุมัติ เพิ่ม 28 ก.ย. 2569 (Full Proposal · M5) */
  | "ตำแหน่งและสายอนุมัติ"
  /* ยกเลิกการอนุมัติคำขอ เพิ่ม 12 ต.ค. 2569 — เป็นการย้อนสิ่งที่ตัดสินไปแล้ว ต้องสืบได้ว่าใครย้อน */
  | "คำขออนุมัติ"
  /* ประกาศถึงพนักงาน เพิ่ม 22 ธ.ค. 2569 — มีหมวดของตัวเอง ไม่ยืมหมวด “บัญชีผู้ใช้” (ADM-P24) */
  | "ประกาศ"
  /* สิทธิ์วันลาเฉพาะคน เพิ่ม 22 ธ.ค. 2569 — ข้อตกลงเฉพาะตัว ต้องสืบย้อนได้ แต่ไม่กระจายเข้ากระดิ่งทุกคน (ADM-P15) */
  | "สิทธิ์วันลาเฉพาะคน";

export type LogEntry = { id: string; at: string; by: string; area: LogArea; detail: string };

const LOG_LIMIT = 300;

/** คนจริงที่ถือสิทธิ์ผู้ดูแลระบบ — ฝ่ายบุคคล (ดู ADMIN_BACKUP ใน role.ts) */
const ADMIN_OWNER = USERS.hr.name;

/*
 * ประวัติที่บันทึกไว้ก่อน 24 ก.ย. 2569 ลงชื่อผู้ดูแลระบบที่เป็นคนสมมติไว้ทุกรายการ
 * ชื่อที่ไม่มีตัวตนทำให้ตรวจย้อนไม่ได้ว่าใครแก้ จึงเปลี่ยนเป็นคนจริงที่ถือสิทธิ์นี้ (ฝ่ายบุคคล)
 * ไม่เปลี่ยนคีย์สโตร์ เพราะจะทิ้งประวัติที่เก็บไว้ในเครื่องไปด้วย
 */
function renameRetiredAdmin(list: LogEntry[]): LogEntry[] {
  return list.some((e) => e.by === RETIRED_ADMIN_NAME)
    ? list.map((e) => (e.by === RETIRED_ADMIN_NAME ? { ...e, by: ADMIN_OWNER } : e))
    : list;
}

const store = createPersistedStore<LogEntry[]>(
  "maz-erp.admin-log.v1",
  [],
  (v): v is LogEntry[] => Array.isArray(v),
  renameRetiredAdmin,
);

/* ─── ประวัติจากฐานข้อมูล ──────────────────────────────────────── */
const live = hasBackend;
/** กระดิ่งแจ้งย้อนหลังกี่วัน — ตรงกับ ADMIN_NOTICE_DAYS ในกระดิ่ง (notifications.ts) */
const NOTICE_DAYS = 7;
let rows: LogEntry[] | null = null;
let loading = false;
const watchers = new Set<() => void>();
const EMPTY: LogEntry[] = [];

function tell() {
  for (const fn of watchers) fn();
}

function load() {
  if (!live || loading || rows !== null) return;
  /*
   * ฝ่ายบุคคลและผู้บริหารอ่านประวัติเต็ม (มีค่าก่อน-หลัง) ไว้ใช้ในหน้าตั้งค่า
   * บทบาทอื่นอ่านเฉพาะ "ประกาศ" ผ่าน setting_notices() เพื่อให้กระดิ่งขึ้นเรื่อง
   * ที่มีผลกับเขา เช่นผู้ดูแลปรับเวลาทำงาน (ATT-P30 · รอบที่ 216)
   * ยังไม่รู้ว่าเป็นใคร (null) ก็ยังไม่ยิง รอจนรู้แล้วค่อยโหลด (loadMe แจ้งให้วาดใหม่เอง)
   */
  const allowed = hasAnyRole("hr", "ceo");
  if (allowed === null) return;
  loading = true;
  void (allowed ? fetchChangeLog(LOG_LIMIT) : fetchSettingNotices(NOTICE_DAYS))
    .then((list) => {
      rows = list.map((r) => ({
        id: r.id,
        at: r.at,
        by: r.by,
        area: r.area as LogArea,
        detail: r.detail,
      }));
    })
    .catch(() => {
      rows = EMPTY;
    })
    .finally(() => {
      loading = false;
      tell();
    });
}

/** สั่งอ่านประวัติใหม่ — เรียกหลังลงรายการใหม่ */
export function refreshAdminLog() {
  if (!live) return;
  rows = null;
  load();
}

function snapshot(): LogEntry[] {
  if (!live) return store.get();
  load();
  return rows ?? EMPTY;
}

function subscribe(onChange: () => void) {
  watchers.add(onChange);
  const off = store.subscribe(onChange);
  /* รู้ว่าเป็นใครเมื่อไรค่อยวาดใหม่ — ถ้าเป็นฝ่ายบุคคลจะได้โหลดประวัติตอนนั้น */
  const offMe = subscribeMe(onChange);
  return () => {
    watchers.delete(onChange);
    off();
    offMe();
  };
}

export function useAdminLog() {
  return useSyncExternalStore(subscribe, snapshot, store.getServer);
}

export function logChange(area: LogArea, detail: string) {
  /* ลงประวัติแล้วแจ้งบทบาทที่ได้รับผลเข้า LINE ด้วย — เกณฑ์เดียวกับกระดิ่งในระบบ */
  const entry: LogEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: bkkStamp(),
    /* ชื่อคนที่ล็อกอินอยู่จริงตอนนั้น ไม่ใช่ชื่อตายตัวของบทบาทผู้ดูแลระบบ
       ฝ่ายบุคคลกับผู้บริหารถือสิทธิ์นี้คนละคน ประวัติต้องแยกออกว่าใครเป็นคนแก้ */
    by: currentProfile().name,
    area,
    detail,
  };
  if (live) {
    /* ลงฐานข้อมูลแล้วค่อยอ่านกลับ — ประวัติต้องเป็นชุดเดียวกับที่คนอื่นเห็น */
    void writeChangeLog(area, detail, entry.by).then((ok) => {
      if (ok) refreshAdminLog();
    });
    return;
  }
  store.update((list) => [entry, ...list].slice(0, LOG_LIMIT));
}

export function clearAdminLog() {
  store.reset();
}
