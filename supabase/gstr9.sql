-- VISUTRA — GSTR-9 (annual return) database rule.  Run once in Supabase → SQL Editor.
-- Replaces public.vt_guard() with the same function plus three GSTR-9 rules:
--   · users/<uid>/gstr9Snapshots/*   can never be changed or deleted
--   · users/<uid>/gstr9/<gstin>_<fy> can't be changed once its status is FINAL
--   · users/<uid>/gstr9Uploads/*     can't be added/changed/deleted for a FINAL return
-- Everything else in vt_guard is unchanged (this is the full current function from supabase/schema.sql).
-- No new tables: GSTR-9 data uses the existing docs table and its security rules.

create or replace function public.vt_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  me text := public.vt_uid();
  o jsonb := case when tg_op in ('UPDATE','DELETE') then old.data end;
  n jsonb := case when tg_op in ('INSERT','UPDATE') then new.data end;
  -- (generated columns like "top" aren't filled in yet inside a BEFORE
  -- trigger, so read the collection straight from the path)
  t text  := split_part(case when tg_op = 'DELETE' then old.path else new.path end, '/', 1);
  ch text[];
begin
  -- Service role / SQL editor (no signed-in user): unrestricted.
  -- NOTE: every rule below is "if not coalesce((allowed), false) then refuse":
  -- a rule that comes out unknown (e.g. comparing a field the record doesn't
  -- have) must count as NOT allowed — plain "if not (unknown)" would let it through.
  if me is null or coalesce(current_setting('vt.system', true), '') = 'on' then
    -- no signed-in user (SQL editor), or the database's own approval
    -- finalizer (vt_finalize_request) completing both sides of a request
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- A document can't be moved between owners / paths.
  if tg_op = 'UPDATE' and new.path <> old.path then raise exception 'VT_DENIED: path change'; end if;

  if t = 'sellerLinks' then
    if tg_op = 'INSERT' then
      if n->>'sellerUid' is distinct from me then raise exception 'VT_DENIED: sellerLinks create'; end if;
    elsif tg_op = 'UPDATE' then
      ch := public.vt_changed_keys(o, n);
      if not coalesce((o->>'sellerUid' = me
              or (o->>'buyerUid' = me and ch <@ array['status','removedAt'] and n->>'status' = 'REMOVED_BY_BUYER')), false) then
        raise exception 'VT_DENIED: sellerLinks update';
      end if;
    else raise exception 'VT_DENIED: sellerLinks delete'; end if;

  elsif t = 'buyerDirectory' then
    if tg_op in ('INSERT','UPDATE') and n->>'uid' is distinct from me then raise exception 'VT_DENIED: buyerDirectory'; end if;
    if tg_op = 'UPDATE' and o->>'uid' is distinct from me then raise exception 'VT_DENIED: buyerDirectory'; end if;
    if tg_op = 'DELETE' and o->>'uid' is distinct from me then raise exception 'VT_DENIED: buyerDirectory delete'; end if;

  elsif t = 'marketplaceOrders' then
    if tg_op = 'INSERT' then
      if not coalesce((
        (n->>'buyerUid' = me and n->>'status' = 'PENDING' and public.vt_link_active(n->>'sellerUid', me))
        or (n->>'sellerUid' = me and n->>'status' = 'PENDING_BUYER_CONFIRMATION' and public.vt_link_active(me, n->>'buyerUid'))
        -- partly accepted order: the items the seller did NOT tick move to a
        -- new pending order — only as the remainder of an order between the
        -- same seller and buyer
        or (n->>'sellerUid' = me and n->>'status' = 'PENDING' and coalesce(n->>'splitFromOrderId', '') <> ''
            and public.vt_link_active(me, n->>'buyerUid')
            and exists (select 1 from public.docs d where d.path = 'marketplaceOrders/' || (n->>'splitFromOrderId')
                        and d.data->>'sellerUid' = me and d.data->>'buyerUid' = n->>'buyerUid'))
      ), false) then raise exception 'VT_DENIED: marketplaceOrders create'; end if;
    elsif tg_op = 'UPDATE' then
      ch := public.vt_changed_keys(o, n);
      if not coalesce((
        (o->>'sellerUid' = me and o->>'status' = 'PENDING' and n->>'status' in ('ACCEPTED','REJECTED'))
        or (o->>'buyerUid' = me and o->>'status' = 'ACCEPTED' and not (o ? 'buyerPurchaseId')
            and ch <@ array['buyerPurchaseId','buyerPurchaseCreatedAt'])
        or (o->>'buyerUid' = me and o->>'status' = 'PENDING_BUYER_CONFIRMATION' and n->>'status' in ('ACCEPTED','REJECTED')
            and ch <@ array['status','acceptedAt','respondedAt','rejectionReason'])
        or (o->>'sellerUid' = me and o->>'status' = 'REJECTED' and ch <@ array['stockReversed']
            and n->>'stockReversed' = 'true')
        -- ONE pending order per buyer+seller: while the seller has not accepted or
        -- rejected it, the buyer may add more items to it (a later send is merged
        -- into the same order instead of becoming another one) ...
        or (o->>'buyerUid' = me and o->>'status' = 'PENDING' and n->>'status' = 'PENDING'
            and coalesce(o->>'orderType', '') in ('LABEL_AUTO', 'PRODUCT_SELECT')
            and ch <@ array['items','note','labelsDate','labelsFrom','mergedCount','mergedNumbers','updatedAt'])
        -- ... and may fold an extra pending order into that one (status MERGED), but only
        -- into a still-pending order of the same buyer and seller
        or (o->>'buyerUid' = me and o->>'status' = 'PENDING' and n->>'status' = 'MERGED'
            and coalesce(o->>'orderType', '') in ('LABEL_AUTO', 'PRODUCT_SELECT')
            and ch <@ array['status','mergedInto','updatedAt']
            and exists (select 1 from public.docs d
                        where d.path = 'marketplaceOrders/' || coalesce(n->>'mergedInto', '-')
                          and d.path <> new.path
                          and d.data->>'buyerUid' = me and d.data->>'sellerUid' = o->>'sellerUid'
                          and d.data->>'status' = 'PENDING'))
      ), false) then raise exception 'VT_DENIED: marketplaceOrders update'; end if;
    else raise exception 'VT_DENIED: marketplaceOrders delete'; end if;

  elsif t = 'invoiceDeleteRequests' then
    -- Either side may ask (requestedBy 'seller' — the default — or 'buyer');
    -- the OTHER side approves or rejects; the asker may cancel.
    if tg_op = 'INSERT' then
      if not coalesce((n->>'status' = 'PENDING' and coalesce(n->>'sellerUid','') <> '' and coalesce(n->>'buyerUid','') <> '' and (
        (coalesce(n->>'requestedBy', 'seller') = 'seller' and n->>'sellerUid' = me)
        or (n->>'requestedBy' = 'buyer' and n->>'buyerUid' = me))), false) then
        raise exception 'VT_DENIED: invoiceDeleteRequests create'; end if;
      perform public.vt_assert_unlocked_for_request(n);
    elsif tg_op = 'UPDATE' then
      ch := public.vt_changed_keys(o, n);
      if not coalesce((
        (o->>'status' = 'PENDING' and ch <@ array['status','respondedAt','buyerNote'] and n->>'status' in ('ACCEPTED','REJECTED') and (
          (coalesce(o->>'requestedBy', 'seller') = 'seller' and o->>'buyerUid' = me) or (o->>'requestedBy' = 'buyer' and o->>'sellerUid' = me)))
        or (o->>'status' = 'PENDING' and ch <@ array['status','respondedAt'] and n->>'status' = 'CANCELLED' and (
          (coalesce(o->>'requestedBy', 'seller') = 'seller' and o->>'sellerUid' = me) or (o->>'requestedBy' = 'buyer' and o->>'buyerUid' = me)))
        -- legacy: a seller finishing an old request approved before automatic completion
        or (o->>'sellerUid' = me and o->>'status' = 'ACCEPTED' and n->>'status' = 'COMPLETED' and ch <@ array['status','completedAt'])
      ), false) then raise exception 'VT_DENIED: invoiceDeleteRequests update'; end if;
    else raise exception 'VT_DENIED: invoiceDeleteRequests delete'; end if;

  elsif t = 'paymentConfirmations' then
    if tg_op = 'INSERT' then
      if not coalesce((n->>'buyerUid' = me and n->>'status' = 'PENDING' and public.vt_link_active(n->>'sellerUid', me)), false) then
        raise exception 'VT_DENIED: paymentConfirmations create'; end if;
    elsif tg_op = 'UPDATE' then
      ch := public.vt_changed_keys(o, n);
      if not coalesce((
        (o->>'sellerUid' = me and o->>'status' = 'PENDING' and n->>'status' in ('APPROVED','REJECTED')
          and ch <@ array['status','respondedAt','customerId','customerName'])
        or (o->>'buyerUid' = me and o->>'status' = 'PENDING' and n->>'status' = 'CANCELLED'
          and ch <@ array['status','respondedAt'])
      ), false) then raise exception 'VT_DENIED: paymentConfirmations update'; end if;
    else raise exception 'VT_DENIED: paymentConfirmations delete'; end if;

  elsif t = 'paymentDeleteRequests' then
    -- Either side asks; the OTHER side approves or rejects; the asker may cancel.
    if tg_op = 'INSERT' then
      if not coalesce((n->>'status' = 'PENDING' and coalesce(n->>'sellerUid','') <> '' and coalesce(n->>'buyerUid','') <> ''
              and ((n->>'requestedBy' = 'buyer' and n->>'buyerUid' = me) or (n->>'requestedBy' = 'seller' and n->>'sellerUid' = me))), false) then
        raise exception 'VT_DENIED: paymentDeleteRequests create'; end if;
    elsif tg_op = 'UPDATE' then
      ch := public.vt_changed_keys(o, n);
      if not coalesce((o->>'status' = 'PENDING' and ch <@ array['status','respondedAt'] and (
        (n->>'status' in ('ACCEPTED','REJECTED') and ((o->>'requestedBy' = 'buyer' and o->>'sellerUid' = me) or (o->>'requestedBy' = 'seller' and o->>'buyerUid' = me)))
        or (n->>'status' = 'CANCELLED' and ((o->>'requestedBy' = 'buyer' and o->>'buyerUid' = me) or (o->>'requestedBy' = 'seller' and o->>'sellerUid' = me)))
      )), false) then raise exception 'VT_DENIED: paymentDeleteRequests update'; end if;
    else raise exception 'VT_DENIED: paymentDeleteRequests delete'; end if;

  elsif t = 'public_invoices' then
    if tg_op = 'INSERT' and n->>'sellerUid' is distinct from me then raise exception 'VT_DENIED: public_invoices create'; end if;
    if tg_op = 'UPDATE' and (o->>'sellerUid' is distinct from me or n->>'sellerUid' is distinct from o->>'sellerUid') then
      raise exception 'VT_DENIED: public_invoices update'; end if;
    if tg_op = 'DELETE' then raise exception 'VT_DENIED: public_invoices delete'; end if;

  elsif t = 'usernames' then
    if tg_op = 'INSERT' and n->>'uid' is distinct from me then raise exception 'VT_DENIED: usernames create'; end if;
    if tg_op in ('UPDATE','DELETE') then raise exception 'VT_DENIED: usernames are permanent'; end if;

  elsif t = 'orders' then
    if tg_op = 'INSERT' and n->>'buyerUid' is distinct from me then raise exception 'VT_DENIED: orders create'; end if;
    if tg_op = 'UPDATE' and not (o->>'buyerUid' = me or o->>'supplierEmail' = (auth.jwt()->>'email')) then
      raise exception 'VT_DENIED: orders update'; end if;
    if tg_op = 'DELETE' and o->>'buyerUid' is distinct from me then raise exception 'VT_DENIED: orders delete'; end if;

  elsif t = 'users' then
    -- own data only (the RLS policy already checked owner = me), plus the GST month lock:
    declare
      sub text := split_part(coalesce(new.path, old.path), '/', 3);
      owner_uid text := split_part(coalesce(new.path, old.path), '/', 2);
      lk text;
    begin
      if sub = 'gstPeriods' and tg_op in ('UPDATE', 'DELETE') and o->>'status' = 'FILED' then
        raise exception 'VT_LOCKED: % is marked as filed — it can''t be re-opened.', public.vt_month_label(split_part(old.path, '/', 4));
      end if;
      -- GSTR-9 (annual return): "Mark as Final" locks the return, its uploads and its snapshot for good
      if sub = 'gstr9Snapshots' and tg_op in ('UPDATE', 'DELETE') then
        raise exception 'VT_LOCKED: a final GSTR-9 snapshot can''t be changed or deleted.';
      end if;
      if sub = 'gstr9' and tg_op in ('UPDATE', 'DELETE') and o->>'status' = 'FINAL' then
        raise exception 'VT_LOCKED: this GSTR-9 is marked as final — it can''t be changed.';
      end if;
      if sub = 'gstr9Uploads' and exists (
           select 1 from public.docs d
            where d.path = 'users/' || owner_uid || '/gstr9/' || coalesce(n->>'gstin', o->>'gstin') || '_' || coalesce(n->>'fy', o->>'fy')
              and d.data->>'status' = 'FINAL') then
        raise exception 'VT_LOCKED: this GSTR-9 is marked as final — its files can''t be changed.';
      end if;
      if sub in ('invoices', 'purchases') and tg_op = 'UPDATE'
         and coalesce(o->>'deleted', 'false') is distinct from coalesce(n->>'deleted', 'false') then
        lk := public.vt_period_lock(owner_uid, o->>'date');
        if lk is not null or o->>'gstFiled' = 'true' then
          raise exception 'VT_LOCKED: GSTR for % is already % — this % can''t be % (issue a credit note instead).',
            public.vt_month_label(o->>'date'), lower(coalesce(lk, 'filed')), case when sub = 'invoices' then 'invoice' else 'purchase' end,
            case when n->>'deleted' = 'true' then 'deleted' else 'restored' end;
        end if;
      end if;
      if sub in ('invoices', 'purchases', 'buyerPurchases') and tg_op = 'DELETE' then
        lk := public.vt_period_lock(owner_uid, o->>'date');
        if (lk is not null or o->>'gstFiled' = 'true') and coalesce(o->>'deleted', 'false') <> 'true' then
          raise exception 'VT_LOCKED: GSTR for % is already % — this record can''t be deleted.', public.vt_month_label(o->>'date'), lower(coalesce(lk, 'filed'));
        end if;
      end if;
    end;
  else
    raise exception 'VT_DENIED: unknown collection %', t;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end $$;
