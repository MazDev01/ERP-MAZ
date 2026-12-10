/*
 * รอบที่ 304 (#43) — บันทึกของทีมถูกนับเป็นคอมเมนต์ลูกค้า
 *
 * รอบที่ 295 เปิดให้ทีมปักหมุดบนไฟล์ได้ (by_client = false) แต่ review_submit ยังนับ
 * ทุกแถวของรอบ ลูกค้าอนุมัติครบแล้วกดส่ง ใบงานจึงถูกตีกลับว่า "ลูกค้าขอแก้ 1 จุด"
 */

CREATE OR REPLACE FUNCTION public.review_submit(p_token text, p_all boolean DEFAULT false, p_pass text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_round    uuid := public.review_live(p_token, p_pass);
  v_comments int;
  v_left     int;
  v_status   text;
  v_r        record;
  v_task     int := 0;
begin
  if v_round is null then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  if p_all then
    update public.review_files set approved = true where round_id = v_round;
  end if;

  /* #43 — นับเฉพาะที่ลูกค้าเขียน บันทึกของทีมเป็นเรื่องภายใน ไม่ใช่คำขอแก้ของลูกค้า */
  select count(*) into v_comments from public.review_comments where round_id = v_round and by_client;
  select count(*) into v_left from public.review_files where round_id = v_round and approved = false;
  v_status := case when v_left = 0 and (p_all or v_comments = 0) then 'approved' else 'submitted' end;

  update public.review_rounds
     set status = v_status, submitted_at = now()
   where id = v_round
  returning * into v_r;

  /* ผลตรวจของลูกค้าขยับใบงานเอง (รอบที่ 124) */
  update public.project_tasks t
     set status  = case when v_status = 'approved' then 'done' else 'revise' end,
         pct     = case when v_status = 'approved' then 100 else t.pct end,
         done_at = case when v_status = 'approved' then now() else t.done_at end,
         back    = case when v_status = 'approved' then null
                        else jsonb_build_object('why', 'ลูกค้าขอแก้ ' || v_comments || ' จุด',
                                                'at', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI'),
                                                'by', 'ลูกค้า') end
   where t.project_id = v_r.project_id
     and t.name = v_r.task_name
     and t.status = 'wait';
  get diagnostics v_task = row_count;

  if v_task > 0 then
    insert into public.project_acts (project_id, kind, who, at, tx)
    values (v_r.project_id,
            case when v_status = 'approved' then 'done' else 'status' end,
            'ลูกค้า', now(),
            case when v_status = 'approved'
                 then 'ลูกค้าอนุมัติ ' || v_r.task_name || ' รอบที่ ' || v_r.round
                 else 'ลูกค้าขอแก้ ' || v_r.task_name || ' รอบที่ ' || v_r.round end);
  end if;

  return jsonb_build_object('ok', true, 'status', v_status, 'comments', v_comments, 'task', v_task);
end $function$
;
