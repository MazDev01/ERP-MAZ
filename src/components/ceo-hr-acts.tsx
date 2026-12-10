"use client";

/*
 * ผู้บริหารทำรายการแทนฝ่ายบุคคล (#30 · รอบที่ 306)
 *
 * ฝ่ายบุคคลเติมเวลา แก้นาทีมาสาย และบันทึกวันลาให้ตัวเองไม่ได้ (รอบ 302) ผู้บริหารต้องทำแทน
 * ใช้กล่องเดียวกับของฝ่ายบุคคล รายชื่อมาจากฐานข้อมูล จึงมีเฉพาะคนที่ผู้บริหารมีสิทธิ์จริง
 * ผลตรวจ "มาทำงานจริง / ขาดงาน" ยังเป็นของฝ่ายบุคคลคนเดียว จึงไม่มีปุ่มที่นี่
 */

import { useEffect, useState } from "react";
import { thaiMonth } from "@/lib/format";
import { hrPos, isDaily, recIn, type Employee } from "@/lib/hr-data";
import { useHr } from "@/lib/hr-store";
import { useHrTime } from "@/lib/hr-link";
import { leaveTypes } from "@/lib/leave-data";
import { fetchEditableStaff } from "@/lib/supabase/hr-review";
import { PastLeave } from "./hr-employee-detail";
import { DayDetail } from "./hr-timesheet-page";
import { Sheet } from "./lead-dialogs";

export function CeoHrActs() {
  const hr = useHr();
  const time = useHrTime();
  const [codes, setCodes] = useState<string[]>([]);
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<{ kind: "time" | "leave"; emp: Employee } | null>(null);

  useEffect(() => {
    void fetchEditableStaff().then(setCodes);
  }, []);

  const staff = hr.emp.filter((e) => codes.includes(e.id) && e.status === "active");
  if (staff.length === 0 || hr.periods.length === 0) return null;

  const month = picked || hr.periods[hr.periods.length - 1].month;
  const period = hr.periods.find((p) => p.month === month)!;

  return (
    <section className="glass mt-4 rounded-[14px] px-5 py-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-bold">ทำรายการแทนฝ่ายบุคคล</h2>
          <p className="text-[12.5px] text-muted-foreground">ฝ่ายบุคคลแก้เวลาและวันลาของตัวเองไม่ได้</p>
        </div>
        <select
          value={month}
          onChange={(e) => setPicked(e.target.value)}
          aria-label="รอบเวลาทำงาน"
          className="field-control h-9 rounded-[10px] px-2 text-[13px]"
        >
          {hr.periods.map((p) => (
            <option key={p.month} value={p.month}>
              {thaiMonth(p.month)}
            </option>
          ))}
        </select>
      </div>
      <ul className="mt-2 divide-y divide-border">
        {staff.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2.5 py-2.5">
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px] font-semibold">{e.name}</b>
              <em className="block text-[11.5px] text-muted-foreground not-italic">{hrPos(e.pos).label}</em>
            </span>
            <button type="button" className="btn glass-thin btn-mini" onClick={() => setOpen({ kind: "time", emp: e })}>
              เวลาทำงาน
            </button>
            <button type="button" className="btn glass-thin btn-mini" onClick={() => setOpen({ kind: "leave", emp: e })}>
              บันทึกวันลา
            </button>
          </li>
        ))}
      </ul>

      {open?.kind === "time" && (
        <DayDetail
          emp={open.emp}
          month={month}
          locked={isDaily(open.emp) ? period.dayClosed : period.closed}
          rec={recIn(time, open.emp.id, month)}
          canJudge={false}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "leave" && (
        <Sheet
          title={`บันทึกวันลา ${open.emp.name}`}
          onClose={() => setOpen(null)}
          footer={
            <button type="button" className="btn glass-thin" onClick={() => setOpen(null)}>
              ปิด
            </button>
          }
        >
          <PastLeave emp={open.emp} types={leaveTypes()} />
        </Sheet>
      )}
    </section>
  );
}
