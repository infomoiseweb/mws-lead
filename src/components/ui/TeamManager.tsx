import React, { useEffect, useMemo, useState } from 'react';
import { UserPlus, Pencil, Trash2, KeyRound, Loader2, Users, Filter, Wand2, Copy, Check } from 'lucide-react';
import Modal from '@components/ui/Modal';
import ConfirmModal from '@components/ui/ConfirmModal';
import { getTeamMembers, createTeamMember, updateTeamMember, setTeamMemberPassword, deleteTeamMember } from '@api/team';
import { buildLeadFilterOptions, groupFilterValues, leadMatchesMemberFilter } from '@lib/teamAccess';
import type { Client, ClientMember, ClientMemberPermissions, MemberLeadFilter } from '../../types';

// Gestione del team dell'account (es. commerciali): la fa il titolare, non l'admin.
// Il titolare decide quali lead vede ogni membro e cosa può fare.

const PERMISSIONS: { key: keyof ClientMemberPermissions; label: string; hint: string }[] = [
    { key: 'can_add_leads', label: 'Aggiungere nuove lead', hint: 'Pulsante "Aggiungi Lead" e lavori nello storico' },
    { key: 'can_edit_leads', label: 'Modificare i dati delle lead', hint: 'Nome, telefono, servizio… (stato e note si possono sempre gestire)' },
    { key: 'can_delete_leads', label: 'Eliminare lead', hint: 'Irreversibile' },
    { key: 'can_manage_quotes', label: 'Preventivi', hint: 'Vedere e creare i preventivi delle sue lead' },
    { key: 'can_view_calendar', label: 'Calendario', hint: 'Vedere il calendario con gli appuntamenti delle sue lead' },
    { key: 'can_view_stats', label: 'Panoramica e statistiche', hint: 'Panoramica, Live e Analisi dati calcolate solo sulle sue lead' },
];

const EMPTY_PERMISSIONS: ClientMemberPermissions = {
    can_add_leads: false,
    can_edit_leads: false,
    can_delete_leads: false,
    can_manage_quotes: false,
    can_view_calendar: false,
    can_view_stats: false,
};

interface FormState {
    name: string;
    email: string;
    password: string;
    restrictLeads: boolean;
    filterField: string;
    filterLabel: string;
    filterValues: string[];
    permissions: ClientMemberPermissions;
}

