"use client";

/*
 * ค่าคอมของฉัน (รอบที่ 238 · เจ้าของตัดสิน 3 ธ.ค. 2569)
 *
 * คิดจากเงินที่ลูกค้าชำระจริง แยกตามโปรเจค · ผู้จัดการทั่วไปอนุมัติก่อน
 * อนุมัติแล้วจ่ายรวมในเงินเดือนงวดวันที่ 5 ของเดือนถัดไป
 *
 * หน้านี้อ่านอย่างเดียว — RLS ของตาราง commissions ให้เห็นแต่ของตัวเอง
 */

import { useEffect, useState } from "react";
import { thaiMonth } from "@/lib/format";
import { fetchCommissions, type CommissionRow } from "@/lib/supabase/commission";
import { useLiveSettings } from "@/lib/system-settings";

const baht = (n: number) =>
  n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STATUS: Record<CommissionRow["status"], { label: string; cls: string }> = {
  pending: { label: "รออนุมัติ", cls: "t-late" },
  approved: { label: "อนุมัติแล้ว", cls: "t-ok" },
  rejected: { label: "ไม่อนุมัติ", cls: "t-miss" },
};

export function MyCommissionPage() {
  const [rows, setRows] = useState<CommissionRow[] | null>(null);
  const payDay = useLiveSettings().rates.commissionPayDay;

  useEffect(() => {
    let alive = true;
    void fetchCommissions()
      .then((list) => {
        if (alive) setRows(list);
      })
      .catch(() => {
        if (alive) setRows([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const list = rows ?? [];
  const waiting = list.filter((r) => r.status === "pending");
  const ok = list.filter((r) => r.status === "approved");
  const sum = (xs: CommissionRow[]) => xs.reduce((a, r) => a + r.amount, 0);

  /* จัดกลุ่มตามเดือนที่ลูกค้าชำระ — ใหม่สุดอยู่บน */
  const months = [...new Set(list.map((r) => r.month))];

  return (
    <div className="mx-auto max-w-[840px] space-y-4 px-4 py-5">
      <div className="max-md:hidden">
        <div className="bar">
          <div>
            <h1>ค่าคอมมิชชัน</h1>
          </div>
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-muted-foreground">
        คิดจากเงินที่ลูกค้าชำระจริง แยกตามโปรเจค · ผู้จัดการทั่วไปอนุมัติก่อน
        แล้วจ่ายรวมในเงินเดือนงวดวันที่ {payDay} ของเดือนถัดไป
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="glass rounded-[16px] px-4 py-3.5">
          <p className="text-[12.5px] text-muted-foreground">รออนุมัติ</p>
          <p className="num mt-0.5 text-[20px] font-bold">{baht(sum(waiting))}</p>
          <p className="text-[12px] text-muted-foreground">{waiting.length} รายการ</p>
        </div>
        <div className="glass rounded-[16px] px-4 py-3.5">
          <p className="text-[12.5px] text-muted-foreground">อนุมัติแล้ว</p>
          <p className="num mt-0.5 text-[20px] font-bold">{baht(sum(ok))}</p>
          <p className="text-[12px] text-muted-foreground">{ok.length} รายการ</p>
        </div>
      </div>

      {rows === null ? (
        <p className="py-10 text-center text-[13px] text-muted-foreground">กำลังอ่าน…</p>
      ) : list.length === 0 ? (
        <section className="glass rounded-[18px] px-4 py-10 text-center sm:px-5">
          <p className="text-[13px] text-muted-foreground">
            ยังไม่มีค่าคอม — จะขึ้นหลังผู้จัดการทั่วไปคิดยอดค่าคอมจากใบเสร็จของดีลที่คุณขายแล้ว
          </p>
        </section>
      ) : (
        months.map((m) => (
          <section key={m} className="glass overflow-hidden rounded-[18px]">
            <div className="border-b border-border px-4 py-3.5 sm:px-5">
              <h2 className="text-[14.5px] font-bold">ลูกค้าชำระเดือน {thaiMonth(m)}</h2>
            </div>
            <ul className="px-4 pb-4 sm:px-5">
              {list
                .filter((r) => r.month === m)
                .map((r) => (
                  <li key={r.id} className="border-b border-border py-3 last:border-b-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <b className="text-[14px] font-semibold">{r.project || r.dealNo || "—"}</b>
                      <span className={`tag ${STATUS[r.status].cls}`}>
                        <i />
                        {STATUS[r.status].label}
                      </span>
                    </div>
                    <p className="num mt-1 text-[12.5px] text-muted-foreground">
                      ลูกค้าชำระ {baht(r.base)} บาท × {r.rate}% ={" "}
                      <b className="font-semibold text-foreground">{baht(r.amount)} บาท</b>
                      {r.status === "approved" && ` · จ่ายในเงินเดือน ${thaiMonth(r.payMonth)}`}
                    </p>
                    {r.note && <p className="mt-1 text-[12px] text-muted-foreground">{r.note}</p>}
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
