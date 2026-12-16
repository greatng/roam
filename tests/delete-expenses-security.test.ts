// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { storageBootstrap } from "./helpers/storage-bootstrap";

test("expense deletion preserves history, blocks replay and rejects stale receipt work", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key, is_anonymous boolean default false,
      email text, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;`);
    await db.exec(storageBootstrap);
    for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort())
      await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));

    const organizer = "00000000-0000-4000-8000-000000000001";
    const guest = "00000000-0000-4000-8000-000000000002";
    const outsider = "00000000-0000-4000-8000-000000000003";
    await db.exec(`insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
      ('${organizer}','o@example.com',now(),false),('${guest}','g@example.com',now(),false),
      ('${outsider}','x@example.com',now(),false);
      set role authenticated; set request.jwt.claim.sub='${organizer}'`);
    const trip = (await db.query<{ id: string }>(
      `select create_trip('Delete test','Organizer','UTC','USD','2026-11-01','2026-11-05') id`,
    )).rows[0].id;
    await db.exec("reset role");
    expect((await db.query<{ can_execute: boolean }>(
      `select has_function_privilege('authenticated',
        'private.correct_expense(uuid,uuid,integer,uuid,text,text,text,jsonb,uuid,date,time)','EXECUTE') can_execute`,
    )).rows[0].can_execute).toBe(false);
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${organizer}'`);
    const payer = (await db.query<{ id: string }>(
      `select id from trip_members where trip_id='${trip}'`,
    )).rows[0].id;
    const guestMember = (await db.query<{ id: string }>(
      `select add_managed_member('${trip}','Guest') id`,
    )).rows[0].id;
    await db.exec(`reset role; update trip_members set user_id='${guest}',managed_by_user_id=null
      where trip_id='${trip}' and id='${guestMember}'; set role authenticated;
      set request.jwt.claim.sub='${organizer}'`);
    const observerMember = (await db.query<{ id: string }>(
      `select add_managed_member('${trip}','Observer') id`,
    )).rows[0].id;
    await db.exec(`reset role; update trip_members set user_id='${outsider}',managed_by_user_id=null
      where trip_id='${trip}' and id='${observerMember}'; set role authenticated;
      set request.jwt.claim.sub='${organizer}'`);
    const expense = (await db.query<{ id: string }>(
      `select (create_expense('${trip}','${payer}','1200','USD','Dinner',
        '[{"member_id":"${payer}","owed_minor":"600"},{"member_id":"${guestMember}","owed_minor":"600"}]'::jsonb,
        '30000000-0000-4000-8000-000000000001')).id`,
    )).rows[0].id;
    const correctionOperation = "30000000-0000-4000-8000-000000000003";
    await db.query(`select correct_expense('${trip}','${expense}',1,'${payer}','1200','USD','Dinner corrected',
      '[{"member_id":"${payer}","owed_minor":"600"},{"member_id":"${guestMember}","owed_minor":"600"}]'::jsonb,
      '${correctionOperation}')`);
    const settlement = (await db.query<{ id: string }>(
      `select (record_settlement('${trip}','${guestMember}','${payer}','200',
        '30000000-0000-4000-8000-000000000002')).id`,
    )).rows[0].id;
    await db.query(`select confirm_settlement('${trip}','${settlement}')`);
    const receipt = (await db.query<{ id: string; object_path: string }>(
      `insert into expense_receipts(trip_id,expense_id,byte_size) values ('${trip}','${expense}',1200) returning id,object_path`,
    )).rows[0];
    await db.query(`insert into storage.objects(bucket_id,name,metadata) values
      ('expense-receipts','${receipt.object_path}','{"mimetype":"image/jpeg","size":1200}')`);
    await db.query(`update expense_receipts set status='ready' where id='${receipt.id}'`);

    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${guest}'`);
    await expect(db.query(`select delete_expense('${trip}','${expense}',1)`)).rejects.toThrow(/Organizer access required/i);
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${organizer}'`);
    await expect(db.query(`select delete_expense('${trip}','${expense}',9)`)).rejects.toThrow(/changed/i);
    await expect(db.query(`select delete_expense('${trip}','ffffffff-ffff-4fff-8fff-ffffffffffff',1)`)).rejects.toThrow(/not found/i);

    await db.query(`select delete_expense('${trip}','${expense}',2)`);
    await db.query(`select delete_expense('${trip}','${expense}',2)`);
    const retained = (await db.query<{ version: number; deleted_at: string; deleted_by: string }>(
      `select version,deleted_at::text,deleted_by from expenses where id='${expense}'`,
    )).rows[0];
    expect(retained.version).toBe(3);
    expect(retained.deleted_at).toBeTruthy();
    expect(retained.deleted_by).toBe(organizer);
    expect((await db.query(`select id from expense_revisions where expense_id='${expense}'`)).rows).toHaveLength(1);
    expect((await db.query<{ status: string }>(`select status from settlements where id='${settlement}'`)).rows[0].status).toBe("confirmed");
    expect((await db.query<{ net_minor: string }>(
      `select net_minor from trip_balances('${trip}') where trip_member_id='${payer}'`,
    )).rows[0].net_minor).toBe("-200");
    expect((await db.query<{ net_minor: string }>(
      `select net_minor from trip_balances('${trip}') where trip_member_id='${guestMember}'`,
    )).rows[0].net_minor).toBe("200");
    await expect(db.query(`select create_expense('${trip}','${payer}','1200','USD','Replay',
      '[{"member_id":"${payer}","owed_minor":"600"},{"member_id":"${guestMember}","owed_minor":"600"}]'::jsonb,
      '30000000-0000-4000-8000-000000000001')`)).rejects.toThrow(/cannot be replayed/i);
    await expect(db.query(`select correct_expense('${trip}','${expense}',3,'${payer}','1200','USD','Dinner corrected',
      '[{"member_id":"${payer}","owed_minor":"600"},{"member_id":"${guestMember}","owed_minor":"600"}]'::jsonb,
      '${correctionOperation}')`)).rejects.toThrow(/cannot be corrected/i);

    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${guest}'`);
    await expect(db.query(`insert into expense_receipts(trip_id,expense_id,byte_size)
      values ('${trip}','${expense}',800)`)).rejects.toThrow();
    expect((await db.query(`update expense_receipts set status='ready' where id='${receipt.id}'`)).affectedRows).toBe(0);
    await expect(db.query(`insert into storage.objects(bucket_id,name,metadata)
      values ('expense-receipts','${trip}/${expense}/40000000-0000-4000-8000-000000000001.jpg',
      '{"mimetype":"image/jpeg","size":800}')`)).rejects.toThrow();
    expect((await db.query(`select id from expense_receipts where id='${receipt.id}'`)).rows).toHaveLength(1);

    // Existing receipt visibility and uploader cleanup remain available after soft deletion.
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${outsider}'`);
    expect((await db.query(`select name from storage.objects where name='${receipt.object_path}'`)).rows).toHaveLength(0);
    expect((await db.query(`select id from expense_receipts where id='${receipt.id}'`)).rows).toHaveLength(1);
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${organizer}'`);
    expect((await db.query(`select id from expense_receipts where id='${receipt.id}'`)).rows).toHaveLength(1);
    expect((await db.query(`select name from storage.objects where name='${receipt.object_path}'`)).rows).toHaveLength(1);
    await db.query(`delete from storage.objects where name='${receipt.object_path}'`);
    await db.query(`delete from expense_receipts where id='${receipt.id}'`);
    expect((await db.query(`select id from expense_receipts where id='${receipt.id}'`)).rows).toHaveLength(0);
    // Home-only charges and transfers never change the original currency balance.
    const homeShares = JSON.stringify([
      { member_id: payer, owed_minor: "250" },
      { member_id: guestMember, owed_minor: "250" },
    ]);
    const homeCharge = `select (create_expense('${trip}','${payer}','500','JPY','Card charge',
      '${homeShares}'::jsonb,'30000000-0000-4000-8000-000000000004',p_home_only=>true)).id`;
    const homeExpense = (await db.query<{ id: string }>(homeCharge)).rows[0].id;
    expect((await db.query(homeCharge)).rows).toEqual([{ id: homeExpense }]);

    const dualCharge = `select (create_expense('${trip}','${payer}','500','USD','Dual charge',
      '${homeShares}'::jsonb,'30000000-0000-4000-8000-000000000005',
      p_home_currency=>'JPY',p_home_amount_minor=>'800')).id`;
    const dualExpense = (await db.query<{ id: string }>(dualCharge)).rows[0].id;
    await expect(db.query(dualCharge.replace("'800'", "'801'"))).rejects.toThrow(/payload mismatch/i);
    const correction = `select (correct_expense('${trip}','${dualExpense}',1,'${payer}','500','USD','Dual charge',
      '${homeShares}'::jsonb,'30000000-0000-4000-8000-000000000006',
      p_home_currency=>'JPY',p_home_amount_minor=>'810')).home_amount_minor::text amount`;
    expect((await db.query(correction)).rows).toEqual([{ amount: "810" }]);
    expect((await db.query(correction)).rows).toEqual([{ amount: "810" }]);
    await expect(db.query(correction.replace("'810'", "'811'"))).rejects.toThrow(/payload mismatch/i);

    const currencyBalances = `select currency,net_minor from trip_currency_balances('${trip}')
      where trip_member_id='${payer}' order by currency`;
    expect((await db.query(currencyBalances)).rows).toEqual([
      { currency: "JPY", net_minor: "250" },
      { currency: "USD", net_minor: "50" },
    ]);
    const foreignPaymentSql = `select (record_settlement('${trip}','${guestMember}','${payer}','250',
      '30000000-0000-4000-8000-000000000007','JPY')).id`;
    const homePayment = (await db.query<{ id: string }>(foreignPaymentSql)).rows[0].id;
    await expect(db.query(foreignPaymentSql.replace("'JPY'", "'USD'"))).rejects.toThrow(/payload mismatch/i);
    await db.query(`select confirm_settlement('${trip}','${homePayment}')`);
    expect((await db.query(currencyBalances)).rows).toEqual([
      { currency: "JPY", net_minor: "0" },
      { currency: "USD", net_minor: "50" },
    ]);
    const additionalSplit = `select (create_expense('${trip}','${payer}','500','JPY','Additional split',
      '${homeShares}'::jsonb,'30000000-0000-4000-8000-000000000008',
      p_home_currency=>'USD',p_home_amount_minor=>'810')).id`;
    const additionalExpense = (await db.query<{ id: string }>(additionalSplit)).rows[0].id;
    expect((await db.query(additionalSplit)).rows).toEqual([{ id: additionalExpense }]);
    await expect(db.query(additionalSplit.replace("'USD'", "'THB'"))).rejects.toThrow(/invalid paired expense/i);
    expect((await db.query(currencyBalances)).rows).toEqual([
      { currency: "JPY", net_minor: "250" },
      { currency: "USD", net_minor: "50" },
    ]);
    const rootBalanceBeforeGroup = (await db.query(currencyBalances)).rows;
    await db.exec(`set request.jwt.claim.sub='${guest}'`);
    const { rows: [{ id: group }] } = await db.query<{ id: string }>(
      "select create_expense_group($1, $2, $3) id", [trip, "Matcha Group", [observerMember]],
    );
    const rename = (id: string, title: string) => db.query("select rename_expense_group($1,$2)", [id,title]);
    await expect(rename(group, "  ")).rejects.toThrow(/group name/i);
    await expect(rename(group, "x".repeat(121))).rejects.toThrow(/group name/i);
    await rename(group, "  Tea Group  ");
    expect((await db.query("select title from trips where id=$1",[group])).rows).toEqual([{title:"Tea Group"}]);
    const groupMembers = (await db.query<{id: string; user_id: string}>(
      "select id,user_id from trip_members where trip_id=$1", [group],
    )).rows;
    const groupPayer = groupMembers.find((member) => member.user_id === guest)!.id;
    const groupGuest = groupMembers.find((member) => member.user_id === outsider)!.id;
    const groupShares = JSON.stringify([
      {member_id: groupPayer, owed_minor: "750"},
      {member_id: groupGuest, owed_minor: "250"},
    ]);
    const discounts = JSON.stringify([
      {kind:"refund",benefit:"shared",amount_minor:"100",basis_points:1000},
      {kind:"cashback",benefit:"payer",amount_minor:"50"},
    ]);
    const addGroupExpense = (items: string) => db.query<{id: string}>(
      "select (create_expense($1,$2,'1000','USD','Matcha',$3,'30000000-0000-4000-8000-000000000009',p_discounts=>$4)).id",
      [group, groupPayer, groupShares, items],
    );
    await expect(addGroupExpense(discounts.replace('"50"', '"950"'))).rejects.toThrow(/exceed/i);
    await expect(addGroupExpense(discounts.replace('1000','2000'))).rejects.toThrow(/percentage/i);
    const { rows: [{id: groupExpense}] } = await addGroupExpense(discounts);
    expect((await addGroupExpense(discounts)).rows[0].id).toBe(groupExpense);
    await expect(addGroupExpense("[]")).rejects.toThrow(/mismatch/i);
    const groupDebt = async () => (await db.query("select net_minor from trip_currency_balances($1) where trip_member_id=$2", [group, groupGuest])).rows;
    expect(await groupDebt()).toEqual([{net_minor:"-225"}]);
    await db.query(`select correct_expense('${group}','${groupExpense}',1,'${groupPayer}','1000','USD','Matcha and milk',
      '${groupShares}','30000000-0000-4000-8000-000000000010',p_discounts=>'[{"kind":"cashback","benefit":"payer","amount_minor":"500"}]')`);
    expect(await groupDebt()).toEqual([{net_minor:"-250"}]);
    await db.query(`select record_settlement('${group}','${groupGuest}','${groupPayer}','250',
      '30000000-0000-4000-8000-000000000011')`);
    const groupReceipt = (await db.query<{id: string; object_path: string}>(
      "insert into expense_receipts(trip_id,expense_id,byte_size) values ($1,$2,128) returning id,object_path",
      [group, groupExpense],
    )).rows[0];
    await db.query(
      "insert into storage.objects(bucket_id,name,metadata) values ('expense-receipts',$1,$2)",
      [groupReceipt.object_path, JSON.stringify({mimetype: "image/jpeg", size: 128})],
    );
    await db.query("update expense_receipts set status='ready' where id=$1", [groupReceipt.id]);
    await expect(db.query("select create_invite($1,24,1)", [group])).rejects.toThrow(/do not accept/i);
    await expect(db.query("select add_managed_member($1,'Other')", [group])).rejects.toThrow(/parent trip/i);

    await db.exec(`set request.jwt.claim.sub='${outsider}'`);
    await expect(rename(group, "Member edit")).rejects.toThrow(/organizer/i);
    expect((await db.query("select description from expenses where trip_id=$1", [group])).rows)
      .toEqual([{description: "Matcha and milk"}]);
    expect((await db.query("select name from storage.objects where name=$1", [groupReceipt.object_path])).rows)
      .toHaveLength(1);

    await db.exec(`set request.jwt.claim.sub='${organizer}'`);
    await expect(rename(trip, "Parent edit")).rejects.toThrow(/active expense group/i);
    await expect(rename(group, "Parent organizer edit")).rejects.toThrow(/organizer/i);
    for (const table of ["trips","trip_members","expenses","expense_shares","expense_revisions","settlements","expense_receipts"]) {
      const column = table === "trips" ? "id" : "trip_id";
      expect((await db.query(`select from ${table} where ${column}=$1`, [group])).rows).toHaveLength(0);
    }
    expect((await db.query("select name from storage.objects where name=$1", [groupReceipt.object_path])).rows)
      .toHaveLength(0);
    expect((await db.query("select * from trip_currency_balances($1)", [group])).rows).toHaveLength(0);
    expect((await db.query(currencyBalances)).rows).toEqual(rootBalanceBeforeGroup);
    await expect(db.query("select delete_expense($1,$2,2)", [group,groupExpense])).rejects.toThrow(/organizer/i);

    await db.query("select remove_member($1)", [observerMember]);
    await db.exec(`set request.jwt.claim.sub='${outsider}'`);
    expect((await db.query("select description from expenses where trip_id=$1", [group])).rows).toHaveLength(0);
    expect((await db.query("select * from trip_currency_balances($1)", [group])).rows).toHaveLength(0);

    await db.exec("set request.jwt.claim.sub='ffffffff-ffff-4fff-8fff-ffffffffffff'");
    expect((await db.query(currencyBalances)).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
}, 15000);
