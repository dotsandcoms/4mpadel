-- Concurrent terminal receipts must agree on the final state of their shared notification.
BEGIN;

CREATE OR REPLACE FUNCTION public.push_delivery_rollup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NEW.status IN ('sent','failed','skipped') AND NEW.status IS DISTINCT FROM OLD.status THEN
  -- Only receipt rollups need this lock. Claims and foreign key checks can
  -- continue while the first receipt commits. The UPDATE then sees its result.
  PERFORM pg_advisory_xact_lock(hashtextextended('push_delivery_rollup:' || NEW.outbox_id::text, 0));

  UPDATE public.push_outbox o
  SET status=CASE
   WHEN EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.outbox_id=o.id AND d.status='sent') THEN 'sent'
   WHEN EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.outbox_id=o.id AND d.status='failed') THEN 'failed'
   ELSE 'skipped'
  END,
  sent_at=CASE WHEN EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.outbox_id=o.id AND d.status='sent') THEN now() ELSE NULL END
  WHERE o.id=NEW.outbox_id AND NOT EXISTS (
   SELECT 1 FROM public.push_deliveries d WHERE d.outbox_id=o.id AND d.status IN ('pending','processing','accepted')
  );
 END IF;
 RETURN NEW;
END $$;

COMMIT;
