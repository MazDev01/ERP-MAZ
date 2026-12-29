-- ─────────────────────────────────────────────────────────────────────
-- รอบจ่ายรายสัปดาห์พนักงานทดลองงาน (ME-P15) — เฟสที่ 2: ผ่อน CHECK ของคีย์รอบ
--
-- เฟส 1 (รอบ 559) เพิ่มฟังก์ชันคำนวณช่วงสัปดาห์ไว้แล้ว โดยคีย์รอบสัปดาห์
-- เป็นข้อความ 'YYYY-MM-DD' (วันจันทร์ต้นสัปดาห์) ต่างจากคีย์รายเดือน 'YYYY-MM'
--
-- เฟสนี้ "ขยายข้อจำกัด" ของตารางจ่ายเงินให้รองรับคีย์สัปดาห์และกลุ่ม 'week'
-- เท่านั้น ยังไม่แตะการคิดเงิน ไม่เปลี่ยนพฤติกรรมของรอบรายเดือน/รายวันเดิมเลย
--   · คอลัมน์ month: จาก '^\d{4}-\d{2}$' เป็น '^\d{4}-\d{2}(-\d{2})?$'
--     (รับทั้ง 'YYYY-MM' เดิม และ 'YYYY-MM-DD' ใหม่ · แถวเดิมทั้งหมดยังผ่าน)
--   · คอลัมน์ pay_group: จาก ('month','day') เป็น ('month','day','week')
--
-- ใช้ชื่อ constraint ตามที่ Postgres ตั้งอัตโนมัติให้ inline column check
-- (<table>_<column>_check) · drop if exists ก่อนเพิ่มใหม่ · ยืนยันด้วย
-- tools/ci/week-key-constraints-test.mjs ว่าคีย์สัปดาห์เข้าได้และของเสียยังถูกปัด
-- ─────────────────────────────────────────────────────────────────────

-- ── month: ผ่อนให้รับวันต่อท้ายได้ (คีย์รอบสัปดาห์) ──
alter table public.pay_periods   drop constraint if exists pay_periods_month_check;
alter table public.pay_periods   add  constraint pay_periods_month_check   check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.payruns       drop constraint if exists payruns_month_check;
alter table public.payruns       add  constraint payruns_month_check       check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.pay_extras    drop constraint if exists pay_extras_month_check;
alter table public.pay_extras    add  constraint pay_extras_month_check    check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.pay_adjusts   drop constraint if exists pay_adjusts_month_check;
alter table public.pay_adjusts   add  constraint pay_adjusts_month_check   check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.pay_approvals drop constraint if exists pay_approvals_month_check;
alter table public.pay_approvals add  constraint pay_approvals_month_check check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.payslips      drop constraint if exists payslips_month_check;
alter table public.payslips      add  constraint payslips_month_check      check (month ~ '^\d{4}-\d{2}(-\d{2})?$');
alter table public.payslip_lines drop constraint if exists payslip_lines_month_check;
alter table public.payslip_lines add  constraint payslip_lines_month_check check (month ~ '^\d{4}-\d{2}(-\d{2})?$');

-- ── pay_group: เพิ่มกลุ่ม 'week' ──
alter table public.pay_periods   drop constraint if exists pay_periods_pay_group_check;
alter table public.pay_periods   add  constraint pay_periods_pay_group_check   check (pay_group in ('month', 'day', 'week'));
alter table public.payruns       drop constraint if exists payruns_pay_group_check;
alter table public.payruns       add  constraint payruns_pay_group_check       check (pay_group in ('month', 'day', 'week'));
alter table public.pay_approvals drop constraint if exists pay_approvals_pay_group_check;
alter table public.pay_approvals add  constraint pay_approvals_pay_group_check check (pay_group in ('month', 'day', 'week'));
alter table public.payslips      drop constraint if exists payslips_pay_group_check;
alter table public.payslips      add  constraint payslips_pay_group_check      check (pay_group in ('month', 'day', 'week'));
alter table public.payslip_lines drop constraint if exists payslip_lines_pay_group_check;
alter table public.payslip_lines add  constraint payslip_lines_pay_group_check check (pay_group in ('month', 'day', 'week'));
