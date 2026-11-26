-- =====================================================================
-- TEAM DEL CLIENTE (es. commerciali)
-- Il titolare dell'account crea dei membri del team con login propri e
-- decide cosa possono vedere e fare. Tutto è ADDITIVO: nessuna policy
-- esistente viene modificata o cancellata. Le nuove policy valgono solo
-- per gli utenti presenti in client_members (attivi).
-- Eseguire UNA volta nel SQL Editor di Supabase.
-- =====================================================================

-- 1. Tabella membri ----------------------------------------------------
create table if not exists public.client_members (
    id                 uuid primary key default gen_random_uuid(),
    client_id          uuid not null references public.clients(id) on delete cascade,
    user_id            uuid not null unique references public.users(id) on delete cascade,
    name               text not null,
    email              text not null,
    active             boolean not null default true,
    -- null o values vuoto = tutte le lead.
    -- {"field": "<chiave normalizzata>" | "__service__", "label": "...", "values": ["..."]}
    lead_filter        jsonb,
    can_add_leads      boolean not null default false,
    can_edit_leads     boolean not null default false,
    can_delete_leads   boolean not null default false,
    can_manage_quotes  boolean not null default false,
    can_view_calendar  boolean not null default false,
    can_view_stats     boolean not null default false,
    created_at         timestamptz not null default now()
);

create index if not exists idx_client_members_client_id on public.client_members(client_id);

alter table public.client_members enable row level security;

