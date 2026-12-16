-- AttendancePlus Setup Wizard - incremental migration.
-- Adds the Documents library shown on the Snippets screen: Word, PDF,
-- Excel, PowerPoint, text and image files the team uploads and previews.
--
--   * The file itself lives in the private Storage bucket `documents`
--     (no public URLs — the API hands out short-lived signed URLs to
--     signed-in users only).
--   * `public.documents` keeps one row per file: name, folder, size,
--     type and who uploaded it.
-- ============================================================

insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800) -- 50 MB per file
on conflict (id) do nothing;

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  folder text not null default 'General',
  description text,
  storage_path text not null unique,
  mime_type text,
  size_bytes bigint not null default 0,
  uploaded_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists documents_created_at_idx on public.documents (created_at desc);
create index if not exists documents_folder_idx on public.documents (folder);

-- ── Row-Level Security ───────────────────────────────────────────────
-- Only the API (service role) reads / writes; the browser never talks
-- to this table or the bucket with its own key.
alter table public.documents enable row level security;

drop policy if exists "documents_service_role_all" on public.documents;
create policy "documents_service_role_all"
  on public.documents
  for all
  to service_role
  using (true)
  with check (true);
