-- Our Private Chat V2 upgrade
-- Run this once in Supabase SQL Editor.

-- Store optional image path on a message.
alter table public.messages
add column if not exists image_path text;

-- Allow a sender to delete only their own messages.
drop policy if exists "sender can delete own messages" on public.messages;
create policy "sender can delete own messages"
on public.messages
for delete
to authenticated
using (auth.uid() = sender_id);

-- Create a PRIVATE storage bucket for shared chat images.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-images', 'chat-images', false, 5242880, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif'];

-- Both authenticated chat accounts may view images in this private bucket.
drop policy if exists "chat users can view chat images" on storage.objects;
create policy "chat users can view chat images"
on storage.objects for select
to authenticated
using (bucket_id = 'chat-images');

-- Users may upload only into their own UUID-named folder.
drop policy if exists "users upload own chat images" on storage.objects;
create policy "users upload own chat images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'chat-images'
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- Users may remove only files in their own UUID-named folder.
drop policy if exists "users delete own chat images" on storage.objects;
create policy "users delete own chat images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'chat-images'
  and (storage.foldername(name))[1] = auth.uid()::text
);
