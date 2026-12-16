-- Issue #97. Each expense group uses its own ledger ID, with an explicit
-- link to the parent trip and its approved roster. Keep those IDs after
-- parent deletion so the group remains inaccessible and its private receipts
-- are not exposed to the parent organizer for cleanup.
alter table public.trips add column expense_parent_trip_id uuid;
alter table public.trip_members add column expense_parent_member_id uuid;
create index trips_expense_parent on public.trips(expense_parent_trip_id)
  where expense_parent_trip_id is not null;
create index members_expense_parent on public.trip_members(expense_parent_member_id)
  where expense_parent_member_id is not null;

create or replace function public.is_trip_member(p_trip_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.trip_members m
    join public.trips t on t.id=m.trip_id
    where m.trip_id=p_trip_id and m.user_id=auth.uid() and m.status='approved'
      and (t.expense_parent_trip_id is null or exists (
        select 1 from public.trip_members parent
        where parent.id=m.expense_parent_member_id
          and parent.trip_id=t.expense_parent_trip_id
          and parent.user_id=m.user_id and parent.status='approved'
      ))
  );
$$;

create or replace function public.is_trip_organizer(p_trip_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_trip_member(p_trip_id) and exists (
    select 1 from public.trip_members
    where trip_id=p_trip_id and user_id=auth.uid()
      and status='approved' and role='organizer'
  );
$$;

create or replace function private.assert_active_trip(p_trip_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not exists (
    select 1 from public.trips t
    left join public.trips parent on parent.id=t.expense_parent_trip_id
    where t.id=p_trip_id and t.status='active'
      and (t.expense_parent_trip_id is null or parent.status='active')
  ) then
    raise exception 'Trip is archived or missing' using errcode='22023';
  end if;
end;
$$;

-- Every subgroup identity must correspond to the explicit parent member row.
-- This also blocks adding new members via ordinary trip invitation RPCs.
create function private.check_expense_group_member() returns trigger
language plpgsql security definer set search_path='' as $$
declare parent_trip_id uuid;
begin
  select expense_parent_trip_id into parent_trip_id from public.trips where id=new.trip_id;
  if parent_trip_id is null then return new; end if;
  if not exists (
    select 1 from public.trip_members parent
    where parent.id=new.expense_parent_member_id and parent.trip_id=parent_trip_id
      and parent.user_id=new.user_id and parent.user_id is not null
      and (new.status<>'approved' or parent.status='approved')
  ) then
    raise exception 'Expense group members must belong to the parent trip' using errcode='42501';
  end if;
  return new;
end;
$$;
create trigger check_expense_group_member
before insert or update of trip_id,user_id,expense_parent_member_id,status on public.trip_members
for each row execute function private.check_expense_group_member();

create function private.sync_expense_group_member() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.user_id is not null then
    update public.trip_members
    set user_id=new.user_id, display_name=new.display_name,
      status=case when new.status='removed' then 'removed' else status end
    where expense_parent_member_id=new.id;
  end if;
  return new;
end;
$$;
create trigger sync_expense_group_member
after update of user_id,status,display_name on public.trip_members
for each row when (new.expense_parent_member_id is null)
execute function private.sync_expense_group_member();

create function private.sync_expense_group_trip() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.trips
  set status=new.status, timezone=new.timezone, start_date=new.start_date, end_date=new.end_date
  where expense_parent_trip_id=new.id;
  return new;
end;
$$;
create trigger sync_expense_group_trip
after update of status,timezone,start_date,end_date on public.trips
for each row when (new.expense_parent_trip_id is null)
execute function private.sync_expense_group_trip();

create function private.reject_expense_group_invite() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select 1 from public.trips where id=new.trip_id and expense_parent_trip_id is not null
  ) then
    raise exception 'Expense groups do not accept trip invitations' using errcode='42501';
  end if;
  return new;
end;
$$;
create trigger reject_expense_group_invite before insert on public.trip_invites
for each row execute function private.reject_expense_group_invite();

create function public.create_expense_group(
  p_trip_id uuid, p_title text, p_member_ids uuid[]
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  parent public.trips;
  creator uuid;
  group_id uuid;
  member_ids uuid[];
begin
  select * into parent from public.trips where id=p_trip_id for update;
  if not found or parent.expense_parent_trip_id is not null or not public.is_trip_member(p_trip_id) then
    raise exception 'Parent trip membership required' using errcode='42501';
  end if;
  perform private.assert_active_trip(p_trip_id);

  select id into creator from public.trip_members
  where trip_id=p_trip_id and user_id=auth.uid() and status='approved';
  select array_agg(distinct member_id) into member_ids
  from unnest(array_append(coalesce(p_member_ids,'{}'::uuid[]),creator)) member_id;

  if cardinality(member_ids)<2 then
    raise exception 'Choose at least one other traveler' using errcode='22023';
  end if;
  perform 1 from public.trip_members
  where trip_id=p_trip_id and id=any(member_ids) and status='approved' and user_id is not null
  order by id for share;
  if (select count(*) from public.trip_members
      where trip_id=p_trip_id and id=any(member_ids) and status='approved' and user_id is not null)
      <> cardinality(member_ids) then
    raise exception 'Choose approved travelers with accounts on this trip' using errcode='22023';
  end if;

  insert into public.trips(owner_user_id,title,timezone,base_currency,start_date,end_date,expense_parent_trip_id)
    values(auth.uid(),btrim(p_title),parent.timezone,parent.base_currency,parent.start_date,parent.end_date,parent.id)
    returning id into group_id;
  insert into public.trip_members(trip_id,user_id,display_name,role,expense_parent_member_id)
    select group_id,user_id,display_name,case when id=creator then 'organizer' else 'member' end,id
    from public.trip_members where id=any(member_ids);
  return group_id;
end;
$$;

revoke all on function private.check_expense_group_member(), private.sync_expense_group_member(),
  private.sync_expense_group_trip(), private.reject_expense_group_invite()
  from public,anon,authenticated;
revoke all on function public.create_expense_group(uuid,text,uuid[]) from public,anon,authenticated;
grant execute on function public.create_expense_group(uuid,text,uuid[]) to authenticated;
notify pgrst,'reload schema';
