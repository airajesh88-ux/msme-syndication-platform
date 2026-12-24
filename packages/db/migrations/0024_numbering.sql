-- Deal codes from a sequence: counting rows raced when two deals were created at the same moment.
CREATE SEQUENCE IF NOT EXISTS deal_code_seq START 1001;--> statement-breakpoint
SELECT setval('deal_code_seq', GREATEST(1001, COALESCE((SELECT max(substring(code from 4)::int) FROM deals WHERE code ~ '^DL-[0-9]+$'), 1000) + 1), false);--> statement-breakpoint
GRANT USAGE ON SEQUENCE deal_code_seq TO app_rw;
