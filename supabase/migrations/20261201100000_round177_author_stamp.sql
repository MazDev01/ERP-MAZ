/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 177 · ชื่อคนเขียน ต้องเป็นชื่อคนที่ล็อกอินจริง

   ไล่ยิงคำสั่งตรง (1 ธ.ค. 2569) พบว่าพนักงานโพสต์ข้อความในแชทของโปรเจค
   โดยใส่ชื่อคนอื่นได้ เพราะช่อง "ใครเขียน" เป็นข้อความที่หน้าจอส่งมาเอง
   ช่องแบบเดียวกันมีอีกหลายตาราง (ประวัติการแก้ลูกค้า · บันทึกของทีมก่อนการขาย ·
   ใบย้ายงาน · ไฟล์ที่อัปโหลด ฯลฯ) ทั้งหมดใช้แสดงว่า "ใครทำ" จึงสวมชื่อกันไม่ได้

   วิธีแก้: ทริกเกอร์ทับชื่อด้วยชื่อของคนที่ล็อกอินเสมอ
   ถ้าระบบยังไม่รู้จักชื่อคนนั้น (เช่น ผู้บริหารที่ไม่มีแถวในทะเบียนพนักงาน)
   ให้คงค่าที่ส่งมา — กันการสวมชื่อโดยไม่ทำให้ของเดิมพัง

   ไม่แตะ review_comments.author (ลูกค้าเขียนผ่านลิงก์ ไม่มีบัญชีในระบบ)
   และ pm_events.who (รายชื่อผู้เข้าร่วม ไม่ใช่ชื่อคนเขียน)
   ═══════════════════════════════════════════════════════════════════ */

/** ชื่อของคนที่ล็อกอินอยู่ — ว่างแปลว่าระบบยังไม่รู้จักชื่อ (ไม่มีแถวในทะเบียน) */
create or replace function public.my_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
           nullif(trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')), ''),
           nullif(a.display_name, ''),
           '')
    from public.user_accounts a
    left join public.employees e on e.id = a.employee_id
   where a.user_id = auth.uid()
$$;

comment on function public.my_name() is 'ชื่อของคนที่ล็อกอินอยู่ ใช้ทับช่อง "ใครเขียน" (รอบที่ 177)';
revoke all on function public.my_name() from public, anon;
grant execute on function public.my_name() to authenticated;

/** ทับช่องชื่อคนเขียน (ชื่อช่องส่งมาทาง tg_argv[0]) ด้วยชื่อของคนที่ล็อกอิน */
create or replace function public.stamp_author() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_col text := tg_argv[0];
  v_me  text := public.my_name();
begin
  if coalesce(v_me, '') = '' then
    return new;
  end if;
  return jsonb_populate_record(new, jsonb_build_object(v_col, v_me));
end $$;

comment on function public.stamp_author() is 'ทับชื่อคนเขียนด้วยชื่อของคนที่ล็อกอิน (รอบที่ 177)';

do $$
declare
  t text;
  c text;
  pair text[];
begin
  foreach pair slice 1 in array array[
    array['project_chat', 'who'],
    array['project_acts', 'who'],
    array['task_talks', 'who'],
    array['task_asks', 'by_name'],
    array['presales_notes', 'by_name'],
    array['presales_rounds', 'by_name'],
    array['presales_templates', 'by_name'],
    array['proposal_templates', 'by_name'],
    array['project_docs', 'by_name'],
    array['project_drafts', 'by_name'],
    array['project_transfers', 'by_name'],
    array['pm_event_edits', 'by_name'],
    array['followup_moves', 'by_name'],
    array['customer_changes', 'by_name'],
    array['lead_files', 'by_name'],
    array['bill_scans', 'by_name'],
    array['billing_requests', 'by_name'],
    array['deal_contracts', 'by_name'],
    array['deal_contract_docs', 'by_name'],
    array['ad_contents', 'by_name'],
    array['leave_clash_ok', 'by_name'],
    array['setting_log', 'by_name']
  ]
  loop
    t := pair[1];
    c := pair[2];
    execute format('drop trigger if exists %I on public.%I', t || '_author', t);
    execute format(
      'create trigger %I before insert on public.%I for each row execute function public.stamp_author(%L)',
      t || '_author', t, c);
  end loop;
end $$;
