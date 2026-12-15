-- Issue #88: optional manually entered home amount on a trip-currency charge.
alter table public.expenses
  add column home_currency text,
  add column home_amount_minor bigint,
  add constraint expenses_home_amount_pair check (
    (home_currency is null and home_amount_minor is null) or
    (home_currency is not null and home_currency ~ '^[A-Z]{3}$'
      and home_currency <> currency and home_amount_minor is not null and home_amount_minor > 0)
  );

alter table public.settlements add column currency text;
update public.settlements s set currency=t.base_currency
  from public.trips t where t.id=s.trip_id;
alter table public.settlements alter column currency set not null,
  add constraint settlements_currency_code check (currency ~ '^[A-Z]{3}$');

create function private.expense_home_amount(
  p_trip_id uuid,p_currency text,p_home_currency text,p_home_amount_minor text,p_home_only boolean
) returns bigint language plpgsql stable set search_path='' as $$
begin
  if p_currency is null or p_currency !~ '^[A-Z]{3}$' then
    raise exception 'Invalid expense currency' using errcode='22023';
  end if;
  if p_home_only is true then
    if p_currency=(select base_currency from public.trips where id=p_trip_id)
       or p_home_currency is not null or p_home_amount_minor is not null then
      raise exception 'Invalid home-only expense' using errcode='22023';
    end if;
    return null;
  end if;
  if p_currency is distinct from (select base_currency from public.trips where id=p_trip_id) then
    raise exception 'Expense currency must match trip currency unless billed only in the home currency' using errcode='22023';
  end if;
  if p_home_currency is null and p_home_amount_minor is null then return null; end if;
  if p_home_currency is null or p_home_currency !~ '^[A-Z]{3}$'
      or p_home_currency=p_currency or p_home_amount_minor is null
      or p_home_amount_minor !~ '^[1-9][0-9]*$' then
    raise exception 'Invalid additional home currency amount' using errcode='22023';
  end if;
  return p_home_amount_minor::bigint;
end;
$$;
revoke all on function private.expense_home_amount(uuid,text,text,text,boolean) from public,anon,authenticated;

drop function public.create_expense(uuid,uuid,text,text,text,jsonb,uuid,date,time);
drop function public.correct_expense(uuid,uuid,integer,uuid,text,text,text,jsonb,uuid,date,time);
drop function public.record_settlement(uuid,uuid,uuid,text,uuid);


create function public.create_expense(p_trip_id uuid,p_payer_member_id uuid,p_amount_minor text,
  p_currency text,p_description text,p_shares jsonb,p_operation_id uuid,
  p_expense_date date default null,p_expense_time time default null,
  p_home_currency text default null,p_home_amount_minor text default null,p_home_only boolean default false) returns public.expenses
