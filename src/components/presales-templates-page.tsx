"use client";

/*
 * คลังเทมเพลต — ทีมก่อนการขาย (บทบาท ps) · หน้า /presales-templates
 *
 * ยังไม่มีไฟล์ต้นแบบของหน้านี้ ผู้ใช้สั่งให้ทำก่อน จึงยึดหน้าตาตามหน้าพี่น้อง
 * (งานก่อนการขาย · แดชบอร์ด) — แถบหัวหน้า · แผงกระจก · แท็บ · ตารางที่คลี่เป็นการ์ดบนมือถือ
 *
 *   กรองด้วยดรอปดาวน์ประเภทบริการ + ช่องค้นหา · แท็บแยกชนิด (ไฟล์ PDF · Canva · ลิงก์)
 *   เพิ่ม/แก้ไขในหน้าต่างเดียวกัน · ลบต้องยืนยันสั้น ๆ ก่อน
 *   เทมเพลตถูกเลือกไปแนบในหน้าส่งงาน (presales-work) แล้วนับจำนวนครั้งที่ใช้ให้เอง
 */

import { useState } from "react";
import { thaiDate } from "@/lib/format";
import { serviceLabel, services, activeServices } from "@/lib/pm-data";
import { usePsMe } from "@/lib/presales-work";
import {
  addTemplate,
  fileKindOf,
  linkKind,
  toggleTemplateOff,
  updateTemplate,
  useTemplates,
  type PresalesTemplate,
  type TemplateKind,
} from "@/lib/presales-templates";
import { ConfirmDialog } from "./confirm-dialog";
import { FileDrop, type PickedFile } from "./file-drop";
import { getFile, openStoredFile } from "@/lib/file-store";
import { openFileInTab, FILE_REASON, MAX_FILE_BYTES, PPT_MIME } from "@/lib/supabase/files";
import { PlusIcon } from "./icons";
import { Sheet } from "./lead-dialogs";
import { useAddOption } from "./add-option";
import { SearchBox } from "./sales-ui";

/*
 * เทมเพลตรับเฉพาะ PDF และ PowerPoint — กันไฟล์ชนิดอื่น (เช่น .docx .xlsx) ตั้งแต่ตอนแนบ
 * ไม่ให้เกิดแถวที่บันทึกชื่อไว้แล้วแต่ส่งไฟล์ไม่ผ่าน จนเปิดไม่ได้ (รายงานปัญหา PRS-P17)
 */
const TEMPLATE_MIME = ["application/pdf", ...PPT_MIME];
function templateReject(file: File): string | null {
  if (file.size > MAX_FILE_BYTES) return FILE_REASON.too_big;
  if (file.type && !TEMPLATE_MIME.includes(file.type)) return "รับเฉพาะ PDF และ PowerPoint (PPT · PPTX)";
  return null;
}

type Tab = "all" | TemplateKind;

const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "ทั้งหมด" },
  { key: "ppt", label: "PowerPoint" },
  { key: "pdf", label: "ไฟล์ PDF" },
  { key: "canva", label: "Canva" },
  { key: "link", label: "ลิงก์" },
];

const KIND_LABEL: Record<TemplateKind, string> = {
  ppt: "PowerPoint",
  pdf: "ไฟล์ PDF",
  canva: "ลิงก์ Canva",
  link: "ลิงก์",
};

/** ป้ายชนิด — สีเดียวกับป้ายเอกสารในหน้าข้อเสนอ (proposal-doc: ลิงก์สีเขียวน้ำทะเล · ไฟล์สีแดง) */
export function TemplateKindTag({ kind }: { kind: TemplateKind }) {
  return (
    <span
      className={`inline-block shrink-0 rounded-full px-2 py-px text-[10.5px] font-bold whitespace-nowrap ${
        kind === "pdf"
          ? "bg-[var(--destructive-soft)] text-destructive"
          : kind === "ppt"
            ? "bg-[#fdedd6] text-[#94500a]"
            : "bg-[#e7fbfc] text-[#0b8f95]"
      }`}
    >
      {KIND_LABEL[kind]}
    </span>
  );
}

