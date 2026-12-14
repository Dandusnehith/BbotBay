BEGIN;
SELECT plan(9);

INSERT INTO auth.users (id, email)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'backup-a@example.test'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'backup-b@example.test');

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.workspace_snapshots'::regclass),
  'row level security is enabled'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.workspace_snapshots', 'select,insert,update,delete'),
  'anonymous users have no table privileges'
);
SELECT ok(
  has_table_privilege('authenticated', 'public.workspace_snapshots', 'select')
    AND has_table_privilege('authenticated', 'public.workspace_snapshots', 'insert')
    AND has_table_privilege('authenticated', 'public.workspace_snapshots', 'update'),
  'signed-in users can manage their backup'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.workspace_snapshots', 'delete'),
  'signed-in users cannot delete backup rows directly'
);
SELECT ok(
  CASE
    WHEN to_regprocedure('public.rls_auto_enable()') IS NULL THEN true
    ELSE NOT has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE')
  END,
  'client roles cannot execute the internal RLS event trigger'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT lives_ok(
  $$INSERT INTO public.workspace_snapshots (user_id, snapshot)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '{"videos":[],"content_items":[]}')$$,
  'a user can create their own backup'
);

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
SELECT lives_ok(
  $$INSERT INTO public.workspace_snapshots (user_id, snapshot)
    VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '{"videos":[],"content_items":[]}')$$,
  'another user can create their own backup'
);

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT is(
  (SELECT count(*) FROM public.workspace_snapshots),
  1::bigint,
  'users can only see their own backup'
);
SELECT throws_ok(
  $$UPDATE public.workspace_snapshots
    SET user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'$$,
  '42501',
  NULL,
  'users cannot reassign a backup to another user'
);

SELECT * FROM finish();
ROLLBACK;
