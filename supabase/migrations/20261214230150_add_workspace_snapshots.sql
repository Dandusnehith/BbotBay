-- Backups are visible only to the verified account that owns each row.
create table public.workspace_snapshots (
  user_id uuid primary key references auth.users (id) on delete cascade,
  snapshot jsonb not null,
  updated_at timestamptz not null default now(),
  constraint workspace_snapshots_snapshot_object
    check (jsonb_typeof(snapshot) = 'object')
);

alter table public.workspace_snapshots enable row level security;

revoke all on table public.workspace_snapshots from anon, authenticated;
grant select, insert, update on table public.workspace_snapshots to authenticated;

create policy "Users can read their own workspace backup"
  on public.workspace_snapshots
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own workspace backup"
  on public.workspace_snapshots
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own workspace backup"
  on public.workspace_snapshots
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);