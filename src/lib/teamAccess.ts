import type { ClientMember, Lead, MemberLeadFilter } from '../types';

// Stessa normalizzazione della funzione SQL public.normalize_lead_key:
// "Identificare il servizio" e "identificare_il_servizio" → "identificareilservizio"
export function normalizeLeadKey(key: string): string {
    return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export const SERVICE_FILTER_FIELD = '__service__';

// La lead rientra nel filtro del membro? (stessa regola di public.member_lead_visible)
export function leadMatchesMemberFilter(filter: MemberLeadFilter | null | undefined, lead: Pick<Lead, 'service' | 'data'>): boolean {
    const values = (filter?.values || []).map(v => String(v).trim());
    if (!filter?.field || values.length === 0) return true;
    if (filter.field === SERVICE_FILTER_FIELD) return values.includes(String(lead.service || '').trim());
    return Object.entries(lead.data || {}).some(([k, v]) =>
        normalizeLeadKey(k) === filter.field && v !== null && typeof v !== 'object' && values.includes(String(v).trim())
    );
}

// Campi utilizzabili come filtro: colonna servizio + campi del modulo con pochi valori distinti.
// Le chiavi che differiscono solo per maiuscole/spazi/underscore vengono unite.
export interface LeadFilterFieldOption {
    field: string;
    label: string;
    values: { value: string; count: number }[];
}

export function buildLeadFilterOptions(leads: Pick<Lead, 'service' | 'data'>[], maxValues = 40): LeadFilterFieldOption[] {
    const byField = new Map<string, { labels: Map<string, number>; values: Map<string, number> }>();

    const add = (field: string, label: string, value: string) => {
        if (!byField.has(field)) byField.set(field, { labels: new Map(), values: new Map() });
        const entry = byField.get(field)!;
        entry.labels.set(label, (entry.labels.get(label) || 0) + 1);
        entry.values.set(value, (entry.values.get(value) || 0) + 1);
    };

    for (const lead of leads) {
        const service = String(lead.service || '').trim();
        if (service) add(SERVICE_FILTER_FIELD, 'Servizio', service);
        for (const [k, v] of Object.entries(lead.data || {})) {
            if (v === null || typeof v === 'object' || k.startsWith('_')) continue;
            const value = String(v).trim();
            if (!value || value.length > 120) continue;
            const field = normalizeLeadKey(k);
            if (!field) continue;
            add(field, k, value);
        }
    }

    const options: LeadFilterFieldOption[] = [];
    for (const [field, { labels, values }] of byField) {
        if (values.size < 2 || values.size > maxValues) continue;
        // Etichetta più frequente tra le varianti del nome del campo
        const label = [...labels.entries()].sort((a, b) => b[1] - a[1])[0][0];
        options.push({
            field,
            label: field === SERVICE_FILTER_FIELD ? 'Servizio' : label,
            values: [...values.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count),
        });
    }
    return options.sort((a, b) => (a.field === SERVICE_FILTER_FIELD ? -1 : b.field === SERVICE_FILTER_FIELD ? 1 : a.label.localeCompare(b.label)));
}

// Sezioni dell'app accessibili a un membro del team (null = titolare/admin: tutto)
export type TeamSection = 'overview' | 'leads' | 'calendar' | 'quotes' | 'live' | 'analytics' | 'settings' | 'notifications' | 'terms' | 'chat';

export function memberCanAccessSection(member: ClientMember | null | undefined, section: string): boolean {
    if (!member) return true;
    switch (section) {
        case 'dashboard':
        case 'leads':
        case 'settings':
        case 'notifications':
        case 'terms':
        case 'chat':
            return true;
        case 'calendar':
            return member.can_view_calendar;
        case 'quotes':
            return member.can_manage_quotes;
        case 'overview':
        case 'live':
        case 'analytics':
            return member.can_view_stats;
        default:
            return false; // spese, integrazioni, mail marketing, rate, social, revenue
    }
}
