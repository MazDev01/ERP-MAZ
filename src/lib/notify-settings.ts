/*
 * ตั้งค่าการแจ้งเตือนของพนักงาน — หน้าโปรไฟล์เป็นคนแก้ หน้าอื่นเป็นคนใช้
 * (หน้าตอกบัตรใช้เวลาเตือนล่วงหน้า · กระดิ่งใช้ว่าเรื่องไหนเปิดอยู่)
 */

import { useSyncExternalStore } from "react";
import { settings } from "./system-settings";
import { createPersistedStore } from "./persisted-store";
import { hasBackend } from "./supabase/env";
import { fetchNotifyOwned, saveNotifySettingsRemote } from "./supabase/notify";

/** เรื่องที่แจ้งเตือนได้ — คีย์เดียวกับที่การแจ้งเตือนในกระดิ่งใช้จัดกลุ่ม */
export const NOTIFY_EVENTS = [
  { key: "checkin", title: "เตือนเช็คอินเข้างาน", detail: "แจ้งเมื่อถึงเวลาเข้างานและอยู่ในพื้นที่ทำงาน" },
  { key: "checkout", title: "เตือนเช็คเอาท์ออกงาน", detail: "แจ้งตอนครบเวลาเลิกงานของกะวันนั้น" },
  { key: "forgot", title: "ลืมเช็คเอาท์", detail: "เตือนอีกครั้งเมื่อเลยเวลาเลิกงานไปแล้วตามที่ตั้งไว้" },
  { key: "leave", title: "ผลอนุมัติใบลา", detail: "เมื่อหัวหน้าอนุมัติหรือไม่อนุมัติใบลาของคุณ" },
  { key: "presales", title: "คำขอก่อนการขายส่งกลับ", detail: "เมื่อ BD หรือ SA ส่งข้อเสนอกลับมาให้คุณ" },
  { key: "quotexp", title: "ใบเสนอราคาใกล้หมดอายุ", detail: "เตือนล่วงหน้าก่อนใบเสนอราคาที่คุณออกจะหมดอายุ" },
] as const;

export type NotifyEventKey = (typeof NOTIFY_EVENTS)[number]["key"];

/**
 * คำอธิบายของเรื่องนั้นบนหน้าจอ — เรื่อง "ลืมเช็คเอาท์" ต้องบอกชั่วโมงจริงจากหน้าตั้งค่า
 * ของเดิมเขียน "30 นาที" ตายตัวทั้งที่ตั้งไว้ 3 ชม. (ATT-P20)
 */
export function eventDetail(e: { key: NotifyEventKey; detail: string }) {
  return e.key === "forgot"
    ? `เตือนอีกครั้ง ${settings().schedule.forgotPunchOutAfterHours} ชม. หลังเลิกงานถ้ายังไม่กด`
    : e.detail;
}

export const NOTIFY_CHANNELS = [
  { key: "popup", label: "ป๊อปอัป" },
  { key: "sound", label: "เสียง" },
  { key: "vibrate", label: "สั่น" },
] as const;

export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number]["key"];

export type NotifySettings = {
  /** สวิตช์ใหญ่ ปิดแล้วไม่เตือนอะไรเลย */
  on: boolean;
  /** เตือนก่อนเวลาเข้างานกี่นาที (0 = ตรงเวลา) */
  leadIn: number;
  /** เตือนก่อนเลิกงานกี่นาที */
  leadOut: number;
  /** ยังไม่กดแล้วเตือนซ้ำทุกกี่นาที (0 = ไม่เตือนซ้ำ) */
  repeat: number;
  /** ช่วงพักกลางวันเตือนแบบเงียบ */
  quietLunch: boolean;
  channels: Record<string, Record<string, boolean>>;
};

