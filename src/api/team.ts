import { supabase } from '../lib/supabase';
import type { ClientMember, ClientMemberPermissions, MemberLeadFilter } from '../types';

async function teamRequest(body: Record<string, unknown>): Promise<any> {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Non autenticato.');
    const res = await fetch('/api/create-client', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Errore ${res.status}`);
    return json;
}

// Contesto del membro loggato (null se l'utente non è un membro del team o la migrazione non è ancora eseguita)
export async function getMemberContext(): Promise<{ member: ClientMember; client: Record<string, any> | null } | null> {
    const { data, error } = await supabase.rpc('get_member_context');
    if (error || !data || !data.member) return null;
    return data as { member: ClientMember; client: Record<string, any> | null };
}

export async function getTeamMembers(clientId: string): Promise<ClientMember[]> {
    const { data, error } = await supabase
        .from('client_members')
        .select('*')
        .eq('client_id', clientId)
        .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []) as ClientMember[];
}

export async function createTeamMember(params: {
    name: string;
    email: string;
    password: string;
    lead_filter: MemberLeadFilter | null;
    permissions: ClientMemberPermissions;
}): Promise<ClientMember> {
    const { member } = await teamRequest({ action: 'team_create', ...params });
    return member as ClientMember;
}

export async function updateTeamMember(
    memberId: string,
    updates: Partial<ClientMemberPermissions> & { name?: string; active?: boolean; lead_filter?: MemberLeadFilter | null }
): Promise<ClientMember> {
    const { data, error } = await supabase
        .from('client_members')
        .update(updates)
        .eq('id', memberId)
        .select()
        .single();
    if (error) throw new Error(error.message);
    return data as ClientMember;
}

export async function setTeamMemberPassword(memberId: string, password: string): Promise<void> {
    await teamRequest({ action: 'team_password', memberId, password });
}

export async function deleteTeamMember(memberId: string): Promise<void> {
    await teamRequest({ action: 'team_delete', memberId });
}