// Password consigliata: 14 caratteri casuali (crypto), senza caratteri ambigui (0/O, 1/l/I),
// con almeno una maiuscola, una minuscola, un numero e un simbolo
function generatePassword(length = 14): string {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%&*?'];
    const all = sets.join('');
    const rand = (max: number) => {
        const buf = new Uint32Array(1);
        crypto.getRandomValues(buf);
        return buf[0] % max;
    };
    const chars = sets.map(set => set[rand(set.length)]);
    while (chars.length < length) chars.push(all[rand(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) {
        const j = rand(i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}

// Campo password con "Genera" (password consigliata) e "Copia" (da mandare al membro)
const PasswordField: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        if (!value) return;
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            alert('Copia non riuscita: seleziona la password e copiala a mano.');
        }
    };
    return (
        <div className="space-y-2">
            <input value={value} onChange={e => onChange(e.target.value)} className={`${inputClass} font-mono`} type="text" autoComplete="new-password" placeholder="Almeno 8 caratteri" />
            <div className="flex gap-2">
                <button type="button" onClick={() => onChange(generatePassword())} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 hover:border-primary-500 hover:text-primary-600">
                    <Wand2 size={13} /> Genera password
                </button>
                <button type="button" onClick={copy} disabled={!value} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 hover:border-primary-500 hover:text-primary-600 disabled:opacity-50">
                    {copied ? <><Check size={13} className="text-green-500" /> Copiata</> : <><Copy size={13} /> Copia</>}
                </button>
            </div>
        </div>
    );
};

const inputClass = 'w-full px-3 py-2 bg-slate-100 dark:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary-500';

const TeamManager: React.FC<{ client: Client }> = ({ client }) => {
    const [members, setMembers] = useState<ClientMember[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    const [editing, setEditing] = useState<ClientMember | null>(null);
    const [isFormOpen, setIsFormOpen] = useState(false);
    const [form, setForm] = useState<FormState | null>(null);
    const [formError, setFormError] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    const [passwordFor, setPasswordFor] = useState<ClientMember | null>(null);
    const [newPassword, setNewPassword] = useState('');
    const [passwordMsg, setPasswordMsg] = useState('');
    const [deleteTarget, setDeleteTarget] = useState<ClientMember | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    const filterOptions = useMemo(() => buildLeadFilterOptions(client.leads || []), [client.leads]);

    const load = async () => {
        setLoadError('');
        try {
            setMembers(await getTeamMembers(client.id));
        } catch (e: any) {
            setLoadError(/client_members/.test(e.message || '')
                ? 'La funzione Team non è ancora attiva sul database. Contatta l\'amministratore.'
                : e.message);
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => { load(); }, [client.id]);

    const openCreate = () => {
        setEditing(null);
        setForm({
            name: '', email: '', password: '',
            restrictLeads: true,
            filterField: filterOptions[0]?.field || '',
            filterLabel: filterOptions[0]?.label || '',
            filterValues: [],
            permissions: { ...EMPTY_PERMISSIONS },
        });
        setFormError('');
        setIsFormOpen(true);
    };

    const openEdit = (m: ClientMember) => {
        setEditing(m);
        const { can_add_leads, can_edit_leads, can_delete_leads, can_manage_quotes, can_view_calendar, can_view_stats } = m;
        setForm({
            name: m.name, email: m.email, password: '',
            restrictLeads: !!m.lead_filter,
            filterField: m.lead_filter?.field || filterOptions[0]?.field || '',
            filterLabel: m.lead_filter?.label || filterOptions[0]?.label || '',
            filterValues: m.lead_filter?.values || [],
            permissions: { can_add_leads, can_edit_leads, can_delete_leads, can_manage_quotes, can_view_calendar, can_view_stats },
        });
        setFormError('');
        setIsFormOpen(true);
    };

    // Risposte della domanda scelta, raggruppate se quasi uguali (es. con/senza emoji):
    // quelle presenti nelle lead + quelle già salvate (anche se oggi nessuna lead le ha)
    const currentValueGroups = useMemo(() => {
        if (!form) return [];
        const option = filterOptions.find(o => o.field === form.filterField);
        const list = option ? [...option.values] : [];
        for (const v of form.filterValues) {
            if (!list.some(x => x.value === v)) list.push({ value: v, count: 0 });
        }
        return groupFilterValues(list);
    }, [form, filterOptions]);

    const buildFilter = (f: FormState): MemberLeadFilter | null =>
        f.restrictLeads ? { field: f.filterField, label: f.filterLabel, values: f.filterValues } : null;

    // Quante lead vede un membro con un certo filtro (sulle lead attuali dell'account)
    const countVisible = (filter: MemberLeadFilter | null) =>
        (client.leads || []).filter(l => leadMatchesMemberFilter(filter, l)).length;

    const previewCount = useMemo(() => (form ? countVisible(buildFilter(form)) : 0), [form, client.leads]);

    const handleSave = async () => {
        if (!form) return;
        setFormError('');
        if (!form.name.trim()) return setFormError('Inserisci il nome.');
        if (form.restrictLeads && (!form.filterField || form.filterValues.length === 0)) {
            return setFormError('Scegli almeno una risposta: il membro vedrà solo le lead con quelle risposte.');
        }
        if (!editing) {
            if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) return setFormError('Inserisci un\'email valida.');
            if (form.password.length < 8) return setFormError('La password deve avere almeno 8 caratteri.');
        }
        setIsSaving(true);
        try {
            if (editing) {
                const updated = await updateTeamMember(editing.id, {
                    name: form.name.trim(),
                    lead_filter: buildFilter(form),
                    ...form.permissions,
                });
                setMembers(prev => prev.map(m => m.id === updated.id ? updated : m));
            } else {
                const created = await createTeamMember({
                    name: form.name.trim(),
                    email: form.email.trim(),
                    password: form.password,
                    lead_filter: buildFilter(form),
                    permissions: form.permissions,
                });
                setMembers(prev => [...prev, created]);
            }
            setIsFormOpen(false);
        } catch (e: any) {
            setFormError(e.message);
        } finally {
            setIsSaving(false);
        }
    };

    const toggleActive = async (m: ClientMember) => {
        try {
            const updated = await updateTeamMember(m.id, { active: !m.active });
            setMembers(prev => prev.map(x => x.id === updated.id ? updated : x));
        } catch (e: any) {
            alert(e.message);
        }
    };

    const handlePassword = async () => {
        if (!passwordFor) return;
        if (newPassword.length < 8) return setPasswordMsg('La password deve avere almeno 8 caratteri.');
        try {
            await setTeamMemberPassword(passwordFor.id, newPassword);
            setPasswordFor(null);
            setNewPassword('');
            setPasswordMsg('');
        } catch (e: any) {
            setPasswordMsg(e.message);
        }
    };

    const handleDelete = async () => {
        if (!deleteTarget) return;
        setIsDeleting(true);
        try {
            await deleteTeamMember(deleteTarget.id);
            setMembers(prev => prev.filter(m => m.id !== deleteTarget.id));
            setDeleteTarget(null);
        } catch (e: any) {
            alert(e.message);
        } finally {
            setIsDeleting(false);
        }
    };

    const describeFilter = (f: MemberLeadFilter | null) =>
        !f ? 'Tutte le lead' : `${f.label}: ${groupFilterValues(f.values.map(v => ({ value: v, count: 1 }))).map(g => g.label).join(' · ')}`;

    if (isLoading) {
        return <div className="flex items-center text-sm text-slate-500"><Loader2 size={16} className="animate-spin mr-2" />Caricamento team…</div>;
    }

    return (
        <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-gray-300">
                Crea un accesso per chi lavora con te (es. un commerciale). Ogni membro entra con la sua email e password
                e vede solo le lead e le sezioni che decidi tu. Lo stato e le note delle sue lead può sempre gestirli,
                e nello storico compare il suo nome.
            </p>

            {loadError && <p className="text-sm text-red-500">{loadError}</p>}

            {!loadError && (
                <>
                    {members.length === 0 ? (
                        <div className="text-center py-6 border border-dashed border-slate-300 dark:border-slate-600 rounded-lg">
                            <Users className="mx-auto text-slate-400 mb-2" />
                            <p className="text-sm text-slate-500">Nessun membro nel team.</p>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {members.map(m => (
                                <div key={m.id} className={`p-4 rounded-lg border ${m.active ? 'border-slate-200 dark:border-slate-700' : 'border-slate-200 dark:border-slate-700 opacity-60'}`}>
                                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="font-semibold text-slate-900 dark:text-white">
                                                {m.name}
                                                {!m.active && <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700">Disattivato</span>}
                                            </p>
                                            <p className="text-xs text-slate-500 truncate">{m.email}</p>
                                            <p className="text-xs text-slate-600 dark:text-gray-300 mt-2 flex items-start gap-1">
                                                <Filter size={12} className="mt-0.5 flex-shrink-0" />
                                                <span className="break-words">{describeFilter(m.lead_filter)}</span>
                                            </p>
                                            <p className="text-xs font-semibold text-primary-600 dark:text-primary-400 mt-1">
                                                Vede {countVisible(m.lead_filter)} lead su {(client.leads || []).length}
                                            </p>
                                            <div className="flex flex-wrap gap-1 mt-2">
                                                {PERMISSIONS.filter(p => m[p.key]).map(p => (
                                                    <span key={p.key} className="text-xs px-2 py-0.5 rounded-full bg-primary-100 text-primary-700 dark:bg-primary-900/40 dark:text-primary-300">{p.label}</span>
                                                ))}
                                                {PERMISSIONS.every(p => !m[p.key]) && (
                                                    <span className="text-xs text-slate-500">Solo gestione stato e note</span>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1 flex-shrink-0">
                                            <button onClick={() => toggleActive(m)} className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 hover:border-slate-400">
                                                {m.active ? 'Disattiva' : 'Riattiva'}
                                            </button>
                                            <button onClick={() => openEdit(m)} title="Modifica" className="p-2 text-slate-500 hover:text-primary-500"><Pencil size={16} /></button>
                                            <button onClick={() => { setPasswordFor(m); setNewPassword(''); setPasswordMsg(''); }} title="Nuova password" className="p-2 text-slate-500 hover:text-primary-500"><KeyRound size={16} /></button>
                                            <button onClick={() => setDeleteTarget(m)} title="Elimina" className="p-2 text-slate-500 hover:text-red-500"><Trash2 size={16} /></button>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="text-right">
                        <button onClick={openCreate} className="inline-flex items-center bg-primary-600 text-white px-4 py-2 rounded-lg shadow hover:bg-primary-700 text-sm font-semibold">
                            <UserPlus size={16} className="mr-2" /> Aggiungi membro
                        </button>
                    </div>
                </>
            )}

            {/* Crea / modifica membro */}
            <Modal
                isOpen={isFormOpen && !!form}
                onClose={() => setIsFormOpen(false)}
                title={editing ? `Modifica ${editing.name}` : 'Nuovo membro del team'}
                size="large"
                footer={
                    <div className="flex justify-end gap-2">
                        <button onClick={() => setIsFormOpen(false)} className="px-4 py-2 text-sm rounded-lg bg-slate-200 dark:bg-slate-600">Annulla</button>
                        <button onClick={handleSave} disabled={isSaving} className="px-4 py-2 text-sm rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 flex items-center">
                            {isSaving && <Loader2 size={14} className="animate-spin mr-2" />}
                            {editing ? 'Salva modifiche' : 'Crea accesso'}
                        </button>
                    </div>
                }
            >
                {form && (
                    <div className="space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div>
                                <label className="block text-sm font-medium mb-1">Nome</label>
                                <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inputClass} placeholder="Es. Marco Rossi" />
                            </div>
                            <div>
                                <label className="block text-sm font-medium mb-1">Email di accesso</label>
                                <input value={form.email} disabled={!!editing} onChange={e => setForm({ ...form, email: e.target.value })} className={`${inputClass} disabled:opacity-60`} type="email" />
                            </div>
                            {!editing && (
                                <div>
                                    <label className="block text-sm font-medium mb-1">Password (min. 8 caratteri)</label>
                                    <PasswordField value={form.password} onChange={v => setForm({ ...form, password: v })} />
                                </div>
                            )}
                        </div>

                        <div>
                            <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-2">Quali lead può vedere</h4>
                            <div className="flex flex-wrap gap-4 mb-3 text-sm">
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input type="radio" checked={!form.restrictLeads} onChange={() => setForm({ ...form, restrictLeads: false })} />
                                    Tutte le lead
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input type="radio" checked={form.restrictLeads} onChange={() => setForm({ ...form, restrictLeads: true })} />
                                    Solo alcune, in base a una risposta del modulo
                                </label>
                            </div>
                            <p className="text-sm font-semibold text-primary-600 dark:text-primary-400 mb-3">
                                Con questa scelta vedrà {previewCount} lead su {(client.leads || []).length}
                            </p>
                            {form.restrictLeads && (
                                filterOptions.length === 0 && form.filterValues.length === 0 ? (
                                    <p className="text-sm text-slate-500">Non ci sono ancora lead da cui leggere le risposte.</p>
                                ) : (
                                    <div className="space-y-3">
                                        <label className="block text-sm font-medium">1. Scegli la domanda del modulo</label>
                                        <select
                                            value={form.filterField}
                                            onChange={e => {
                                                const opt = filterOptions.find(o => o.field === e.target.value);
                                                setForm({ ...form, filterField: e.target.value, filterLabel: opt?.label || e.target.value, filterValues: [] });
                                            }}
                                            className={inputClass}
                                        >
                                            {!filterOptions.some(o => o.field === form.filterField) && form.filterField && (
                                                <option value={form.filterField}>{form.filterLabel}</option>
                                            )}
                                            {filterOptions.map(o => <option key={o.field} value={o.field}>{o.label} ({o.leadCount} lead)</option>)}
                                        </select>
                                        <label className="block text-sm font-medium pt-1">2. Spunta le risposte che può vedere</label>
                                        <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-md divide-y divide-slate-100 dark:divide-slate-700">
                                            {currentValueGroups.map(group => {
                                                // Una riga per gruppo: spuntarla salva tutte le varianti (con/senza emoji…)
                                                const checked = group.values.every(v => form.filterValues.includes(v));
                                                return (
                                                    <label key={group.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/50">
                                                        <span className="flex items-center gap-2 min-w-0">
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={e => setForm({
                                                                    ...form,
                                                                    filterValues: e.target.checked
                                                                        ? [...new Set([...form.filterValues, ...group.values])]
                                                                        : form.filterValues.filter(v => !group.values.includes(v)),
                                                                })}
                                                            />
                                                            <span className="break-words">
                                                                {group.label}
                                                                {group.values.length > 1 && (
                                                                    <span className="block text-xs text-slate-500">include {group.values.length} varianti della stessa risposta</span>
                                                                )}
                                                            </span>
                                                        </span>
                                                        <span className="text-xs text-slate-500 flex-shrink-0">{group.count} lead</span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                        <p className="text-xs text-slate-500">
                                            Le lead che non hanno una delle risposte selezionate restano visibili solo a te.
                                        </p>
                                    </div>
                                )
                            )}
                        </div>

                        <div>
                            <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-2">Cosa può fare</h4>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {PERMISSIONS.map(p => {
                                    const blocked = p.key === 'can_delete_leads' && !client.can_delete_leads;
                                    return (
                                        <label key={p.key} className={`flex items-start gap-3 p-3 rounded-lg border border-slate-200 dark:border-slate-700 ${blocked ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/50'}`}>
                                            <input
                                                type="checkbox"
                                                className="mt-1"
                                                disabled={blocked}
                                                checked={form.permissions[p.key] && !blocked}
                                                onChange={e => setForm({ ...form, permissions: { ...form.permissions, [p.key]: e.target.checked } })}
                                            />
                                            <span>
                                                <span className="block text-sm font-medium">{p.label}</span>
                                                <span className="block text-xs text-slate-500">{blocked ? 'Non attivo sul tuo account' : p.hint}</span>
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                            <p className="text-xs text-slate-500 mt-2">
                                Spese pubblicitarie, integrazioni, mail marketing, rate, social e impostazioni dell'account restano visibili solo a te.
                            </p>
                        </div>

                        {formError && <p className="text-sm text-red-500">{formError}</p>}
                    </div>
                )}
            </Modal>

            {/* Nuova password */}
            <Modal
                isOpen={!!passwordFor}
                onClose={() => setPasswordFor(null)}
                title={`Nuova password per ${passwordFor?.name || ''}`}
                footer={
                    <div className="flex justify-end gap-2">
                        <button onClick={() => setPasswordFor(null)} className="px-4 py-2 text-sm rounded-lg bg-slate-200 dark:bg-slate-600">Annulla</button>
                        <button onClick={handlePassword} className="px-4 py-2 text-sm rounded-lg bg-primary-600 text-white hover:bg-primary-700">Imposta password</button>
                    </div>
                }
            >
                <div className="space-y-2">
                    <PasswordField value={newPassword} onChange={setNewPassword} />
                    <p className="text-xs text-slate-500">Copia la password prima di confermare e mandala a {passwordFor?.name || 'il membro'}.</p>
                    {passwordMsg && <p className="text-sm text-red-500">{passwordMsg}</p>}
                </div>
            </Modal>

            <ConfirmModal
                isOpen={!!deleteTarget}
                title="Elimina membro del team"
                message={`Eliminare l'accesso di ${deleteTarget?.name || ''}? Non potrà più entrare. Le lead e lo storico restano.`}
                confirmLabel="Elimina"
                onConfirm={handleDelete}
                onCancel={() => setDeleteTarget(null)}
                loading={isDeleting}
            />
        </div>
    );
};

export default TeamManager;
