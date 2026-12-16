-- Issue #92: the split amount remains in expenses.amount_minor. The legacy
-- home columns hold the other entered amount when both amounts are present.
create or replace function private.expense_home_amount(
  p_trip_id uuid,
  p_currency text,
  p_home_currency text,
  p_home_amount_minor text,
  p_home_only boolean
) returns bigint language plpgsql stable set search_path='' as $$
declare
  trip_currency text;
begin
  select base_currency into trip_currency from public.trips where id=p_trip_id;

  if p_currency is null or p_currency !~ '^[A-Z]{3}$' then
    raise exception 'Invalid expense currency' using errcode='22023';
  end if;

  if p_home_only is true then
    if p_currency=trip_currency or p_home_currency is not null or p_home_amount_minor is not null then
      raise exception 'Invalid home-only expense' using errcode='22023';
    end if;
    return null;
  end if;

  if p_home_currency is null and p_home_amount_minor is null then
    if p_currency is distinct from trip_currency then
      raise exception 'Expense currency must match trip currency unless billed only in the home currency'
        using errcode='22023';
    end if;
    return null;
  end if;

  if p_home_currency is null or p_home_currency !~ '^[A-Z]{3}$'
      or p_home_currency=p_currency
      or (p_currency is distinct from trip_currency and p_home_currency is distinct from trip_currency)
      or p_home_amount_minor is null or p_home_amount_minor !~ '^[1-9][0-9]*$' then
    raise exception 'Invalid paired expense amount' using errcode='22023';
  end if;

  return p_home_amount_minor::bigint;
end;
$$;