export function PresalesTemplatesPage() {
  const list = useTemplates();
  const [query, setQuery] = useState("");
  const [service, setService] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  /* หน้าต่างเพิ่ม/แก้ไข — "new" = เพิ่มใหม่ · อื่น ๆ = รหัสเทมเพลตที่แก้ */
  const [editing, setEditing] = useState<string | null>(null);
  /* เลิกใช้แทนการลบ — ข้อเสนอเก่าที่อ้างเทมเพลตนี้ต้องตามย้อนได้ (เจ้าของสั่ง 6 ต.ค. 2569) */
  const [retiring, setRetiring] = useState<PresalesTemplate | null>(null);
  /** เปิดไฟล์ไม่ได้เพราะอะไร — เช่น อัปโหลดจากเครื่องอื่นหรือล้างข้อมูลไปแล้ว */
  const [openError, setOpenError] = useState("");

  /* กรองด้วยบริการกับคำค้นก่อน แล้วค่อยแบ่งแท็บ ตัวเลขบนแท็บจะได้ตรงกับที่กรองอยู่ */
  const q = query.trim().toLowerCase();
  const filtered = list
    .filter((t) => !service || t.service === service)
    .filter((t) => !q || `${t.name} ${t.note} ${t.file} ${serviceLabel(t.service)}`.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const countOf = (k: Tab) => (k === "all" ? filtered.length : filtered.filter((t) => t.kind === k).length);
  const rows = tab === "all" ? filtered : filtered.filter((t) => t.kind === tab);
  /* จัดกลุ่มตามบริการตามต้นแบบ — ที่ยังใช้อยู่ขึ้นก่อน ที่เลิกใช้แล้วไปท้ายกลุ่ม */
  const groups = services()
    .map((sv) => ({
      key: sv.key,
      label: sv.label,
      items: rows
        .filter((t) => t.service === sv.key)
        .sort((a, b) => Number(Boolean(a.off)) - Number(Boolean(b.off))),
    }))
    .filter((g) => g.items.length > 0);
  /* บริการที่ถูกลบออกจากข้อมูลหลักไปแล้ว แต่ยังมีเทมเพลตค้างอยู่ — ไม่ปล่อยให้หายไปเฉย ๆ */
  const known = new Set(services().map((sv) => sv.key));
  const orphan = rows.filter((t) => !known.has(t.service));
  if (orphan.length) groups.push({ key: "_other", label: "บริการอื่น", items: orphan });
  const current = editing && editing !== "new" ? list.find((t) => t.id === editing) : undefined;

  return (
    <div className="space-y-4">
      {openError && (
        <p role="alert" className="rounded-xl bg-[var(--destructive-soft)] px-3 py-2 text-[12.5px] font-medium text-destructive">
          {openError}
        </p>
      )}
      <div className="bar">
        <div>
          <p>เทมเพลตข้อเสนอที่ใช้ซ้ำได้ {list.length} รายการ</p>
        </div>
        <div className="tools w-full flex-wrap sm:w-auto sm:flex-nowrap">
          <select
            value={service}
            onChange={(e) => setService(e.target.value)}
            aria-label="กรองตามบริการ"
            className="field-control h-10 w-full cursor-pointer text-[13.5px] sm:!w-[190px]"
          >
            <option value="">ทุกบริการ</option>
            {services().map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <SearchBox value={query} onChange={setQuery} placeholder="ค้นหาชื่อเทมเพลตหรือหมายเหตุ" />
          <button
            type="button"
            onClick={() => setEditing("new")}
            className="btn solid btn-solid btn-block-mobile fab-mobile shrink-0"
          >
            <PlusIcon className="size-[15px]" strokeWidth={2.2} />
            <span className="lbl">เพิ่มเทมเพลต</span>
          </button>
        </div>
      </div>

      <section className="panel glass flex flex-col">
        <div className="strip">
          <div className="tabs">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={tab === t.key ? "on" : ""}
                onClick={() => setTab(t.key)}
              >
                {t.label} <b>{countOf(t.key)}</b>
              </button>
            ))}
          </div>
        </div>

        <div className="scroll-stable min-h-0 flex-1 overflow-auto">
          <table className="data-table cards-sm">
            <thead>
              <tr>
                <th className="min-w-[240px]">ชื่อเทมเพลต</th>
                <th style={{ width: 150 }}>บริการ</th>
                <th style={{ width: 110 }}>ชนิด</th>
                <th className="max-[1000px]:hidden" style={{ width: 80 }}>
                  ใช้แล้ว
                </th>
                <th style={{ width: 150 }}>แก้ล่าสุด</th>
                <th style={{ width: 196 }} aria-label="จัดการ" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-7 text-center text-muted-foreground">
                    {list.length === 0 ? "ยังไม่มีเทมเพลต กด “เพิ่มเทมเพลต” เพื่อเริ่ม" : "ไม่พบเทมเพลตที่ตรงกับที่ค้นหา"}
                  </td>
                </tr>
              ) : (
                groups.flatMap((g) => [
                  /* หัวข้อกลุ่มบริการ (ตามต้นแบบ presales-templates.html) — บอกจำนวนที่ยังใช้อยู่ */
                  <tr key={`h-${g.key}`} className="group-row max-sm:!block">
                    <td colSpan={6} className="!bg-muted/60 !py-2 text-[12.5px] font-bold max-sm:!block">
                      {g.label}{" "}
                      <b className="num ml-1 font-semibold text-muted-foreground">
                        ใช้อยู่ {g.items.filter((x) => !x.off).length} รายการ
                      </b>
                    </td>
                  </tr>,
                  ...g.items.map((t) => (
                  <tr key={t.id} className={t.off ? "opacity-60" : ""}>
                    <td className="min-w-[240px] max-sm:!block max-sm:!text-left max-sm:[&>*]:!text-left">
                      {/* กดชื่อเทมเพลตแล้วเปิดได้เลย ไม่ต้องเล็งปุ่มเล็ก ๆ ด้านล่าง (ตรวจการกด 2 ต.ค. 2569) */}
                      {t.url ? (
                        <a
                          href={t.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold break-words hover:text-primary hover:underline max-sm:-my-1.5 max-sm:inline-flex max-sm:min-h-9 max-sm:items-center"
                        >
                          {t.name}
                        </a>
                      ) : (
                        <b className="font-semibold break-words">{t.name}</b>
                      )}
                      {t.off && (
                        <span className="ml-2 rounded-full bg-muted px-2 py-px text-[10.5px] font-bold text-muted-foreground">
                          เลิกใช้แล้ว
                        </span>
                      )}
                      <span className="why">{t.note || (t.url ? t.url : t.file)}</span>
                    </td>
                    <td data-label="บริการ">
                      <span>{serviceLabel(t.service)}</span>
                    </td>
                    <td data-label="ชนิด">
                      <span>
                        <TemplateKindTag kind={t.kind} />
                      </span>
                    </td>
                    <td data-label="ใช้แล้ว" className="num max-[1000px]:hidden">
                      <span>{t.uses} ครั้ง</span>
                    </td>
                    <td data-label="แก้ล่าสุด">
                      <span className="flex flex-col">
                        <span className="num">{thaiDate(t.updatedAt)}</span>
                        <span className="text-[12px] text-muted-foreground">{t.uploadedBy}</span>
                      </span>
                    </td>
                    <td className="max-sm:!justify-end">
                      {/* มือถือ — ปุ่มสามปุ่มแบ่งเต็มแถวของการ์ด สูงพอให้นิ้วกด */}
                      <span className="flex flex-wrap justify-end gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-3 max-sm:gap-2 max-sm:[&>*]:h-10! max-sm:[&>*]:justify-center max-sm:[&>*]:text-[13px]!">
                        {t.url ? (
                          <a
                            href={t.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn glass-thin btn-mini"
                          >
                            เปิด
                          </a>
                        ) : t.path || t.fileId ? (
                          /*
                           * ไฟล์ในถังของระบบเปิดได้ทุกเครื่อง (รอบที่ 158)
                           * เทมเพลตที่อัปก่อนรอบนั้นมีแต่ไฟล์ในเครื่องคนอัป จึงถอยไปเปิดจากเครื่องนี้
                           */
                          <button
                            type="button"
                            className="btn glass-thin btn-mini"
                            onClick={async () => {
                              if (t.path) {
                                /* เปิดแท็บไว้ก่อน await เพื่อไม่ให้ Safari/ตัวบล็อกป๊อปอัปตัดทิ้งเงียบ ๆ
                                   (รายงานปัญหา PRS-P12) */
                                const ok = await openFileInTab(t.path);
                                if (!ok) setOpenError("เปิดไฟล์ไม่ได้ ลองใหม่อีกครั้ง");
                                return;
                              }
                              const why = await openStoredFile(t.fileId!);
                              if (why) setOpenError(why);
                            }}
                          >
                            เปิด
                          </button>
                        ) : (
                          /* เทมเพลตชุดตั้งต้นมีแต่ชื่อไฟล์ ยังไม่มีตัวไฟล์ให้เปิด */
                          <button
                            type="button"
                            className="btn glass-thin btn-mini opacity-50"
                            disabled
                            title="เทมเพลตชุดตั้งต้นยังไม่มีไฟล์จริง — อัปโหลดไฟล์ใหม่แล้วจะเปิดได้"
                          >
                            เปิด
                          </button>
                        )}
                        <button type="button" className="btn glass-thin btn-mini" onClick={() => setEditing(t.id)}>
                          แก้ไข
                        </button>
                        {t.off ? (
                          <button type="button" className="btn glass-thin btn-mini" onClick={() => toggleTemplateOff(t.id)}>
                            ใช้อีกครั้ง
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn glass-thin btn-mini hover:!border-destructive hover:!text-destructive"
                            onClick={() => setRetiring(t)}
                          >
                            เลิกใช้
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  )),
                ])
              )}
            </tbody>
          </table>
        </div>
      </section>

      {editing && (
        <TemplateDialog key={editing} template={current} onClose={() => setEditing(null)} />
      )}

      <ConfirmDialog
        open={Boolean(retiring)}
        title="เลิกใช้เทมเพลตนี้?"
        description="เลิกใช้แล้วจะไม่ขึ้นให้เลือกตอนส่งข้อเสนอ แต่ยังอยู่ในคลัง ข้อเสนอเก่าที่ใช้ฉบับนี้จึงยังตามย้อนได้ · กลับมาใช้ใหม่ได้ทุกเมื่อ"
        detail={retiring?.name}
        confirmLabel="เลิกใช้"
        tone="destructive"
        onConfirm={() => {
          if (retiring) toggleTemplateOff(retiring.id);
          setRetiring(null);
        }}
        onCancel={() => setRetiring(null)}
      />
    </div>
  );
}

/** หน้าต่างเพิ่ม/แก้ไขเทมเพลต — ไฟล์หรือลิงก์ได้ทีละหนึ่งรายการ แนบใหม่แทนของเดิมเลย */
function TemplateDialog({ template: t, onClose }: { template?: PresalesTemplate; onClose: () => void }) {
  const ME = usePsMe();
  const [name, setName] = useState(t?.name ?? "");
  const [service, setService] = useState(t?.service ?? "");
  /* เพิ่มบริการใหม่ได้จากหน้างาน (ข้อมูลหลัก · หัวข้อบริการ HR-16) */
  const addSvc = useAddOption({ catalog: "services" }, setService);
  const [files, setFiles] = useState<PickedFile[]>(() =>
    t ? [{ id: `cur-${t.id}`, name: t.url ?? t.file, size: t.size ?? 0, url: t.url, fileId: t.fileId }] : [],
  );
  const [note, setNote] = useState(t?.note ?? "");
  /* ขึ้นข้อความเตือนหลังกดบันทึกครั้งแรก ไม่ใช่ตั้งแต่เปิดหน้าต่าง */
  const [touched, setTouched] = useState(false);
  /* ไฟล์ขึ้นถังของระบบตั้งแต่รอบที่ 158 — ระหว่างส่งต้องกันกดซ้ำ และบอกเมื่อไม่สำเร็จ */
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");

  const problems = {
    name: !name.trim(),
    service: !service,
    file: files.length === 0,
  };

  function save() {
    setTouched(true);
    if (problems.name || problems.service || problems.file) return;
    const f = files[0];
    setSaveErr("");
    setSaving(true);
    const input = {
      name: name.trim(),
      service,
      kind: f.url ? linkKind(f.url) : fileKindOf(f.name),
      file: f.name,
      url: f.url,
      size: f.url ? undefined : f.size,
      fileId: f.url ? undefined : (f.fileId ?? t?.fileId),
      note: note.trim(),
    };
    /*
     * ส่งตัวไฟล์ขึ้นถังของระบบด้วย (รอบที่ 158) — คลังเป็นของทีม ไฟล์จึงต้องเปิดได้ทุกเครื่อง
     * ไฟล์ที่เพิ่งเลือกอยู่ในที่เก็บของเครื่อง (file-store) ประกอบกลับเป็นไฟล์ก่อนส่ง
     * แนบเป็นลิงก์หรือไม่ได้เปลี่ยนไฟล์ → ไม่ต้องส่งอะไรขึ้นถัง
     */
    void (async () => {
      let picked: File | undefined;
      const fresh = !f.url && f.fileId && f.fileId !== t?.fileId;
      if (fresh) {
        const saved = await getFile(f.fileId!);
        if (saved?.blob) picked = new File([saved.blob], saved.name, { type: saved.type || saved.blob.type });
      }
      const why = t ? await updateTemplate(t.id, input, picked) : await addTemplate(input, ME.name, picked);
      setSaving(false);
      if (why) {
        setSaveErr(why);
        return;
      }
      onClose();
    })();
  }

  const err = "mt-1.5 text-[12.5px] text-destructive";
  const lb = "mb-1.5 block text-[12.5px] font-semibold text-muted-foreground";

  return (
    <Sheet
      title={t ? "แก้ไขเทมเพลต" : "เพิ่มเทมเพลต"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            disabled={saving}
            onClick={save}
          >
            {saving ? "กำลังส่งไฟล์…" : t ? "บันทึก" : "เพิ่มเทมเพลต"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {saveErr && (
          <p className="rounded-[12px] bg-destructive/10 px-3.5 py-2.5 text-[12.5px] font-semibold text-destructive">
            {saveErr}
          </p>
        )}
        <div>
          <label htmlFor="tpl-name" className={lb}>
            ชื่อเทมเพลต <span className="text-destructive">*</span>
          </label>
          <input
            id="tpl-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="เช่น ข้อเสนอแผนธุรกิจ SME ฉบับมาตรฐาน"
            className="field-control"
            aria-invalid={touched && problems.name}
          />
          {touched && problems.name && <p className={err}>ตั้งชื่อเทมเพลต</p>}
        </div>

        <div>
          <label htmlFor="tpl-service" className={lb}>
            บริการ <span className="text-destructive">*</span>
          </label>
          {/* เพิ่มบริการใหม่จากหน้างานได้ ไม่ต้องไปหน้าตั้งค่าก่อน */}
          <select
            id="tpl-service"
            value={service}
            onChange={(e) => {
              if (addSvc.pick(e.target.value)) return;
              setService(e.target.value);
            }}
            className="field-control cursor-pointer"
            aria-invalid={touched && problems.service}
          >
            <option value="">— เลือกบริการ —</option>
            {activeServices(service).map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
            {addSvc.option}
          </select>
          {addSvc.dialog}
          {touched && problems.service && <p className={err}>เลือกบริการที่ใช้เทมเพลตนี้</p>}
        </div>

        <div>
          <p className={lb}>
            ไฟล์หรือลิงก์ <span className="text-destructive">*</span>
          </p>
          <FileDrop
            files={files}
            /* เก็บรายการล่าสุดรายการเดียว — แนบใหม่ = แทนของเดิม */
            onChange={(next) => setFiles(next.slice(-1))}
            title="ลากไฟล์มาวาง หรือกดเพื่อเลือกไฟล์"
            hint="ไฟล์ PDF หรือ PowerPoint หนึ่งไฟล์ หรือวางลิงก์ Canva แทนก็ได้"
            label="เลือกไฟล์เทมเพลต"
            accept=".pdf,.ppt,.pptx,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            /* ลากวางไฟล์ชนิดอื่นถูกปฏิเสธตั้งแต่ตอนแนบ ไม่หายเงียบตอนอัปโหลด (PRS-P17) */
            reject={templateReject}
            links
            linkPlaceholder="หรือวางลิงก์ เช่น Canva, Google Slides"
          />
          {touched && problems.file && <p className={err}>แนบไฟล์หรือลิงก์ของเทมเพลต</p>}
        </div>

        <div>
          <label htmlFor="tpl-note" className={lb}>
            หมายเหตุ
          </label>
          <textarea
            id="tpl-note"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="ใช้กับลูกค้าแบบไหน ต้องแก้ส่วนใดก่อนส่ง (ไม่บังคับ)"
            className="field-control resize-y py-2.5 leading-relaxed"
          />
        </div>
      </div>
    </Sheet>
  );
}
