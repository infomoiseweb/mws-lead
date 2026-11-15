// I form dei clienti chiamano il campo in modi diversi ("email", "Email", "mail", "e-mail"...).
// Stessa logica di findLeadEmail lato server (api/_lib/mailRender.ts): prima una chiave che
// contiene "mail" con un valore valido, poi qualsiasi valore che contenga un'email.
// Dal valore si estrae solo l'indirizzo: "mailto:mario@libero.it" o " Mario@Libero.it " → "mario@libero.it"
// (Resend rifiuta l'intero batch se un indirizzo non è nel formato standard).
const EMAIL_EXTRACT_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

export function extractEmail(value: unknown): string {
    const match = String(value ?? '').replace(/^\s*mailto:/i, '').match(EMAIL_EXTRACT_REGEX);
    return match ? match[0].replace(/^\.+|\.+$/g, '').toLowerCase() : '';
}

export function findLeadEmail(data: Record<string, unknown> | null | undefined): string {
    const entries = Object.entries(data || {}).map(([k, v]) => [k, extractEmail(v)] as const);
    const byKey = entries.find(([key, email]) => /mail/i.test(key) && email);
    if (byKey) return byKey[1];
    return entries.find(([, email]) => email)?.[1] || '';
}

// Telefono: "telefono", "Telefono", "phone", "numero_di_telefono", "cellulare", "whatsapp"...
// Il valore deve contenere almeno 6 cifre per escludere risposte non numeriche.
const PHONE_KEY_REGEX = /tel|phone|cell|whats/i;

export function findLeadPhone(data: Record<string, unknown> | null | undefined): string {
    const entries = Object.entries(data || {}).map(([k, v]) => [k, String(v ?? '').trim()] as const);
    return entries.find(([key, value]) => PHONE_KEY_REGEX.test(key) && (value.match(/\d/g) || []).length >= 6)?.[1] || '';
}

// Nome: ogni integrazione lo chiama diversamente ("nome" nei form Tilda, "nome_e_cognome" nei
// moduli Facebook, "full_name"...). Il campo "nome" ha la precedenza, così le lead esistenti
// mostrano esattamente lo stesso valore di prima.
const NAME_EXACT_KEYS = ['nome', 'name', 'nome_e_cognome', 'nome_cognome', 'nome_completo', 'full_name', 'fullname'];
// Campi che contengono "nome"/"name" ma non sono il nome della persona
const NAME_EXCLUDED_KEY_REGEX = /utente|user|instagram|azienda|company|attivit|sito|web|brand|campaign|campagna|adset|ad_name|form/i;

export function findLeadName(data: Record<string, unknown> | null | undefined): string {
    const entries = Object.entries(data || {}).map(([k, v]) => [k, String(v ?? '').trim()] as const);
    const get = (key: string) => entries.find(([k, v]) => k.toLowerCase() === key && v)?.[1] || '';
    for (const key of NAME_EXACT_KEYS) {
        const value = get(key);
        if (value) return value;
    }
    const first = get('first_name') || get('nome_proprio');
    const last = get('last_name') || get('cognome');
    if (first || last) return [first, last].filter(Boolean).join(' ');
    return entries.find(([k, v]) => /nome|name/i.test(k) && !NAME_EXCLUDED_KEY_REGEX.test(k) && v)?.[1] || '';
}
