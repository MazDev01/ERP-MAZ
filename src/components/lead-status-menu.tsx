"use client";

/*
 * ป้ายสถานะผู้สนใจที่กดเปลี่ยนสถานะได้ (ดรอปดาวน์)
 *
 *   รอนัดหมาย  → เปิดรับพิจารณาใหม่ (ถามยืนยัน)
 *   ติดราคา    → ถามยืนยัน ปกติเกิดเองเมื่อออกใบเสนอราคา
 *   ปฏิเสธ     → ต้องเลือกเหตุผล (ลูกค้าเป็นฝ่ายไม่เอา)
 *   ไม่เสนองาน → ต้องเลือกเหตุผล (เราเป็นฝ่ายไม่เสนอให้)
 *   ปิดงาน     → ถามยืนยัน ปกติเกิดเองเมื่อลูกค้าตอบรับใบเสนอราคา
 *
 * ทุกการเปลี่ยนลงประวัติการเปลี่ยนแปลงผ่าน moveCustomer ใน crm-store
 */

import { useState } from "react";
import { CUSTOMER_STATUS, type CustomerStatus } from "@/lib/crm-data";
import { closeLead, markLeadQuoted, markLeadWon, reopenLead, skipLead } from "@/lib/crm-store";
import { ConfirmDialog } from "./confirm-dialog";
import { CloseLeadDialog } from "./lead-dialogs";
import { StatusMenu } from "./status-menu";

const ORDER: CustomerStatus[] = ["รอนัดหมาย", "ติดราคา", "ปฏิเสธ", "ไม่เสนองาน", "ปิดงาน"];

export function LeadStatusMenu({
  code,
  name,
  status,
}: {
  code: string;
  name: string;
  status: CustomerStatus;
}) {
  const [pick, setPick] = useState<CustomerStatus | null>(null);
  /* กันบันทึกเงียบ (SAL-P05) — รอผลก่อนปิดกล่อง ไม่ผ่านบอกเหตุ กล่องยังเปิดให้ลองใหม่ */
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  return (
    <>
      <StatusMenu
        current={status}
        options={ORDER.map((s) => ({ value: s, cls: CUSTOMER_STATUS[s] }))}
        onPick={(s) => {
          setErr("");
          setPick(s);
        }}
      />

      {(pick === "ปฏิเสธ" || pick === "ไม่เสนองาน") && (
        <CloseLeadDialog
          customerName={name}
          code={code}
          kind={pick === "ไม่เสนองาน" ? "skip" : "reject"}
          onClose={() => setPick(null)}
          onSubmit={(reason) =>
            pick === "ไม่เสนองาน" ? skipLead(code, reason) : closeLead(code, reason)
          }
        />
      )}
      <ConfirmDialog
        open={pick === "รอนัดหมาย" || pick === "ติดราคา" || pick === "ปิดงาน"}
        title={`เปลี่ยนสถานะเป็น ${pick ?? ""}`}
        description={`${name} (${code}) · ${status} → ${pick ?? ""}`}
        detail={
          pick === "ปิดงาน"
            ? "ปกติระบบเปลี่ยนให้เองเมื่อลูกค้าตอบรับใบเสนอราคา ใช้เมื่อปิดการขายนอกระบบ"
            : pick === "ติดราคา"
              ? "ปกติระบบเปลี่ยนให้เองเมื่อออกใบเสนอราคา ใช้เมื่อเสนอราคาไปนอกระบบ"
              : "กลับมาอยู่ในรายการที่ต้องติดตาม"
        }
        confirmLabel="เปลี่ยนสถานะ"
        busy={busy}
        error={err}
        onConfirm={async () => {
          if (busy) return;
          setBusy(true);
          setErr("");
          const why =
            pick === "ปิดงาน"
              ? await markLeadWon(code, "เปลี่ยนสถานะเป็นปิดงานเอง")
              : pick === "ติดราคา"
                ? await markLeadQuoted(code, "เปลี่ยนสถานะเป็นติดราคาเอง")
                : pick === "รอนัดหมาย"
                  ? await reopenLead(code)
                  : "";
          setBusy(false);
          /* บันทึกไม่สำเร็จ — กล่องยังเปิด ขึ้นเหตุผล ไม่เปลี่ยนสถานะเงียบ ๆ */
          if (why) {
            setErr(why);
            return;
          }
          setPick(null);
        }}
        onCancel={() => {
          if (busy) return;
          setErr("");
          setPick(null);
        }}
      />
    </>
  );
}
