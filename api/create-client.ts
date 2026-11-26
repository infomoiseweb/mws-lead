import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

const supabaseAdmin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    if (!process.env.VITE_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(500).json({ error: 'Variabili d\'ambiente mancanti su Vercel' });
    }

    // Verifica JWT admin
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    const jwt = authHeader.replace('Bearer ', '');
    const { data: { user: requester }, error: authError } = await supabaseAdmin.auth.getUser(jwt);
    if (authError || !requester) {
        return res.status(401).json({ error: 'Token non valido' });
    }

    // Gestione team del cliente (es. commerciali): la fa il titolare dell'account
    if (typeof req.body?.action === 'string' && req.body.action.startsWith('team_')) {
        return handleTeamAction(req, res, requester.id);
    }

    const { data: profile } = await supabaseAdmin
        .from('users')
        .select('role')
        .eq('id', requester.id)
        .single();

    if (profile?.role !== 'admin') {
        return res.status(403).json({ error: 'Solo gli admin possono creare clienti' });
    }

    const { name, username, email, password, services, quote_webhook_url } = req.body;

    if (!name || !email || !password || !services) {
        return res.status(400).json({ error: 'name, email, password e services sono obbligatori' });
    }

    // Crea utente in Supabase Auth
    const { data: authData, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { username: username || email, role: 'client' },
    });

    if (createError) {
        return res.status(400).json({ error: createError.message });
    }

    const userId = authData.user.id;

    await supabaseAdmin
        .from('users')
        .update({ username: username || email, role: 'client', status: 'active' })
        .eq('id', userId);

    const servicesWithIds = services.map((s: any) => ({
        ...s,
        id: `service_${Date.now()}_${Math.random()}`,
        fields: s.fields.map((f: any) => ({ ...f, id: `field_${Date.now()}_${Math.random()}` })),
    }));

    const { data: newClient, error: clientError } = await supabaseAdmin
        .from('clients')
        .insert({ name, user_id: userId, services: servicesWithIds, quote_webhook_url: quote_webhook_url || null })
        .select()
        .single();

    if (clientError) {
        await supabaseAdmin.auth.admin.deleteUser(userId);
        return res.status(500).json({ error: clientError.message });
    }

    return res.status(201).json({
        success: true,
        client: { ...newClient, leads: [], adSpends: [], services: servicesWithIds }
    });
}

// ─── Team del cliente ────────────────────────────────────────────────────────
// team_create:   crea l'utente di login del membro e la riga in client_members
// team_password: imposta una nuova password per un membro
// team_delete:   elimina il membro e il suo utente di login
// I permessi (cosa vede/fa) li aggiorna il titolare direttamente via RLS.

const TEAM_PERMISSION_KEYS = [
    'can_add_leads', 'can_edit_leads', 'can_delete_leads',
    'can_manage_quotes', 'can_view_calendar', 'can_view_stats',
] as const;

async function handleTeamAction(req: VercelRequest, res: VercelResponse, requesterId: string) {
    const { action } = req.body;

    // Il richiedente deve essere il titolare di un account cliente (non un membro del team)
    const { data: ownClient } = await supabaseAdmin
        .from('clients')
        .select('id')
        .eq('user_id', requesterId)
        .maybeSingle();
    if (!ownClient) {
        return res.status(403).json({ error: 'Solo il titolare dell\'account può gestire il team' });
    }

    if (action === 'team_create') {
        const name = String(req.body.name || '').trim();
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');
        if (!name || !email || !password) {
            return res.status(400).json({ error: 'Nome, email e password sono obbligatori' });
        }
        if (password.length < 8) {
            return res.status(400).json({ error: 'La password deve avere almeno 8 caratteri' });
        }

        const { data: authData, error: createError } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { username: name, role: 'client' },
        });
        if (createError || !authData?.user) {
            const msg = createError?.message || 'Errore creazione utente';
            const friendly = /already|registered|exists/i.test(msg) ? 'Esiste già un account con questa email' : msg;
            return res.status(400).json({ error: friendly });
        }
        const userId = authData.user.id;

        await supabaseAdmin
            .from('users')
            .update({ username: name, role: 'client', status: 'active' })
            .eq('id', userId);

        const permissions: Record<string, boolean> = {};
        for (const key of TEAM_PERMISSION_KEYS) permissions[key] = !!req.body.permissions?.[key];

        const leadFilter = sanitizeLeadFilter(req.body.lead_filter);

        const { data: member, error: memberError } = await supabaseAdmin
            .from('client_members')
            .insert({
                client_id: ownClient.id,
                user_id: userId,
                name,
                email,
                active: true,
                lead_filter: leadFilter,
                ...permissions,
            })
            .select()
            .single();

        if (memberError) {
            await supabaseAdmin.auth.admin.deleteUser(userId);
            return res.status(500).json({ error: memberError.message });
        }
        return res.status(201).json({ member });
    }

    // Le altre azioni lavorano su un membro esistente del proprio account
    const memberId = String(req.body.memberId || '');
    const { data: member } = await supabaseAdmin
        .from('client_members')
        .select('id, user_id, client_id')
        .eq('id', memberId)
        .maybeSingle();
    if (!member || member.client_id !== ownClient.id) {
        return res.status(404).json({ error: 'Membro del team non trovato' });
    }

    if (action === 'team_password') {
        const password = String(req.body.password || '');
        if (password.length < 8) {
            return res.status(400).json({ error: 'La password deve avere almeno 8 caratteri' });
        }
        const { error } = await supabaseAdmin.auth.admin.updateUserById(member.user_id, { password });
        if (error) return res.status(400).json({ error: error.message });
        return res.status(200).json({ success: true });
    }

    if (action === 'team_delete') {
        // Elimina prima il profilo (cascade su client_members), poi l'utente di login
        await supabaseAdmin.from('client_members').delete().eq('id', member.id);
        await supabaseAdmin.from('users').delete().eq('id', member.user_id);
        const { error } = await supabaseAdmin.auth.admin.deleteUser(member.user_id);
        if (error && !/not found/i.test(error.message)) {
            return res.status(500).json({ error: error.message });
        }
        return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: 'Azione team non valida' });
}

function sanitizeLeadFilter(raw: any): { field: string; label: string; values: string[] } | null {
    if (!raw || typeof raw !== 'object') return null;
    const field = String(raw.field || '').trim();
    const values = Array.isArray(raw.values)
        ? raw.values.map((v: any) => String(v).trim()).filter(Boolean).slice(0, 100)
        : [];
    if (!field || values.length === 0) return null;
    return { field, label: String(raw.label || field).slice(0, 200), values };
}
