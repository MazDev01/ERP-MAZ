-- ─── ตอกบัตร — ตัดค่าความแม่นปลอมหยาบ ๆ และเก็บร่องรอยไว้ตรวจ (รอบที่ 302 · #55) ─
/*
 * พิกัดจากเบราว์เซอร์ปลอมได้เสมอ แก้ให้หายขาดไม่ได้ ที่ทำได้โดยไม่กระทบการตอกปกติ
 *   - ปฏิเสธความแม่นต่ำกว่า 1 เมตร (ของเดิมรับ 0)
 *   - จดไอพีและอุปกรณ์ของคำขอไว้กับรายการ ให้ฝ่ายบุคคลตรวจย้อนหลัง
 *     x-forwarded-for ส่วนต้นผู้เรียกใส่เองได้ จึงใช้ cf-connecting-ip ก่อน
 *     เป็นหลักฐานประกอบ ไม่ใช่ด่าน
 *
 * ยังไม่ซ่อนพิกัดบริษัทจากพนักงาน หน้าเว็บต้องใช้ตัดสินก่อนส่ง
 * ต่อ clock_punch จากนิยามของรอบที่ 248
 */
begin;

alter table public.punches
  add column if not exists client_ip  text,
  add column if not exists user_agent text;

create or replace function public.clock_punch(p_type text, p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_acc double precision DEFAULT NULL::double precision, p_note text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_emp   uuid := public.my_employee_id();
  v_at    timestamptz := clock_timestamp();
  v_day   date := (clock_timestamp() at time zone 'Asia/Bangkok')::date;
  v_last  public.punches;
  v_area  public.work_areas;
  v_dist  double precision;
  v_gap   numeric := public.punch_gap_min();
  v_wait  numeric;
  v_row   public.punches;
  v_head  json := nullif(current_setting('request.headers', true), '')::json;
begin
  if v_emp is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_type is null or p_type not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;

  /* กดซ้ำสองแท็บพร้อมกันต้องได้รายการเดียว */
  perform pg_advisory_xact_lock(hashtext('punch:' || v_emp::text));

  select * into v_last from public.punches
  where employee_id = v_emp order by at desc limit 1;

  /* ── ลำดับก่อนหลังของใบ ── */
  if p_type = 'in' then
    if v_last.type = 'in' and v_last.work_date = v_day then
      return jsonb_build_object('ok', false, 'reason', 'already_in');
    end if;
  else
    if v_last.id is null or v_last.type <> 'in' then
      return jsonb_build_object('ok', false, 'reason', 'not_in');
    end if;
    /* ทำงานข้ามเที่ยงคืน — ยอมข้ามวันได้ไม่เกิน 12 ชั่วโมงนับจากเวลาเข้า */
    if v_last.work_date <> v_day and v_at - v_last.at > interval '12 hours' then
      return jsonb_build_object('ok', false, 'reason', 'too_late');
    end if;
  end if;

  /* ── กดถี่เกินไป ── */
  if v_gap > 0 and v_last.id is not null then
    v_wait := ceil(v_gap - extract(epoch from (v_at - v_last.at)) / 60.0);
    if v_wait > 0 then
      return jsonb_build_object('ok', false, 'reason', 'too_soon',
                                'wait', v_wait, 'gap', v_gap);
    end if;
  end if;

  /* ── ด่านตำแหน่ง ใช้ชุดเดียวกันทั้งเข้าและออก (รอบที่ 247) ── */
  if p_lat is null or p_lng is null or p_acc is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_acc < 0 then
    return jsonb_build_object('ok', false, 'reason', 'nogps');
  end if;
  /* เครื่องจริงไม่รายงานความแม่นต่ำกว่า 1 เมตร — ค่าแบบนี้มาจากการป้อนเอง (รอบที่ 302) */
  if p_acc < 1 then
    return jsonb_build_object('ok', false, 'reason', 'fake_acc');
  end if;
  if public.gps_acc_max() > 0 and p_acc > public.gps_acc_max() then
    return jsonb_build_object('ok', false, 'reason', 'weak',
                              'acc', round(p_acc), 'max', public.gps_acc_max());
  end if;

  select * into v_area from public.work_areas where active limit 1;
  if v_area.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_area');
  end if;

  v_dist := 2 * 6371000 * asin(sqrt(
    power(sin(radians(p_lat - v_area.lat) / 2), 2)
    + cos(radians(v_area.lat)) * cos(radians(p_lat)) * power(sin(radians(p_lng - v_area.lng) / 2), 2)
  ));

  if v_dist > v_area.radius_m then
    return jsonb_build_object('ok', false, 'reason', 'outside',
                              'dist', round(v_dist), 'area', v_area.name, 'radius', v_area.radius_m);
  end if;

  insert into public.punches
    (employee_id, type, at, work_date, lat, lng, acc, geo_status, area_id, area_name, dist_m, note, created_by, client_ip, user_agent)
  values
    (v_emp, p_type, v_at,
     case when p_type = 'in' then v_day else v_last.work_date end,
     p_lat, p_lng, round(p_acc), 'inside', v_area.id, v_area.name, round(v_dist),
     left(coalesce(p_note, ''), 500), auth.uid(),
     left(coalesce(v_head->>'cf-connecting-ip', v_head->>'x-forwarded-for'), 200),
     left(v_head->>'user-agent', 300))
  returning * into v_row;

  return jsonb_build_object('ok', true, 'punch', to_jsonb(v_row));
end $function$
;

commit;

notify pgrst, 'reload schema';
