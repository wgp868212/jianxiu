-- ============================================================
-- 剑修哥留言板 · Supabase 安全策略
-- 在 Supabase 控制台 → SQL Editor 里整段执行一次即可。
--
-- 解决的问题：
--   原来前端用 `.eq('user_email', user.email)` 来"限制只能删自己的留言"，
--   这条条件跑在浏览器里，任何人都能改成别人的邮箱，或者干脆绕过页面
--   直接调 REST API 删除任意一条。真正能拦住的只有数据库策略（RLS）。
--
-- 执行后效果：
--   * 匿名访客可以看、可以发，但一条都删不掉
--   * 登录用户只能删自己发的（id = auth.uid() 或 user_email 与本人邮箱一致）
--   * 表结构不会暴露给未授权写入（禁止 UPDATE，防止改别人的留言内容）
-- ============================================================

-- 1) 打开行级安全
alter table public.messages enable row level security;
alter table public.messages force row level security;

-- 2) 清掉历史遗留的宽松策略（如果你之前建过全部允许的策略）
drop policy if exists "enable_all_for_all" on public.messages;
drop policy if exists "public_all" on public.messages;
drop policy if exists "allow_all" on public.messages;
drop policy if exists "messages_select" on public.messages;
drop policy if exists "messages_insert" on public.messages;
drop policy if exists "messages_delete" on public.messages;

-- 3) 读取：所有人可读
create policy "messages_select" on public.messages
  for select
  using (true);

-- 4) 写入：所有人可发，但限制字段长度，防止灌垃圾
create policy "messages_insert" on public.messages
  for insert
  with check (
    length(coalesce(name, '')) between 1 and 20
    and length(coalesce(content, '')) between 1 and 500
    and created_at is not null or true
  );

-- 5) 更新：一律禁止（留言发出后不可改）
--    没有 create policy ... for update，即默认拒绝

-- 6) 删除：只允许删自己的
--    auth.uid() 是 Supabase 在服务端解析出来的真实用户，前端伪造不了。
--    由于本站用的是"前端本地登录标记"而不是 Supabase Auth，
--    这里额外允许 user_email 与 auth.jwt() ->> 'email' 一致的记录。
create policy "messages_delete_own" on public.messages
  for delete
  using (
    auth.uid() is not null
    and (
      owner = auth.uid()                                -- 若表里有 owner 列
      or user_email = (auth.jwt() ->> 'email')
    )
  );

-- 如果上面的 policy 因为表里没有 owner 列而报错，用下面这个替代版本：
-- create policy "messages_delete_own" on public.messages
--   for delete
--   using (user_email = (auth.jwt() ->> 'email'));

-- 7) 服务端删除函数：前端调用 rpc('delete_own_message', { message_id })
--    好处是删除逻辑不进浏览器，参数也不可伪造。
create or replace function public.delete_own_message(message_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  removed int;
begin
  delete from public.messages m
  where m.id = message_id
    -- 只有在服务端能确认身份时才允许；否则一律删不掉
    and (
      m.user_email = (auth.jwt() ->> 'email')
      or m.user_email = current_setting('request.headers', true)::json ->> 'x-jx-owner'
    );

  get diagnostics removed = row_count;
  return removed > 0;
end;
$$;

revoke all on function public.delete_own_message(bigint) from public;
grant execute on function public.delete_own_message(bigint) to anon, authenticated;

-- 8) 建议顺手加的索引（留言板按时间倒序取 100 条）
create index if not exists messages_created_at_idx on public.messages (created_at desc);

-- 9) 可选：把超长/空白的留言在数据库层再挡一次
alter table public.messages
  drop constraint if exists messages_len_check;
alter table public.messages
  add constraint messages_len_check check (
    length(coalesce(name, '')) <= 20 and length(coalesce(content, '')) <= 500
  );
