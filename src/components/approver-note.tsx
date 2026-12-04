"use client";

/*
 * บอกว่าคำขอที่ยื่นจากหน้านี้ไปถึงใคร
 *
 * ถามฐานข้อมูลด้วยฟังก์ชันตัวเดียวกับที่ใช้ประทับผู้อนุมัติลงใบ (route_of)
 * ชื่อมาจากทะเบียนพนักงานจริง ป้ายกับใบจึงพูดตรงกันเสมอ (รอบที่ 265)
 *
 * ยังไม่ได้คำตอบจากฐานข้อมูล (กำลังโหลด หรือไม่ได้ต่อฐานข้อมูล) ใช้สายอนุมัติในเครื่องไปก่อน
 */

import { useEffect, useState } from "react";
import { approverOf, hasNoApprover, useApprovalRoute, useRole, type RequestKind } from "@/lib/role";
import { fetchApprover, type RealApprover } from "@/lib/supabase/approver";

export function ApproverNote({ kind }: { kind: RequestKind }) {
  const role = useRole();
  const route = useApprovalRoute();
  const boss = approverOf(role, kind, route);
  const [real, setReal] = useState<RealApprover | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchApprover(kind)
      .then((r) => {
        if (alive) setReal(r);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kind]);

  /* ผู้อนุมัติที่ตั้งไว้เป็นคนเดียวกับผู้ยื่น — ยื่นไม่ได้ ต้องบอกไปเลย
     ไม่ใช่ปล่อยให้ใบไปนอนอยู่ในคิวของตัวเอง (ผู้ใช้ตัดสิน 24 ก.ย. 2569)
     ฐานข้อมูลตอบมาแล้วว่ามีสายจริง ให้เชื่อฐานข้อมูลก่อนเสมอ */
  if (!real && hasNoApprover(role, kind, route)) {
    return (
      <p className="font-medium text-destructive">
        คำขอนี้ยังไม่มีผู้อนุมัติ — ผู้อนุมัติที่ตั้งไว้เป็นคนเดียวกับผู้ยื่น
        ให้ผู้ดูแลระบบแก้สายอนุมัติที่ตั้งค่าระบบ › ตำแหน่งและสายอนุมัติก่อน
      </p>
    );
  }

  const name = real?.name || boss.name;
  const title = real?.title || boss.title;
  /* ตำแหน่งผู้อนุมัติที่ยังไม่มีใครอยู่ในทะเบียน — ใบจะค้างรอ บอกไว้ดีกว่าให้ผู้ยื่นสงสัย */
  const nobody = real ? real.name === "" : boss.role === null;

  return (
    <p>
      ยื่นถึง {name || title} {name ? `· ${title}` : ""}
      {nobody && <span className="text-muted-foreground"> · ยังไม่มีใครอยู่ในตำแหน่งนี้ ใบจะค้างรอไว้ก่อน</span>}
    </p>
  );
}