language plpgsql security definer set search_path = '' as $$
declare v_expense public.expenses; v_share jsonb; v_sum numeric := 0; v_count integer := 0; v_amount bigint; v_home_amount bigint;
begin
  perform public.assert_member_row(p_trip_id,p_payer_member_id);
  perform private.assert_active_trip(p_trip_id);
  if p_operation_id is null or p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]*$' then raise exception 'Amount must be a positive integer string'; end if;
  v_amount := p_amount_minor::bigint;
  v_home_amount := private.expense_home_amount(p_trip_id,p_currency,p_home_currency,p_home_amount_minor,p_home_only);
  if p_expense_time is not null and p_expense_date is null then raise exception 'Expense time requires date'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_trip_id::text || p_operation_id::text,0));
  select * into v_expense from public.expenses where trip_id=p_trip_id and client_operation_id=p_operation_id;
  if found then
    if v_expense.deleted_at is not null then
      raise exception 'Deleted expense operation cannot be replayed' using errcode='42501';
    end if;
    if v_expense.expense_date is distinct from p_expense_date
       or v_expense.expense_time is distinct from p_expense_time
       or v_expense.home_currency is distinct from p_home_currency
       or v_expense.home_amount_minor is distinct from v_home_amount
       or v_expense.paid_by_member_id is distinct from p_payer_member_id or v_expense.amount_minor is distinct from v_amount or
       v_expense.currency is distinct from p_currency or v_expense.description is distinct from btrim(p_description) or
       (select coalesce(jsonb_agg(jsonb_build_object('member_id',s.trip_member_id,'owed_minor',s.owed_minor) order by s.trip_member_id), '[]'::jsonb)
          from public.expense_shares s where s.trip_id=p_trip_id and s.expense_id=v_expense.id)
       is distinct from
       (select coalesce(jsonb_agg(jsonb_build_object('member_id',(x->>'member_id')::uuid,'owed_minor',(x->>'owed_minor')::bigint) order by (x->>'member_id')::uuid), '[]'::jsonb)
          from jsonb_array_elements(coalesce(p_shares,'[]'::jsonb)) x) then
      raise exception 'Operation ID payload mismatch' using errcode='22023';
    end if;
    return v_expense;
  end if;
  if jsonb_typeof(p_shares) <> 'array' then
    raise exception 'Invalid expense';
  end if;
  for v_share in select value from jsonb_array_elements(p_shares) loop
    if (v_share->>'member_id') is null or (v_share->>'owed_minor') !~ '^[0-9]+$' then raise exception 'Invalid share'; end if;
    perform public.assert_member_row(p_trip_id,(v_share->>'member_id')::uuid);
    v_sum := v_sum + (v_share->>'owed_minor')::bigint;
    v_count := v_count + 1;
  end loop;
  if v_count=0 or v_sum <> v_amount then raise exception 'Shares must equal expense amount'; end if;
  insert into public.expenses(trip_id,paid_by_member_id,amount_minor,currency,description,client_operation_id,
    expense_date,expense_time,occurrence_timezone,home_currency,home_amount_minor)
    values(p_trip_id,p_payer_member_id,v_amount,p_currency,btrim(p_description),p_operation_id,
      p_expense_date,p_expense_time,(select timezone from public.trips where id=p_trip_id),
      p_home_currency,v_home_amount) returning * into v_expense;
  insert into public.expense_shares(trip_id,expense_id,trip_member_id,owed_minor)
    select p_trip_id,v_expense.id,(x->>'member_id')::uuid,(x->>'owed_minor')::bigint from jsonb_array_elements(p_shares) x;
  return v_expense;
end;
$$;

create function public.correct_expense(p_trip_id uuid,p_expense_id uuid,p_expected_version integer,p_payer_member_id uuid,p_amount_minor text,p_currency text,p_description text,p_shares jsonb,p_operation_id uuid,p_expense_date date default null,p_expense_time time default null,
 p_home_currency text default null,p_home_amount_minor text default null,p_home_only boolean default false)
