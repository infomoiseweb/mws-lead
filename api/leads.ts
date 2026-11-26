import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import Busboy from 'busboy';

// Disabilita il body parser di Vercel per gestirlo manualmente
export const config = {
    api: { bodyParser: false },
};

const supabaseAdmin = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Parsa multipart/form-data e restituisce i campi come oggetto
function parseMultipart(req: VercelRequest): Promise<Record<string, string>> {
    return new Promise((resolve, reject) => {
        const fields: Record<string, string> = {};
        const bb = Busboy({ headers: req.headers });
        bb.on('field', (name, value) => { fields[name] = value; });
        bb.on('finish', () => resolve(fields));
        bb.on('error', reject);
        req.pipe(bb);
    });
}

// Parsa il body in base al Content-Type
async function parseBody(req: VercelRequest): Promise<Record<string, string>> {
    const contentType = req.headers['content-type'] || '';

    if (contentType.includes('multipart/form-data')) {
        return parseMultipart(req);
    }

    if (contentType.includes('application/x-www-form-urlencoded')) {
        return parseMultipart(req); // busboy gestisce anche urlencoded
    }

    // JSON — Vercel lo parsa già automaticamente quando bodyParser è abilitato
    // ma con bodyParser: false dobbiamo leggerlo manualmente
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            try { resolve(JSON.parse(raw || '{}')); }
            catch { reject(new Error('JSON non valido nel body')); }
        });
        req.on('error', reject);
    });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') return res.status(204).end();

    // DELETE → elimina una lead (verifica can_delete_leads)
    if (req.method === 'DELETE') {
        const authHeader = req.headers.authorization;
        const token = authHeader?.replace('Bearer ', '').trim();
        if (!token) return res.status(401).json({ error: 'Token mancante' });

        const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
        if (authError || !user) return res.status(401).json({ error: 'Non autorizzato' });

        const leadId = req.query.lead_id as string;
        if (!leadId) return res.status(400).json({ error: 'lead_id mancante' });

        // Verifica che la lead esista e recupera il client
        const { data: lead } = await supabaseAdmin.from('leads').select('id, client_id, service, data').eq('id', leadId).single();
        if (!lead) return res.status(404).json({ error: 'Lead non trovata' });

        // Verifica che il cliente abbia can_delete_leads oppure sia admin
        const { data: clientRow } = await supabaseAdmin.from('clients').select('can_delete_leads, user_id').eq('id', lead.client_id).single();
        const isOwner = clientRow?.user_id === user.id;
        const isAdmin = (user.user_metadata?.role === 'admin') || (user.app_metadata?.role === 'admin');

        // Membro del team: serve il permesso del titolare, il proprio permesso e la lead nel suo filtro
        let isAllowedMember = false;
        if (!isAdmin && !isOwner && clientRow?.can_delete_leads) {
            const { data: member } = await supabaseAdmin
                .from('client_members')
                .select('active, can_delete_leads, lead_filter')
                .eq('user_id', user.id)
                .eq('client_id', lead.client_id)
                .maybeSingle();
            isAllowedMember = !!member?.active && !!member.can_delete_leads && memberLeadVisible(member.lead_filter, lead);
        }

        if (!isAdmin && !isAllowedMember && (!isOwner || !clientRow?.can_delete_leads)) {
            return res.status(403).json({ error: 'Non hai il permesso di eliminare questa lead' });
        }

        // Elimina record correlati prima (notes, appointments)
        await supabaseAdmin.from('notes').delete().eq('lead_id', leadId);
        await supabaseAdmin.from('appointments').delete().eq('lead_id', leadId);
        const { error: delError } = await supabaseAdmin.from('leads').delete().eq('id', leadId);
        if (delError) return res.status(500).json({ error: delError.message });

        return res.status(200).json({ success: true });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST.' });

    let body: Record<string, string>;
    try {
        body = await parseBody(req);
    } catch (e: any) {
        return res.status(400).json({ error: 'Impossibile leggere il body: ' + e.message });
    }

    // API token: prima dall'header, poi dal body
    const authHeader = req.headers.authorization;
    const tokenFromHeader = authHeader?.startsWith('Bearer ') ? authHeader.replace('Bearer ', '').trim() : null;
    const apiToken = tokenFromHeader || body.api_token || null;

    if (!apiToken) {
        return res.status(401).json({
            error: 'api_token mancante. Passalo come header "Authorization: Bearer <token>" o come campo "api_token".'
        });
    }

    const { data: clientRecord, error: clientError } = await supabaseAdmin
        .from('clients')
        .select('id, name, services')
        .eq('api_token', apiToken)
        .single();

    if (clientError || !clientRecord) {
        return res.status(401).json({ error: 'api_token non valido o cliente non trovato.' });
    }

    // Normalizza tutte le chiavi in minuscolo (es. "Nome" → "nome")
    const normalizedBody: Record<string, string> = {};
    for (const [key, value] of Object.entries(body)) {
        normalizedBody[key.toLowerCase()] = value;
    }

    // Rimuovi i campi riservati, tutto il resto va in lead.data
    const { service: serviceFromBody, api_token: _token, ...leadData } = normalizedBody;

    if (!leadData || Object.keys(leadData).length === 0) {
        return res.status(400).json({ error: 'Nessun dato lead nel body.' });
    }

    // Auto-match servizio: se non passato nel body, cerca il servizio i cui campi
    // corrispondono meglio alle chiavi presenti nel payload
    let resolvedService: string | null = serviceFromBody || null;
    if (!resolvedService) {
        const services: { name: string; fields: { name: string }[] }[] = clientRecord.services || [];
        const realServices = services.filter(s => s.name !== '__default_fields__');
        const leadKeys = new Set(Object.keys(leadData));
        let bestMatch = 0;
        for (const svc of realServices) {
            const matches = (svc.fields || []).filter(f => leadKeys.has(f.name)).length;
            if (matches > bestMatch) { bestMatch = matches; resolvedService = svc.name; }
        }
    }

    const { data: newLead, error: insertError } = await supabaseAdmin
        .from('leads')
        .insert({
            client_id: clientRecord.id,
            data: leadData,
            service: resolvedService,
            status: 'Nuovo',
        })
        .select()
        .single();

    if (insertError) {
        return res.status(500).json({ error: insertError.message });
    }

    return res.status(201).json({
        success: true,
        lead_id: newLead.id,
        message: `Lead salvata per "${clientRecord.name}".`
    });
}

// Stessa regola della funzione SQL public.member_lead_visible
function normalizeLeadKey(k: string): string {
    return String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function memberLeadVisible(
    filter: { field?: string; values?: string[] } | null,
    lead: { service?: string | null; data?: Record<string, unknown> | null }
): boolean {
    const values = (filter?.values || []).map(v => String(v).trim());
    if (!filter?.field || values.length === 0) return true;
    if (filter.field === '__service__') return values.includes(String(lead.service || '').trim());
    return Object.entries(lead.data || {}).some(([k, v]) =>
        normalizeLeadKey(k) === filter.field && v !== null && typeof v !== 'object' && values.includes(String(v).trim())
    );
}
