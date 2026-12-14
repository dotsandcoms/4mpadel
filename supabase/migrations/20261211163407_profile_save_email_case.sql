-- Keep each case-insensitive email tied to a single player profile.
create unique index players_email_lower_key on public.players (lower(email));

-- Existing player emails can use different capitalization from the sign-in email.
alter policy "Users Update Own Profile" on public.players
  to authenticated
  using (lower(email) = (select lower(auth.email())))
  with check (lower(email) = (select lower(auth.email())));