returns public.expenses language plpgsql security definer set search_path='' as $$
declare v_old public.expenses; v_new public.expenses; v_revision public.expense_revisions; v_payload jsonb; v_share jsonb; v_sum numeric:=0; v_count integer:=0; v_amount bigint; v_home_amount bigint;
begin
 perform private.assert_organizer(p_trip_id); perform private.assert_active_trip(p_trip_id);
 perform public.assert_member_row(p_trip_id,p_payer_member_id);
 if p_operation_id is null or p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]*$' then raise exception 'Positive integer amount and operation ID required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_trip_id::text || p_operation_id::text,0));
 v_amount:=p_amount_minor::bigint;
 v_home_amount:=private.expense_home_amount(p_trip_id,p_currency,p_home_currency,p_home_amount_minor,p_home_only);
 if p_expense_time is not null and p_expense_date is null then raise exception 'Expense time requires date'; end if;
 if jsonb_typeof(p_shares) is distinct from 'array' then raise exception 'Invalid shares'; end if;
 for v_share in select value from jsonb_array_elements(p_shares) loop
  if v_share->>'member_id' is null or v_share->>'owed_minor' is null or (v_share->>'owed_minor') !~ '^[0-9]+$' then raise exception 'Invalid share'; end if;
  perform public.assert_member_row(p_trip_id,(v_share->>'member_id')::uuid);
  v_sum:=v_sum+(v_share->>'owed_minor')::bigint; v_count:=v_count+1;
 end loop;
 if v_count=0 or v_sum<>v_amount then raise exception 'Shares must equal expense amount'; end if;
 v_payload:=jsonb_build_object('expense',p_expense_id,'version',p_expected_version,'payer',p_payer_member_id,'amount',p_amount_minor,'currency',p_currency,'description',btrim(p_description),'shares',p_shares,'date',p_expense_date,'time',p_expense_time);
 if p_home_currency is not null then
  v_payload:=v_payload||jsonb_build_object('home_currency',p_home_currency,'home_amount_minor',p_home_amount_minor);
 end if;
 select * into v_old from public.expenses where trip_id=p_trip_id and id=p_expense_id for update;
 if not found then raise exception 'Expense not found in trip' using errcode='22023'; end if;
 if v_old.deleted_at is not null then raise exception 'Deleted expenses cannot be corrected' using errcode='42501'; end if;
 select * into v_revision from public.expense_revisions where trip_id=p_trip_id and operation_id=p_operation_id;
 if found then
  if v_revision.request_payload is distinct from v_payload then raise exception 'Operation ID payload mismatch'; end if;
  select * into v_new from jsonb_populate_record(null::public.expenses,v_revision.result_values->'expense');
  return v_new;
 end if;
 if v_old.version is distinct from p_expected_version then raise exception 'Expense changed; refresh before correcting' using errcode='40001'; end if;
 insert into public.expense_revisions(trip_id,expense_id,changed_by,previous_version,previous_values,operation_id,request_payload)
 values(p_trip_id,p_expense_id,auth.uid(),v_old.version,jsonb_build_object('expense',to_jsonb(v_old)||jsonb_build_object('amount_minor',v_old.amount_minor::text,'home_amount_minor',v_old.home_amount_minor::text),'shares',(select jsonb_agg(jsonb_build_object('trip_member_id',trip_member_id,'owed_minor',owed_minor::text)) from public.expense_shares where trip_id=p_trip_id and expense_id=p_expense_id)),p_operation_id,v_payload);
 delete from public.expense_shares where trip_id=p_trip_id and expense_id=p_expense_id;
 insert into public.expense_shares(trip_id,expense_id,trip_member_id,owed_minor)
 select p_trip_id,p_expense_id,(x->>'member_id')::uuid,(x->>'owed_minor')::bigint from jsonb_array_elements(p_shares) x;
 update public.expenses set paid_by_member_id=p_payer_member_id,amount_minor=v_amount,currency=p_currency,home_currency=p_home_currency,home_amount_minor=v_home_amount,description=btrim(p_description),expense_date=p_expense_date,expense_time=p_expense_time,occurrence_timezone=(select timezone from public.trips where id=p_trip_id),version=version+1
 where id=p_expense_id returning * into v_new;
 update public.expense_revisions set result_values=jsonb_build_object('expense',to_jsonb(v_new)||jsonb_build_object('amount_minor',v_new.amount_minor::text,'home_amount_minor',v_new.home_amount_minor::text)) where trip_id=p_trip_id and operation_id=p_operation_id;
 return v_new;
end; $$;

create function public.record_settlement(p_trip_id uuid,p_from_member_id uuid,p_to_member_id uuid,
  p_amount_minor text,p_operation_id uuid,p_currency text default null) returns public.settlements
