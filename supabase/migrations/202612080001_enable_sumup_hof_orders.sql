alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check check (payment_method = any (array['paypal','bank_transfer','sumup']::text[]));

create or replace function public.finalize_hof_order(p_order_id uuid, p_checkout_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders%rowtype;
  item record;
  available integer;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found then return jsonb_build_object('ok',false,'error','order_not_found'); end if;
  if o.sumup_checkout_id is distinct from p_checkout_id then
    return jsonb_build_object('ok',false,'error','checkout_mismatch');
  end if;
  if o.payment_status = 'paid' then
    return jsonb_build_object('ok',true,'already_paid',true);
  end if;
  if o.payment_status <> 'pending' then
    return jsonb_build_object('ok',false,'error','order_not_pending');
  end if;
  for item in
    select product_id, quantity from public.order_items
    where order_id = p_order_id and product_id is not null
    order by product_id
  loop
    select stock_quantity into available
    from public.products where id = item.product_id for update;
    if not found or available is null or available < item.quantity then
      return jsonb_build_object('ok',false,'error','stock_changed');
    end if;
  end loop;
  for item in
    select product_id, quantity from public.order_items
    where order_id = p_order_id and product_id is not null
  loop
    update public.products
      set stock_quantity = stock_quantity - item.quantity, updated_at = now()
      where id = item.product_id;
  end loop;
  update public.orders
    set payment_status = 'paid', order_status = 'processing', updated_at = now()
    where id = p_order_id;
  return jsonb_build_object('ok',true,'already_paid',false);
end;
$$;
revoke all on function public.finalize_hof_order(uuid,text) from public, anon, authenticated;
grant execute on function public.finalize_hof_order(uuid,text) to service_role;
