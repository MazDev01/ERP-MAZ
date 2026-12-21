/*
 * รอบที่ 394 — เปิดให้ถัง "docs" รับไฟล์ PowerPoint ได้ (รายงานปัญหา PRS-P17)
 *
 * คลังเทมเพลตข้อเสนอมีชนิด "ppt" อยู่แล้ว (presales_templates.kind) และหน้าจอก็เดาชนิด
 * จากนามสกุล .ppt/.pptx ได้ แต่ที่ผ่านมาอัปโหลดไม่ผ่านเพราะถัง storage ตั้ง allowed_mime_types
 * ไว้แค่ รูป + PDF ตั้งแต่รอบที่ 4 ไฟล์ PowerPoint จึงถูกปฏิเสธที่ชั้น storage ก่อนถึง attachments
 *
 * เพิ่มสองชนิด — application/vnd.ms-powerpoint (.ppt) และ
 * application/vnd.openxmlformats-officedocument.presentationml.presentation (.pptx)
 * ฝั่งหน้าเว็บเพิ่มใน ALLOWED_MIME ชุดเดียวกันแล้ว (src/lib/supabase/files.ts)
 */

update storage.buckets
set allowed_mime_types = array[
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]
where id = 'docs';