language plpgsql security definer set search_path = '' as $$
declare v_settlement public.settlements; v_amount bigint; v_currency text;
begin
  perform public.assert_member_row(p_trip_id,p_from_member_id);
  perform public.assert_member_row(p_trip_id,p_to_member_id);
  perform private.assert_active_trip(p_trip_id);
  if p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]*$' or p_operation_id is null then raise exception 'Settlement amount must be a positive integer string'; end if;
  v_amount := p_amount_minor::bigint;
  v_currency := coalesce(p_currency,(select base_currency from public.trips where id=p_trip_id));
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'Invalid settlement currency'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_trip_id::text || p_operation_id::text,0));
  select * into v_settlement from public.settlements where trip_id=p_trip_id and client_operation_id=p_operation_id;
  if found then
    if v_settlement.from_member_id is distinct from p_from_member_id or v_settlement.to_member_id is distinct from p_to_member_id or v_settlement.amount_minor is distinct from v_amount
      or v_settlement.currency is distinct from v_currency then
      raise exception 'Operation ID payload mismatch' using errcode='22023';
    end if;
    return v_settlement;
  end if;
  insert into public.settlements(trip_id,from_member_id,to_member_id,amount_minor,client_operation_id,currency)
    values(p_trip_id,p_from_member_id,p_to_member_id,v_amount,p_operation_id,v_currency) returning * into v_settlement;
  return v_settlement;
end;
$$;

-- Aggregate the complete ledger by currency independently of the UI's expense page.
create function public.trip_currency_balances(p_trip_id uuid)
returns table(trip_member_id uuid,currency text,net_minor text)
language sql stable security definer set search_path='' as $$
  with authorized_trip as (
    select id,base_currency from public.trips
    where id=p_trip_id and public.is_trip_member(p_trip_id)
  ), charges as (
    select e.* from public.expenses e join authorized_trip t on t.id=e.trip_id
    where e.deleted_at is null
  ), transfers as (
    select s.* from public.settlements s join authorized_trip t on t.id=s.trip_id
    where s.status='confirmed'
  ), movements as (
    select e.paid_by_member_id as member_id,e.currency,e.amount_minor as amount from charges e
    union all
    select s.trip_member_id,e.currency,-s.owed_minor
    from public.expense_shares s join charges e on e.trip_id=s.trip_id and e.id=s.expense_id
    union all
    select s.from_member_id,s.currency,s.amount_minor from transfers s
    union all
    select s.to_member_id,s.currency,-s.amount_minor from transfers s
    union all
    select m.id,t.base_currency,0::bigint
    from public.trip_members m join authorized_trip t on t.id=m.trip_id
  )
  select member_id,m.currency,sum(amount)::text from movements m
  group by member_id,m.currency order by m.currency,member_id;
$$;
revoke all on function public.trip_currency_balances(uuid) from public,anon,authenticated;
grant execute on function public.trip_currency_balances(uuid) to authenticated;

create or replace function public.trip_balances(p_trip_id uuid)
returns table(trip_member_id uuid,net_minor text)
language sql stable security definer set search_path='' as $$
  select b.trip_member_id,b.net_minor
  from public.trip_currency_balances(p_trip_id) b
  join public.trips t on t.id=p_trip_id and t.base_currency=b.currency
  order by b.trip_member_id;
$$;

revoke all on function public.create_expense(uuid,uuid,text,text,text,jsonb,uuid,date,time,text,text,boolean) from public,anon,authenticated;
grant execute on function public.create_expense(uuid,uuid,text,text,text,jsonb,uuid,date,time,text,text,boolean) to authenticated;
revoke all on function public.correct_expense(uuid,uuid,integer,uuid,text,text,text,jsonb,uuid,date,time,text,text,boolean) from public,anon,authenticated;
grant execute on function public.correct_expense(uuid,uuid,integer,uuid,text,text,text,jsonb,uuid,date,time,text,text,boolean) to authenticated;
revoke all on function public.record_settlement(uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.record_settlement(uuid,uuid,uuid,text,uuid,text) to authenticated;

notify pgrst, 'reload schema';
