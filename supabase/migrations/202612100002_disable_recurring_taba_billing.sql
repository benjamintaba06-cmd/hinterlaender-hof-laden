-- Permanently stop recurring TABA billing and expire any remaining non-active legacy records.
do $$
declare
  billing_job_id bigint;
begin
  for billing_job_id in
    select jobid from cron.job where jobname = 'taba-monthly-billing-hourly'
  loop
    perform cron.unschedule(billing_job_id);
  end loop;
end $$;

update public.taba_subscriptions
set status = 'expired',
    next_billing_at = null,
    next_retry_at = null,
    cancel_at_period_end = false,
    sumup_payment_instrument_token = null,
    stripe_subscription_id = null,
    updated_at = now()
where status in ('pending', 'active', 'past_due');