-- Il titolare vede/modifica/elimina i membri del proprio account.
-- La creazione passa da /api/create-client (serve creare l'utente di login).
create policy "Team: il titolare legge i propri membri"
on public.client_members for select to authenticated
using (client_id in (select id from public.clients where user_id = auth.uid()));

create policy "Team: il titolare aggiorna i propri membri"
on public.client_members for update to authenticated
using (client_id in (select id from public.clients where user_id = auth.uid()))
with check (client_id in (select id from public.clients where user_id = auth.uid()));

create policy "Team: il titolare elimina i propri membri"
on public.client_members for delete to authenticated
using (client_id in (select id from public.clients where user_id = auth.uid()));

create policy "Team: il membro legge la propria riga"
on public.client_members for select to authenticated
using (user_id = auth.uid());

create policy "Team: admin gestisce tutti i membri"
on public.client_members for all to authenticated
using (exists (select 1 from public.users where id = auth.uid() and role = 'admin'))
with check (exists (select 1 from public.users where id = auth.uid() and role = 'admin'));

-- user_id e client_id non si possono cambiare dopo la creazione
create or replace function public.client_members_lock_ids()
returns trigger language plpgsql as $$
begin
    if new.user_id <> old.user_id or new.client_id <> old.client_id then
        raise exception 'Non è possibile cambiare utente o account di un membro del team';
    end if;
    return new;
end $$;

drop trigger if exists trg_client_members_lock_ids on public.client_members;
create trigger trg_client_members_lock_ids
before update on public.client_members
for each row execute function public.client_members_lock_ids();


-- 2. Funzioni di supporto (SECURITY DEFINER: leggono senza ricorsione RLS) ----

-- Stessa normalizzazione usata nel frontend: minuscolo, solo a-z e 0-9
create or replace function public.normalize_lead_key(k text)
returns text language sql immutable as $$
    select regexp_replace(lower(coalesce(k, '')), '[^a-z0-9]', '', 'g')
$$;

-- Account del membro del team loggato (null per titolari, admin e utenti non membri).
-- Usata nelle policy come (select ...): calcolata una sola volta per query, così per
-- titolari e admin le regole del team non costano nulla riga per riga.
create or replace function public.current_member_client_id()
returns uuid language sql stable security definer set search_path = public as $$
    select client_id from public.client_members where user_id = auth.uid() and active limit 1
$$;

-- La lead (client, servizio, dati) è visibile al membro del team loggato?
create or replace function public.member_lead_visible(p_client_id uuid, p_service text, p_data jsonb)
returns boolean language sql stable security definer set search_path = public as $$
    select exists (
        select 1 from public.client_members m
        where m.user_id = auth.uid()
          and m.active
          and m.client_id = p_client_id
          and (
              m.lead_filter is null
              or coalesce(jsonb_array_length(m.lead_filter->'values'), 0) = 0
              or (
                  m.lead_filter->>'field' = '__service__'
                  and btrim(coalesce(p_service, '')) in (
                      select btrim(v) from jsonb_array_elements_text(m.lead_filter->'values') v
                  )
              )
              or (
                  jsonb_typeof(p_data) = 'object'
                  and exists (
                      select 1 from jsonb_each_text(p_data) e
                      where public.normalize_lead_key(e.key) = m.lead_filter->>'field'
                        and btrim(e.value) in (
                            select btrim(v) from jsonb_array_elements_text(m.lead_filter->'values') v
                        )
                  )
              )
          )
    )
$$;

create or replace function public.member_lead_visible_by_id(p_lead_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((
        select public.member_lead_visible(l.client_id, l.service, l.data)
        from public.leads l where l.id = p_lead_id
    ), false)
$$;

-- Il membro loggato appartiene (attivo) a questo client e ha il permesso indicato?
create or replace function public.member_has_permission(p_client_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
    select exists (
        select 1 from public.client_members m
        where m.user_id = auth.uid() and m.active and m.client_id = p_client_id
          and case p_permission
                when 'any'          then true
                when 'add_leads'    then m.can_add_leads
                when 'edit_leads'   then m.can_edit_leads
                when 'delete_leads' then m.can_delete_leads
                when 'quotes'       then m.can_manage_quotes
                when 'calendar'     then m.can_view_calendar
                when 'stats'        then m.can_view_stats
                else false
              end
    )
$$;

-- Versione per lo storage: confronta come testo (nessun cast che possa fallire)
create or replace function public.member_has_quotes_folder(p_folder text)
returns boolean language sql stable security definer set search_path = public as $$
    select exists (
        select 1 from public.client_members m
        where m.user_id = auth.uid() and m.active and m.can_manage_quotes
          and m.client_id::text = p_folder
    )
$$;

-- Contesto del membro loggato: permessi + dati NON sensibili dell'account
-- (niente token Google/Meta, api_token, webhook, impostazioni MWS)
create or replace function public.get_member_context()
returns jsonb language sql stable security definer set search_path = public as $$
    select jsonb_build_object(
        'member', to_jsonb(m) - 'user_id',
        'client', case when m.active then jsonb_build_object(
            'id', c.id,
            'name', c.name,
            'user_id', c.user_id,
            'created_at', c.created_at,
            'services', (
                select coalesce(jsonb_agg(s), '[]'::jsonb)
                from jsonb_array_elements(case when jsonb_typeof(c.services) = 'array' then c.services else '[]'::jsonb end) s
                where s->>'id' is distinct from 'mws_settings'
            ),
            'message_templates', c.message_templates,
            'quote_settings', c.quote_settings,
            'distance_settings', c.distance_settings,
            'can_edit_leads', c.can_edit_leads,
            'can_delete_leads', c.can_delete_leads
        ) else null end
    )
    from public.client_members m
    join public.clients c on c.id = m.client_id
    where m.user_id = auth.uid()
    limit 1
$$;

grant execute on function public.get_member_context() to authenticated;


-- 3. Policy aggiuntive per i membri del team ----------------------------

-- LEAD: vede e aggiorna solo le lead del proprio filtro; inserisce solo se autorizzato
create policy "Team: legge le lead consentite"
on public.leads for select to authenticated
using (
    coalesce(client_id = (select public.current_member_client_id()), false)
    and public.member_lead_visible(client_id, service, data)
);

create policy "Team: aggiorna le lead consentite"
on public.leads for update to authenticated
using (
    coalesce(client_id = (select public.current_member_client_id()), false)
    and public.member_lead_visible(client_id, service, data)
)
with check (
    coalesce(client_id = (select public.current_member_client_id()), false)
    and public.member_lead_visible(client_id, service, data)
);

create policy "Team: inserisce lead se autorizzato"
on public.leads for insert to authenticated
with check (
    coalesce(client_id = (select public.current_member_client_id()), false)
    and public.member_has_permission(client_id, 'add_leads')
    and public.member_lead_visible(client_id, service, data)
);
-- Nessuna policy DELETE: l'eliminazione passa da /api/leads che verifica i permessi.

-- Senza permesso "modifica dati" il membro può cambiare stato/valore ma non i dati della lead
create or replace function public.leads_member_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
    m public.client_members%rowtype;
begin
    select * into m from public.client_members
    where user_id = auth.uid() and active and client_id = old.client_id;
    if not found then
        return new; -- titolare, admin o service role: nessun vincolo aggiuntivo
    end if;
    if new.client_id <> old.client_id then
        raise exception 'Non puoi spostare la lead su un altro account';
    end if;
    if not m.can_edit_leads and (new.data is distinct from old.data or new.service is distinct from old.service) then
        raise exception 'Non hai il permesso di modificare i dati della lead';
    end if;
    return new;
end $$;

drop trigger if exists trg_leads_member_guard on public.leads;
create trigger trg_leads_member_guard
before update on public.leads
for each row execute function public.leads_member_guard();

-- NOTE delle lead consentite
create policy "Team: gestisce le note delle lead consentite"
on public.notes for all to authenticated
using ((select public.current_member_client_id()) is not null and public.member_lead_visible_by_id(lead_id))
with check ((select public.current_member_client_id()) is not null and public.member_lead_visible_by_id(lead_id));

-- STORICO STATI (log cambi stato con nome del commerciale)
create policy "Team: legge lo storico delle lead consentite"
on public.lead_status_logs for select to authenticated
using ((select public.current_member_client_id()) is not null and public.member_lead_visible_by_id(lead_id));

create policy "Team: scrive lo storico delle lead consentite"
on public.lead_status_logs for insert to authenticated
with check ((select public.current_member_client_id()) is not null and public.member_lead_visible_by_id(lead_id));

-- APPUNTAMENTI collegati alle lead consentite
create policy "Team: gestisce gli appuntamenti delle lead consentite"
on public.appointments for all to authenticated
using (coalesce(client_id = (select public.current_member_client_id()), false) and lead_id is not null and public.member_lead_visible_by_id(lead_id))
with check (coalesce(client_id = (select public.current_member_client_id()), false) and lead_id is not null and public.member_lead_visible_by_id(lead_id));

-- PREVENTIVI delle lead consentite, solo con permesso "preventivi"
create policy "Team: gestisce i preventivi delle lead consentite"
on public.quotes for all to authenticated
using (coalesce(client_id = (select public.current_member_client_id()), false) and public.member_has_permission(client_id, 'quotes') and public.member_lead_visible_by_id(lead_id))
with check (coalesce(client_id = (select public.current_member_client_id()), false) and public.member_has_permission(client_id, 'quotes') and public.member_lead_visible_by_id(lead_id));

-- PDF preventivi: cartella "<client_id>/" dell'account, solo con permesso "preventivi"
create policy "Team: carica i PDF dei preventivi"
on storage.objects for insert to authenticated
with check (
    bucket_id = 'quote-pdfs'
    and public.member_has_quotes_folder((storage.foldername(name))[1])
);

create policy "Team: aggiorna i PDF dei preventivi"
on storage.objects for update to authenticated
using (
    bucket_id = 'quote-pdfs'
    and public.member_has_quotes_folder((storage.foldername(name))[1])
);