export const DEFAULT_NOTIFY: NotifySettings = {
  on: true,
  leadIn: 10,
  leadOut: 0,
  repeat: 5,
  quietLunch: true,
  channels: Object.fromEntries(
    NOTIFY_EVENTS.map((e) => [
      e.key,
      {
        popup: true,
        sound: e.key === "checkin" || e.key === "checkout",
        vibrate: e.key === "checkin",
      },
    ]),
  ),
};

function isSettings(value: unknown): value is NotifySettings {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return typeof s.on === "boolean" && typeof s.leadIn === "number";
}

const store = createPersistedStore<NotifySettings>(
  "maz-erp.notify.v1",
  DEFAULT_NOTIFY,
  isSettings,
);

/*
 * ต่อฐานข้อมูลแล้วเก็บที่ notify_settings ของคนนั้น
 * ตั้งค่าที่มือถือแล้วคอมต้องรู้ด้วย ไม่ใช่ต่างเครื่องต่างตั้ง
 */
const live = hasBackend;
let pulled = false;
let pulling = false;
/** ค่าในสโตร์เป็นของพนักงานคนไหน — เปลี่ยนคนแล้วต้องไม่ใช้ค่าของคนก่อน (ATT-P20) */
let pulledFor: string | null = null;
const watchers = new Set<() => void>();

function pull() {
  if (!live || pulling || pulled) return;
  pulling = true;
  void fetchNotifyOwned()
    .then((got) => {
      pulled = true;
      if (!got) return;
      /* คนนี้ยังไม่เคยบันทึก = ใช้ค่าตั้งต้น ไม่ใช่ค่าที่คนก่อนทิ้งไว้ในเครื่องนี้ */
      if (got.id !== pulledFor) {
        pulledFor = got.id;
        store.set(
          got.data
            ? { ...DEFAULT_NOTIFY, ...(got.data as Partial<NotifySettings>) }
            : DEFAULT_NOTIFY,
        );
      }
    })
    .catch(() => {
      pulled = true;
    })
    .finally(() => {
      pulling = false;
      for (const fn of watchers) fn();
    });
}

/** โหลดค่าของเจ้าตัวเสร็จแล้วหรือยัง — หน้าโปรไฟล์รอให้เสร็จก่อนจึงให้บันทึกได้ */
export function notifyReady() {
  return !live || pulled;
}

/** เปลี่ยนบัญชีในแท็บเดิม — ลืมของคนก่อนแล้วโหลดใหม่ */
export function forgetNotifyOwner() {
  pulled = false;
  pulledFor = null;
  store.set(DEFAULT_NOTIFY);
}

function subscribe(onChange: () => void) {
  watchers.add(onChange);
  const off = store.subscribe(onChange);
  return () => {
    watchers.delete(onChange);
    off();
  };
}

function snapshot(): NotifySettings {
  pull();
  return store.get();
}

export function useNotifySettings() {
  return useSyncExternalStore(subscribe, snapshot, store.getServer);
}

/*
 * บันทึกค่าแจ้งเตือน — คืนผลจริงจากฝั่งระบบ (รายงานปัญหา ACT-P15)
 * ของเดิมยิงขึ้นระบบแบบไม่รอผล หน้าโปรไฟล์จึงขึ้นแถบเขียวทุกครั้ง
 * แม้บันทึกไม่ผ่าน (เน็ตหลุด/บัญชียังไม่ผูกทะเบียน) แล้วค่าก็หายตอนเปิดใหม่
 */
export async function saveNotifySettings(next: NotifySettings): Promise<boolean> {
  store.set(next);
  if (!live) return true;
  return await saveNotifySettingsRemote(next);
}

export function resetNotifySettings() {
  store.reset();
}

/** เรื่องนี้เตือนแบบป๊อปอัปอยู่ไหม — ปิดสวิตช์ใหญ่แล้วถือว่าปิดหมด */
export function popupOn(s: NotifySettings, event: NotifyEventKey) {
  return s.on && (s.channels[event]?.popup ?? true);
}
