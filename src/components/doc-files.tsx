"use client";

/*
 * ไฟล์แนบของใบที่ "ผู้ยื่น" มองเห็น (รายงานปัญหา ME-P08)
 *
 * ของเดิมฝั่งผู้ยื่นไม่เคยอ่านรายชื่อไฟล์กลับมาเลย — หน้าการลาไม่มีที่แสดง
 * หน้าโอทีไม่มีส่วนแสดงไฟล์ และหน้าเบิกขึ้น "ไม่ได้แนบ" เสมอแม้แนบไว้จริง
 * ทั้งที่ไฟล์ขึ้นถังแล้วและผู้อนุมัติกดเปิดดูได้ (ส่วน "เอกสารแนบ" ในหน้าอนุมัติ)
 *
 * ถังเป็นแบบส่วนตัว จึงขอลิงก์ชั่วคราวตอนกด ไม่ฝังลิงก์ถาวรไว้ในหน้า
 */

import { useEffect, useState } from "react";
import { fileUrl, listAttachments, type Attachment } from "@/lib/supabase/files";
import { leaveIdOf } from "@/lib/supabase/leave";
import { otIdOf } from "@/lib/supabase/ot";

type Kind = "leave" | "ot" | "expense";

export function DocFiles({
  kind,
  no,
  claimId,
  className,
}: {
  kind: Kind;
  /** เลขที่ใบ (ใบลา · ใบโอที) */
  no?: string;
  /** id ของใบเบิกในฐานข้อมูล */
  claimId?: string;
  className?: string;
}) {
  const [files, setFiles] = useState<Attachment[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id =
        kind === "leave" ? no && (await leaveIdOf(no)) : kind === "ot" ? no && (await otIdOf(no)) : claimId;
      if (!id) return;
      const list = await listAttachments(kind, id);
      if (alive) setFiles(list);
    })();
    return () => {
      alive = false;
    };
  }, [kind, no, claimId]);

  if (!files.length) return null;
  return (
    <span className={className ?? "mt-1 flex flex-wrap items-center gap-1.5 text-[12px]"}>
      <span className="text-muted-foreground">แนบ {files.length} ไฟล์:</span>
      {files.map((f) => (
        <button
          key={f.id}
          type="button"
          className="text-primary underline underline-offset-2"
          onClick={() => {
            void fileUrl(f.path).then((url) => {
              if (url) window.open(url, "_blank", "noopener");
            });
          }}
        >
          {f.name}
        </button>
      ))}
    </span>
  );
}
