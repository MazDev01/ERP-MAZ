"use client";

/*
 * ตั้งค่าระบบ — หน้าเดียวรวมทุกหัวข้อ (ต้นแบบ "ตั้งค่าระบบ — ERP MAZ.html" ที่เจ้าของส่งมา 28 ก.ย. 2569)
 *
 * หัวข้อแบ่งเป็นกลุ่ม เลือกจากเมนูย่อยในแถบข้าง (?s=) หน้านี้แสดงเฉพาะหัวข้อที่เลือก (ยกการวางแบบมาจากระบบต้นฉบับ)
 * เนื้อในแต่ละหัวข้อยังเป็นคอมโพเนนต์เดิมที่ใช้งานและทดสอบแล้ว ไม่ได้เขียนใหม่
 */

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SETTINGS_SECTIONS, settingsKeyOf, type SettingsKey } from "@/lib/nav";
import { refreshSettings } from "@/lib/system-settings";
import { AdminProposalPage } from "./admin-proposal-page";
import { AdminOptionsPage } from "./admin-options-page";
import { AdminPositionsPage } from "./admin-positions-page";
import { AdminLeavePage } from "./admin-leave-page";
import { AdminHolidaysPage } from "./admin-holidays-page";
import { AdminAttendancePage } from "./admin-attendance-page";
import { AdminRatesPage } from "./admin-rates-page";
import { AdminCompanyPage } from "./admin-company-page";

type SecKey = SettingsKey;

function Section({ sec }: { sec: SecKey }) {
  switch (sec) {
    case "master":
      return <AdminOptionsPage />;
    case "positions":
      return <AdminPositionsPage />;
    case "services":
      return <AdminOptionsPage only="services" />;
    case "leave":
      return <AdminLeavePage />;
    case "holidays":
      return <AdminHolidaysPage />;
    case "attendance":
      return <AdminAttendancePage />;
    case "payroll":
      return <AdminRatesPage />;
    case "wht":
      return <AdminOptionsPage only="whtTypes" />;
    case "issuer":
      return <AdminCompanyPage />;
    case "proposal":
      return <AdminProposalPage />;
  }
}

/**
 * หัวข้อที่เปิดอยู่มาจาก ?s= — เลือกจากเมนูย่อยในแถบข้าง (จอคอม) หรือแถบชิปเมนูย่อย (มือถือ)
 * หน้าที่เรียกต้องมี Suspense คร่อมที่ page.tsx เพราะ useSearchParams
 */
export function AdminSettingsPage() {
  const q = useSearchParams();
  const here = usePathname();
  const router = useRouter();
  const sec = settingsKeyOf(q);

  /*
   * เปิดหน้าตั้งค่าเมื่อไร อ่านค่าล่าสุดจากฐานข้อมูลใหม่เสมอ
   * แท็บที่เปิดค้างไว้นาน ๆ จะได้ไม่ถือค่าเก่าแล้วชนกับคนอื่นตอนกดบันทึก (ATT-P10)
   */
  useEffect(() => {
    refreshSettings();
  }, []);

  /* ลิงก์เก่าแบบ #hash (เช่น /admin/settings#holidays) ยังใช้ได้ — อ่านครั้งเดียวแล้วเปลี่ยนเป็น ?s= */
  useEffect(() => {
    const id = window.location.hash.replace("#", "");
    if (!q.get("s") && SETTINGS_SECTIONS.some((x) => x.key === id)) router.replace(`${here}?s=${id}`);
  }, [q, here, router]);

  return (
    <div className="space-y-4">
      <div className="min-w-0">
        <Section sec={sec} />
      </div>
    </div>
  );
}
