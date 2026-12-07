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
import { approverOf, hasNoApprover, roleLabel, useApprovalRoute, useRole, type RequestKind } from "@/lib/role";
import { fetchApprover, type RealApprover } from "@/lib/supabase/approver";

export function ApproverNote({
  kind,
  month,
  ceo = false,
  kinds,
}: {
  kind: RequestKind;
  /** เดือนของใบเบิก — ส่งมาแล้วฐานข้อมูลจะคิดผู้อนุมัติตามประเภทค่าใช้จ่ายในใบ */
  month?: string;
  /** ใบเบิกใบนี้มีค่าใช้จ่ายอื่นปนอยู่ — ใช้พลิกป้ายทันทีระหว่างรอคำตอบจากฐานข้อมูล */
  ceo?: boolean;
  /** ประเภทค่าใช้จ่ายที่กำลังกรอกอยู่ในใบร่าง — ฐานข้อมูลยังไม่เห็นแถวพวกนี้ ต้องส่งไปให้คิดด้วย */
  kinds?: string[];
}) {
  const role = useRole();
  const route = useApprovalRoute();
  /* ค่าใช้จ่ายอื่นปนแถวเดียว ทั้งใบขึ้นผู้บริหาร (SRS 3.2.10 · รอบที่ 268) */
  const boss = ceo
    ? { role: "ceo" as const, name: "", title: roleLabel("ceo") }
    : approverOf(role, kind, route);
  /* เก็บคำตอบคู่กับคำถามที่ถามไป — ประเภทค่าใช้จ่ายเปลี่ยนแล้วคำตอบเก่าต้องไม่ค้างบนป้าย */
  const sent = kinds ? kinds.filter(Boolean) : undefined;
  const ask = `${kind}|${month ?? ""}|${ceo ? "ceo" : ""}|${sent ? sent.join(",") : ""}`;
  const [got, setGot] = useState<{ ask: string; who: RealApprover | null } | null>(null);
  const real = got && got.ask === ask ? got.who : null;

  useEffect(() => {
    let alive = true;
    void fetchApprover(kind, month, sent)
      .then((r) => {
        if (alive) setGot({ ask, who: r });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    /* sent มาจาก kinds ซึ่งเปลี่ยนค่าใหม่ทุกครั้งที่หน้าจอวาด จึงดูที่ ask แทน */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, kind, month]);

  /* ผู้อนุมัติที่ตั้งไว้เป็นคนเดียวกับผู้ยื่น — ยื่นไม่ได้ ต้องบอกไปเลย
     ไม่ใช่ปล่อยให้ใบไปนอนอยู่ในคิวของตัวเอง (ผู้ใช้ตัดสิน 24 ก.ย. 2569)
     ฐานข้อมูลตอบมาแล้วว่ามีสายจริง ให้เชื่อฐานข้อมูลก่อนเสมอ */
  if (!real && !ceo && hasNoApprover(role, kind, route)) {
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
