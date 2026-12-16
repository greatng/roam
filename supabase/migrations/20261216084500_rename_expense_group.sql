-- #104. Keep the ledger ID, roster and financial records unchanged.
create function public.rename_expense_group(p_trip_id uuid, p_title text)
returns void language plpgsql security definer set search_path='' as $$
declare
  new_title text := regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
begin
  if not public.is_trip_organizer(p_trip_id) then
    raise exception 'Expense group organizer required' using errcode='42501';
  end if;
  perform private.assert_active_trip(p_trip_id);
  if new_title is null or char_length(new_title) not between 1 and 120 then
    raise exception 'Enter a group name of 1 to 120 characters' using errcode='22023';
  end if;
  update public.trips set title=new_title
    where id=p_trip_id and expense_parent_trip_id is not null and status='active';
  if not found then
    raise exception 'Active expense group required' using errcode='22023';
  end if;
end;
$$;
revoke all on function public.rename_expense_group(uuid,text) from public,anon,authenticated;
grant execute on function public.rename_expense_group(uuid,text) to authenticated;
notify pgrst,'reload schema';
