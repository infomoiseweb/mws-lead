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
    leadCount: number; // quante lead hanno una risposta a questa domanda
}

// Risposte quasi uguali (es. con/senza emoji, "?" iniziale, spazi) → stessa chiave
export function normalizeLeadValue(value: string): string {
    return String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export interface LeadFilterValueGroup {
    key: string;
    label: string;      // variante più frequente
    values: string[];   // tutte le varianti esatte (quelle salvate nel filtro)
    count: number;
}

export function groupFilterValues(values: { value: string; count: number }[]): LeadFilterValueGroup[] {
    const groups = new Map<string, LeadFilterValueGroup & { best: number }>();
    for (const { value, count } of values) {
        const key = normalizeLeadValue(value) || value;
        const g = groups.get(key);
        if (!g) {
            groups.set(key, { key, label: value, values: [value], count, best: count });
        } else {
            if (!g.values.includes(value)) g.values.push(value);
            g.count += count;
            if (count > g.best) { g.best = count; g.label = value; }
        }
    }
    return [...groups.values()].map(({ best, ...g }) => g).sort((a, b) => b.count - a.count);
}

export function buildLeadFilterOptions(leads: Pick<Lead, 'service' | 'data'>[], maxValues = 40): LeadFilterFieldOption[] {
    const byField = new Map<string, { labels: Map<string, number>; values: Map<string, number>; leads: number }>();

    const add = (field: string, label: string, value: string) => {
        if (!byField.has(field)) byField.set(field, { labels: new Map(), values: new Map(), leads: 0 });
        const entry = byField.get(field)!;
        entry.labels.set(label, (entry.labels.get(label) || 0) + 1);
        entry.values.set(value, (entry.values.get(value) || 0) + 1);
        entry.leads++;
    };

    for (const lead of leads) {
        const service = String(lead.service || '').trim();
        if (service) add(SERVICE_FILTER_FIELD, 'Servizio', service);
        const seen = new Set<string>(); // una lead conta una volta per domanda
        for (const [k, v] of Object.entries(lead.data || {})) {
            if (v === null || typeof v === 'object' || k.startsWith('_')) continue;
            const value = String(v).trim();
            if (!value || value.length > 120) continue;
            const field = normalizeLeadKey(k);
            if (!field || seen.has(field)) continue;
            seen.add(field);
            add(field, k, value);
        }
    }

    const options: LeadFilterFieldOption[] = [];
    for (const [field, { labels, values, leads: leadCount }] of byField) {
        if (values.size < 2 || values.size > maxValues) continue;
        // Etichetta leggibile: preferisce la variante scritta "a parole" (es. "Identificare il servizio"
        // invece di "identificare_il_servizio"), altrimenti la più frequente resa leggibile
        const sorted = [...labels.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
        const readable = sorted.find(l => /\s/.test(l) && !/_/.test(l));
        const fallback = sorted[0].replace(/_+/g, ' ').trim();
        const label = readable || fallback.charAt(0).toUpperCase() + fallback.slice(1);
        options.push({
            field,
            label: field === SERVICE_FILTER_FIELD ? 'Servizio (assegnato alla lead)' : label,
            values: [...values.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count),
            leadCount,
        });
    }
    // In cima le domande del modulo che parlano di "servizio", poi le più compilate; la colonna Servizio in fondo
    const rank = (o: LeadFilterFieldOption) => (o.field === SERVICE_FILTER_FIELD ? 2 : /servizi/i.test(o.label) ? 0 : 1);
    return options.sort((a, b) => rank(a) - rank(b) || b.leadCount - a.leadCount || a.label.localeCompare(b.label));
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
