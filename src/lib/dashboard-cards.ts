/*
 * การ์ดไหนบนแดชบอร์ดที่เปิดดูอยู่ — เก็บที่ค่าตั้งส่วนตัวในระบบ (user_prefs)
 * เปลี่ยนเครื่องแล้วยังเห็นชุดเดิม ส่วนเครื่องที่ยังไม่ได้ต่อฐานข้อมูลใช้ของในเบราว์เซอร์
 */

import { useSyncExternalStore } from "react";
import { createPersistedStore } from "./persisted-store";

export const DASH_CARDS = [
  { key: "chart", label: "แนวโน้มมูลค่าที่ปิดได้" },
  { key: "breakdown", label: "สัดส่วนผู้สนใจ" },
  { key: "agenda", label: "ปฏิทินนัดหมาย" },
  { key: "compare", label: "ใบเสนอราคา เทียบ ปิดได้" },
  { key: "rank", label: "ลูกค้าที่ปิดได้สูงสุด" },
] as const;

export type DashCardKey = (typeof DASH_CARDS)[number]["key"];

export type DashCards = Record<string, boolean>;

const ALL_ON: DashCards = Object.fromEntries(DASH_CARDS.map((c) => [c.key, true]));

function isCards(value: unknown): value is DashCards {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* เก็บที่ระบบ (รอบที่ 155) — การ์ดที่เลือกไว้ต้องตามตัวไปทุกเครื่อง ไม่ใช่ตามเบราว์เซอร์ */
const store = createPersistedStore<DashCards>("maz-erp.dashboard-cards.v1", ALL_ON, isCards, undefined, true);

export function useDashCards() {
  return useSyncExternalStore(store.subscribe, store.get, store.getServer);
}

/** การ์ดที่เพิ่มมาทีหลังถือว่าเปิดไว้ก่อน คนเก่าจะได้เห็นของใหม่ด้วย */
export function cardOn(cards: DashCards, key: DashCardKey) {
  return cards[key] ?? true;
}

export function toggleCard(key: DashCardKey) {
  store.update((c) => ({ ...c, [key]: !cardOn(c, key) }));
}

export function resetDashCards() {
  store.reset();
}
