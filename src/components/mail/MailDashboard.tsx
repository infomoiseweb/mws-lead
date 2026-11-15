import React, { useEffect, useMemo, useState } from 'react';
import {
    Chart as ChartJS, CategoryScale, LinearScale, BarElement, Tooltip, Legend, ChartOptions,
} from 'chart.js';
import { Bar } from 'react-chartjs-2';
import { Loader2, CheckCircle2, AlertTriangle, XCircle, Lightbulb, Info, ArrowUpDown } from 'lucide-react';
import * as ApiService from '@api';
import type { MailCampaign, MailTemplate } from '../../types';
import { useTheme } from '@contexts/ThemeContext';
import DateRangeFilter from '@components/ui/DateRangeFilter';
import RefreshButton from '@components/ui/RefreshButton';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, Legend);

// ─── Benchmark (skill "emails", references/copy-guidelines.md → Metrics to Track) ──
const BENCHMARK = {
    openMin: 0.20, openMax: 0.40,       // tasso di apertura 20-40%
    clickMin: 0.02, clickMax: 0.05,     // tasso di click 2-5%
    unsubMax: 0.005,                    // disiscrizioni sotto lo 0,5%
    failMax: 0.02,                      // mail non consegnate sotto il 2%
    subjectMin: 40, subjectMax: 60,     // oggetto ideale 40-60 caratteri
};

// Palette validata con lo script della skill dataviz (categorica 2 slot, light + dark: tutti i check PASS)
const SERIES = {
    light: { opens: '#2a78d6', clicks: '#eb6834', surface: '#fcfcfb', grid: '#e5e4df', ink: '#52514e' },
    dark: { opens: '#3987e5', clicks: '#d95926', surface: '#1a1a19', grid: '#383835', ink: '#c3c2b7' },
};
// Rampa sequenziale a un solo colore (blu) per la heatmap: chiaro → scuro = poche → tante aperture
const HEAT_RAMP = {
    light: ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95'],
    dark: ['#104281', '#1c5cab', '#2a78d6', '#3987e5', '#6da7ec', '#9ec5f4'],
};

const DAYS = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
const pct = (v: number | null, digits = 1) => v === null ? '—' : `${(v * 100).toFixed(digits).replace('.', ',')}%`;
const ratio = (a: number, b: number) => b > 0 ? a / b : null;
// Un click implica che la mail è stata aperta anche se il pixel di apertura è stato bloccato
// dal programma di posta: senza questa regola i click possono superare le aperture
const wasOpened = (r: { opened_at: string | null; clicked_at: string | null }) => !!(r.opened_at || r.clicked_at);

type Level = 'good' | 'warning' | 'critical' | 'neutral';

const LEVEL_UI: Record<Level, { icon: React.ReactNode; cls: string }> = {
    good: { icon: <CheckCircle2 size={12} />, cls: 'text-emerald-700 dark:text-emerald-400' },
    warning: { icon: <AlertTriangle size={12} />, cls: 'text-amber-700 dark:text-amber-400' },
    critical: { icon: <XCircle size={12} />, cls: 'text-red-600 dark:text-red-400' },
    neutral: { icon: <Info size={12} />, cls: 'text-slate-500 dark:text-slate-400' },
};

// Valutazione rispetto a un intervallo di riferimento: sotto = attenzione, dentro = ok, sopra = ottimo
const rateLevel = (v: number | null, min: number, max: number): { level: Level; label: string } => {
    if (v === null) return { level: 'neutral', label: 'Nessun dato' };
    if (v < min * 0.5) return { level: 'critical', label: 'Molto sotto la media' };
    if (v < min) return { level: 'warning', label: 'Sotto la media' };
    if (v > max) return { level: 'good', label: 'Sopra la media' };
    return { level: 'good', label: 'Nella media' };
};
const ceilingLevel = (v: number | null, max: number): { level: Level; label: string } => {
    if (v === null) return { level: 'neutral', label: 'Nessun dato' };
    if (v <= max) return { level: 'good', label: 'Nella norma' };
    if (v <= max * 2) return { level: 'warning', label: 'Da tenere d\'occhio' };
    return { level: 'critical', label: 'Troppo alto' };
};

// ─── KPI tile ────────────────────────────────────────────────────────────────

const KpiTile: React.FC<{ label: string; value: string; sub?: string; status?: { level: Level; label: string }; benchmark?: string }> = ({ label, value, sub, status, benchmark }) => (
    <div className="bg-white/85 dark:bg-slate-800/85 rounded-2xl border border-slate-200/60 dark:border-slate-700/60 px-4 py-3.5">
        <p className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">{label}</p>
        <p className="text-2xl font-bold text-slate-800 dark:text-white mt-0.5">{value}</p>
        {sub && <p className="text-xs text-slate-500 dark:text-slate-400">{sub}</p>}
        {status && (
            <p className={`flex items-center gap-1 text-xs font-medium mt-1.5 ${LEVEL_UI[status.level].cls}`}>
                {LEVEL_UI[status.level].icon} {status.label}
            </p>
        )}
        {benchmark && <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">Riferimento: {benchmark}</p>}
    </div>
);

const Card: React.FC<{ title: string; subtitle?: string; children: React.ReactNode; className?: string }> = ({ title, subtitle, children, className = '' }) => (
    <div className={`bg-white/85 dark:bg-slate-800/85 rounded-2xl border border-slate-200/60 dark:border-slate-700/60 p-5 ${className}`}>
        <h3 className="text-sm font-bold text-slate-800 dark:text-white">{title}</h3>
        {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
        <div className="mt-4">{children}</div>
    </div>
);

// ─── Dashboard ───────────────────────────────────────────────────────────────

interface Props {
    clientId: string;
    campaigns: MailCampaign[];
    templates: MailTemplate[];
}

type SortKey = 'date' | 'sent' | 'open' | 'click';

const MailDashboard: React.FC<Props> = ({ clientId, campaigns, templates }) => {
    const { theme } = useTheme();
    const mode = theme === 'dark' ? 'dark' : 'light';
    const [data, setData] = useState<Awaited<ReturnType<typeof ApiService.getMailDashboardData>> | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
    const [dateRange, setDateRange] = useState<{ start: Date | null; end: Date | null }>({ start: null, end: null });
    const [sortKey, setSortKey] = useState<SortKey>('date');

    useEffect(() => {
        let mounted = true;
        ApiService.getMailDashboardData(clientId)
            .then(d => { if (mounted) { setData(d); setError(''); setLastUpdated(new Date()); } })
            .catch(e => { if (mounted) setError(e.message || 'Errore caricamento dati.'); })
            .finally(() => { if (mounted) { setIsLoading(false); setIsRefreshing(false); } });
        return () => { mounted = false; };
    }, [clientId, reloadKey]);

    const stats = useMemo(() => {
        if (!data) return null;
        const inRange = (iso: string | null) => {
            if (!iso) return false;
            const d = new Date(iso);
            if (dateRange.start && d < dateRange.start) return false;
            if (dateRange.end && d > dateRange.end) return false;
            return true;
        };
        // Invii nel periodo: data di invio, o di creazione per quelli falliti (che non hanno sent_at)
        const recipients = data.recipients.filter(r => inRange(r.sent_at || r.created_at));
        const delivered = recipients.filter(r => r.status === 'sent');
        const bounced = recipients.filter(r => r.status === 'bounced');
        const failed = recipients.filter(r => r.status === 'failed');
        const sentTotal = delivered.length + bounced.length;
        const opened = delivered.filter(wasOpened).length;
        const clicked = delivered.filter(r => r.clicked_at).length;
        const openedNoClick = delivered.filter(r => r.opened_at && !r.clicked_at).length;
        const neverOpened = delivered.filter(r => !wasOpened(r)).length;
        const unsubs = data.unsubscribedAt.filter(inRange).length;

        // Per campagna
        const byCampaign = new Map<string, typeof recipients>();
        for (const r of recipients) {
            if (!byCampaign.has(r.campaign_id)) byCampaign.set(r.campaign_id, []);
            byCampaign.get(r.campaign_id)!.push(r);
        }
        const rows = [...byCampaign.entries()].map(([id, rs]) => {
            const campaign = campaigns.find(c => c.id === id);
            const del = rs.filter(r => r.status === 'sent');
            const op = del.filter(wasOpened).length;
            const cl = del.filter(r => r.clicked_at).length;
            const sentAt = rs.map(r => r.sent_at).filter(Boolean).sort()[0] || campaign?.sent_at || null;
            const subject = campaign?.subject || templates.find(t => t.id === campaign?.template_id)?.subject_template || '';
            return {
                id,
                name: campaign?.name || 'Campagna eliminata',
                template: templates.find(t => t.id === campaign?.template_id) || null,
                subject,
                sentAt,
                sent: del.length + rs.filter(r => r.status === 'bounced').length,
                delivered: del.length,
                failed: rs.filter(r => r.status === 'failed').length,
                openRate: ratio(op, del.length),
                clickRate: ratio(cl, del.length),
                ctor: ratio(cl, op),
            };
        }).filter(r => r.sent > 0 || r.failed > 0);

        // Heatmap giorno × fascia oraria delle aperture (ora locale del browser)
        const heat: number[][] = Array.from({ length: 7 }, () => Array(8).fill(0));
        for (const r of delivered) {
            const openedAt = r.opened_at || r.clicked_at;
            if (!openedAt) continue;
            const d = new Date(openedAt);
            const day = (d.getDay() + 6) % 7; // lunedì = 0
            heat[day][Math.floor(d.getHours() / 3)]++;
        }

        return {
            sentTotal, deliveredCount: delivered.length, failed: failed.length, bounced: bounced.length,
            opened, clicked, openedNoClick, neverOpened, unsubs,
            openRate: ratio(opened, delivered.length),
            clickRate: ratio(clicked, delivered.length),
            ctor: ratio(clicked, opened),
            unsubRate: ratio(unsubs, sentTotal),
            failRate: ratio(failed.length + bounced.length, recipients.length),
            rows, heat,
        };
    }, [data, dateRange, campaigns, templates]);

    const sortedRows = useMemo(() => {
        if (!stats) return [];
        const rows = [...stats.rows];
        const val = (r: typeof rows[number]) =>
            sortKey === 'sent' ? r.sent : sortKey === 'open' ? (r.openRate ?? -1) : sortKey === 'click' ? (r.clickRate ?? -1) : new Date(r.sentAt || 0).getTime();
        return rows.sort((a, b) => val(b) - val(a));
    }, [stats, sortKey]);

    // Consigli automatici basati sulle regole della skill "emails"
    const insights = useMemo(() => {
        if (!stats || stats.sentTotal === 0) return [];
        const list: { level: Level; text: string }[] = [];
        if (stats.openRate !== null && stats.openRate < BENCHMARK.openMin)
            list.push({ level: 'warning', text: `Il tasso di apertura (${pct(stats.openRate)}) è sotto il 20%. L'oggetto è la leva con più impatto: rendilo chiaro e specifico, tra 40 e 60 caratteri, e prova la versione "[Nome], ..." con il nome della lead.` });
        if (stats.clickRate !== null && stats.deliveredCount >= 20 && stats.clickRate < BENCHMARK.clickMin)
            list.push({ level: 'warning', text: `Il tasso di click (${pct(stats.clickRate)}) è sotto il 2%. Usa una sola azione principale per mail, con un pulsante che dica azione + risultato (es. "Prenota la tua consulenza").` });
        if (stats.ctor !== null && stats.opened >= 10 && stats.ctor < 0.1)
            list.push({ level: 'warning', text: `Solo il ${pct(stats.ctor)} di chi apre poi clicca: l'oggetto funziona ma il contenuto non convince. Accorcia il testo, porta il beneficio nelle prime righe e metti il pulsante più in alto.` });
        if (stats.unsubRate !== null && stats.unsubRate > BENCHMARK.unsubMax)
            list.push({ level: 'critical', text: `Le disiscrizioni (${pct(stats.unsubRate, 2)}) superano lo 0,5%. Segmenta di più (filtri per servizio, stato o risposta del form) e invia meno spesso: meglio poche mail rilevanti.` });
        if (stats.failRate !== null && stats.failRate > BENCHMARK.failMax)
            list.push({ level: 'critical', text: `Il ${pct(stats.failRate)} delle mail non è stato consegnato. Controlla gli indirizzi delle lead: troppi errori peggiorano la reputazione del dominio.` });
        const badSubjects = stats.rows.filter(r => r.subject && (r.subject.length < BENCHMARK.subjectMin - 15 || r.subject.length > BENCHMARK.subjectMax + 15));
        if (badSubjects.length > 0)
            list.push({ level: 'neutral', text: `${badSubjects.length === 1 ? 'Una campagna ha' : `${badSubjects.length} campagne hanno`} un oggetto ${badSubjects.some(r => r.subject.length > BENCHMARK.subjectMax) ? 'troppo lungo' : 'molto corto'} (ideale 40-60 caratteri): ${badSubjects.slice(0, 3).map(r => `"${r.name}" (${r.subject.length})`).join(', ')}.` });
        const multiCta = stats.rows.filter(r => r.template && (r.template.body_html.match(/<a\s[^>]*href="https?:/gi) || []).length > 3);
        if (multiCta.length > 0)
            list.push({ level: 'neutral', text: `${multiCta.map(r => `"${r.name}"`).slice(0, 3).join(', ')}: il template contiene molti link. Una mail = un obiettivo, con un'azione principale chiara.` });
        if (stats.openedNoClick >= 5)
            list.push({ level: 'neutral', text: `${stats.openedNoClick} invii sono stati aperti senza click: sono contatti interessati. Una seconda mail mirata con un'offerta più diretta può convertirli.` });
        if (stats.neverOpened >= 10)
            list.push({ level: 'neutral', text: `${stats.neverOpened} invii non sono mai stati aperti. Per questi contatti prova una mail di ri-attivazione ("Ti interessa ancora...?") con un oggetto diverso, oppure escludili dai prossimi invii.` });
        const best = stats.rows.filter(r => r.delivered >= 10 && r.openRate !== null).sort((a, b) => (b.openRate! - a.openRate!))[0];
        if (best && stats.rows.length > 1)
            list.push({ level: 'good', text: `La campagna con più aperture è "${best.name}" (${pct(best.openRate)}). Riusa lo stile del suo oggetto: "${best.subject}".` });
        if (list.length === 0)
            list.push({ level: 'good', text: 'Le metriche sono in linea con i riferimenti del settore. Continua a testare un elemento alla volta (oggetto, orario, pulsante) per migliorare.' });
        return list;
    }, [stats]);

    const handleRefresh = () => { setIsRefreshing(true); setReloadKey(k => k + 1); };

    if (isLoading) {
        return <div className="flex items-center justify-center h-64"><Loader2 className="w-7 h-7 animate-spin text-primary-500" /></div>;
    }

    const colors = SERIES[mode];
    const chartRows = sortedRows.filter(r => r.delivered > 0).slice(0, 12).reverse();
    const chartData = {
        labels: chartRows.map(r => r.name.length > 22 ? r.name.slice(0, 21) + '…' : r.name),
        datasets: [
            { label: 'Aperture', data: chartRows.map(r => Math.round((r.openRate || 0) * 1000) / 10), backgroundColor: colors.opens, borderRadius: 4, borderSkipped: 'start' as const, maxBarThickness: 28 },
            { label: 'Click', data: chartRows.map(r => Math.round((r.clickRate || 0) * 1000) / 10), backgroundColor: colors.clicks, borderRadius: 4, borderSkipped: 'start' as const, maxBarThickness: 28 },
        ],
    };
    const chartOptions: ChartOptions<'bar'> = {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        datasets: { bar: { categoryPercentage: 0.7, barPercentage: 0.9 } },
        plugins: {
            legend: { position: 'top', align: 'end', labels: { color: colors.ink, boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2 } },
            tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${String(ctx.parsed.y).replace('.', ',')}%` } },
        },
        scales: {
            x: { grid: { display: false }, ticks: { color: colors.ink, font: { size: 11 } } },
            y: { beginAtZero: true, grid: { color: colors.grid }, border: { display: false }, ticks: { color: colors.ink, callback: v => `${v}%` } },
        },
    };

    const heatMax = stats ? Math.max(0, ...stats.heat.flat()) : 0;
    const heatColor = (n: number) => {
        if (n === 0 || heatMax === 0) return undefined;
        const ramp = HEAT_RAMP[mode];
        return ramp[Math.min(ramp.length - 1, Math.floor((n / heatMax) * ramp.length - 1e-9))];
    };
    const bestSlot = (stats?.heat || []).flatMap((row, day) => row.map((n, slot) => ({ day, slot, n })))
        .reduce<{ day: number; slot: number; n: number } | null>((best, c) => (!best || c.n > best.n ? c : best), null);
    const bestSlotText = bestSlot && bestSlot.n > 0
        ? `${DAYS[bestSlot.day]} tra le ${bestSlot.slot * 3}:00 e le ${bestSlot.slot * 3 + 3}:00`
        : null;

    const sortBtn = (key: SortKey, label: string) => (
        <button type="button" onClick={() => setSortKey(key)}
            className={`inline-flex items-center gap-1 uppercase tracking-wider ${sortKey === key ? 'text-slate-800 dark:text-white' : ''}`}>
            {label} <ArrowUpDown size={10} className={sortKey === key ? 'opacity-100' : 'opacity-40'} />
        </button>
    );

    return (
        <div className="space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                <div>
                    <h2 className="text-lg font-bold text-slate-800 dark:text-white">Dashboard</h2>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Andamento delle campagne inviate, confrontato con i riferimenti del settore.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <RefreshButton onClick={handleRefresh} isRefreshing={isRefreshing} lastUpdated={lastUpdated} />
                    <DateRangeFilter defaultPreset="all" onDateChange={range => setDateRange(range as { start: Date | null; end: Date | null })} />
                </div>
            </div>

            {error && <div className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-xl p-3">{error}</div>}

            {stats && stats.sentTotal === 0 && stats.failed === 0 ? (
                <div className="bg-white/85 dark:bg-slate-800/85 rounded-2xl border border-slate-200/60 dark:border-slate-700/60 p-10 text-center">
                    <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Nessuna campagna inviata nel periodo selezionato.</p>
                    <p className="text-xs text-slate-400 mt-1">Le statistiche compaiono dopo il primo invio.</p>
                </div>
            ) : stats && (
                <>
                    {/* KPI */}
                    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                        <KpiTile label="Inviate" value={stats.sentTotal.toLocaleString('it-IT')} sub={`${stats.rows.length} campagn${stats.rows.length === 1 ? 'a' : 'e'}`} />
                        <KpiTile label="Tasso apertura" value={pct(stats.openRate)} sub={`${stats.opened} aperte`}
                            status={rateLevel(stats.openRate, BENCHMARK.openMin, BENCHMARK.openMax)} benchmark="20-40%" />
                        <KpiTile label="Tasso click" value={pct(stats.clickRate)} sub={`${stats.clicked} click`}
                            status={rateLevel(stats.clickRate, BENCHMARK.clickMin, BENCHMARK.clickMax)} benchmark="2-5%" />
                        <KpiTile label="Click su aperte" value={pct(stats.ctor)} sub="chi apre e poi clicca"
                            status={rateLevel(stats.ctor, 0.1, 0.2)} benchmark="10-20%" />
                        <KpiTile label="Disiscrizioni" value={pct(stats.unsubRate, 2)} sub={`${stats.unsubs} persone`}
                            status={ceilingLevel(stats.unsubRate, BENCHMARK.unsubMax)} benchmark="sotto 0,5%" />
                        <KpiTile label="Non consegnate" value={pct(stats.failRate)} sub={`${stats.failed + stats.bounced} mail`}
                            status={ceilingLevel(stats.failRate, BENCHMARK.failMax)} benchmark="sotto 2%" />
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                        {/* Funnel */}
                        <Card title="Percorso del contatto" subtitle="Quante persone avanzano a ogni passaggio">
                            <div className="space-y-3">
                                {[
                                    { label: 'Consegnate', n: stats.deliveredCount },
                                    { label: 'Aperte', n: stats.opened },
                                    { label: 'Cliccate', n: stats.clicked },
                                ].map((step, i, arr) => {
                                    const width = stats.deliveredCount > 0 ? Math.max(2, (step.n / stats.deliveredCount) * 100) : 0;
                                    const conv = i > 0 ? ratio(step.n, arr[i - 1].n) : null;
                                    return (
                                        <div key={step.label}>
                                            <div className="flex items-baseline justify-between text-xs mb-1">
                                                <span className="font-medium text-slate-600 dark:text-slate-300">{step.label}</span>
                                                <span className="text-slate-500 dark:text-slate-400">
                                                    <span className="font-semibold text-slate-800 dark:text-white">{step.n.toLocaleString('it-IT')}</span>
                                                    {conv !== null && <> · {pct(conv)} del passaggio prima</>}
                                                </span>
                                            </div>
                                            <div className="h-3 rounded bg-slate-100 dark:bg-slate-700/60">
                                                <div className="h-3 rounded" style={{ width: `${width}%`, backgroundColor: colors.opens }} />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            <div className="grid grid-cols-2 gap-2 mt-5">
                                <div className="rounded-xl bg-slate-50 dark:bg-slate-900/40 p-3">
                                    <p className="text-lg font-bold text-slate-800 dark:text-white">{stats.openedNoClick}</p>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400">aperte senza click: interessati da ricontattare</p>
                                </div>
                                <div className="rounded-xl bg-slate-50 dark:bg-slate-900/40 p-3">
                                    <p className="text-lg font-bold text-slate-800 dark:text-white">{stats.neverOpened}</p>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400">mai aperte: da ri-attivare o escludere</p>
                                </div>
                            </div>
                        </Card>

                        {/* Per campagna */}
                        <Card title="Aperture e click per campagna" subtitle="Percentuale sulle mail consegnate (ultime 12 campagne)" className="xl:col-span-2">
                            {chartRows.length > 0 ? (
                                <div className="h-64"><Bar data={chartData} options={chartOptions} /></div>
                            ) : <p className="text-sm text-slate-400">Nessuna mail consegnata nel periodo.</p>}
                        </Card>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                        {/* Heatmap orari */}
                        <Card title="Quando aprono le mail" subtitle={bestSlotText ? `Momento migliore: ${bestSlotText}` : 'Servono più aperture per individuare il momento migliore'} className="xl:col-span-2">
                            <div className="overflow-x-auto">
                                <table className="w-full border-separate" style={{ borderSpacing: 2 }}>
                                    <thead>
                                        <tr>
                                            <th />
                                            {Array.from({ length: 8 }, (_, s) => (
                                                <th key={s} className="text-[10px] font-medium text-slate-400 pb-1">{String(s * 3).padStart(2, '0')}-{String(s * 3 + 3).padStart(2, '0')}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {stats.heat.map((row, day) => (
                                            <tr key={day}>
                                                <td className="text-[11px] font-medium text-slate-500 dark:text-slate-400 pr-2">{DAYS[day]}</td>
                                                {row.map((n, slot) => (
                                                    <td key={slot}
                                                        title={`${DAYS[day]} ${slot * 3}:00-${slot * 3 + 3}:00 — ${n} apertur${n === 1 ? 'a' : 'e'}`}
                                                        className={`h-7 min-w-[34px] rounded text-center text-[10px] font-semibold ${n === 0 ? 'bg-slate-100 dark:bg-slate-700/50 text-transparent' : ''}`}
                                                        style={n > 0 ? { backgroundColor: heatColor(n), color: (n / heatMax) > 0.5 ? (mode === 'dark' ? '#0b0b0b' : '#ffffff') : (mode === 'dark' ? '#f0efec' : '#0b0b0b') } : undefined}>
                                                        {n > 0 ? n : '·'}
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-2">Colore più scuro = più aperture. Orari nel fuso del tuo browser.</p>
                        </Card>

                        {/* Consigli */}
                        <Card title="Consigli" subtitle="Basati sui tuoi dati e sulle buone pratiche di email marketing">
                            <ul className="space-y-3">
                                {insights.map((ins, i) => (
                                    <li key={i} className="flex gap-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                                        <span className={`mt-0.5 shrink-0 ${LEVEL_UI[ins.level].cls}`}>
                                            {ins.level === 'neutral' ? <Lightbulb size={12} /> : LEVEL_UI[ins.level].icon}
                                        </span>
                                        <span>{ins.text}</span>
                                    </li>
                                ))}
                            </ul>
                        </Card>
                    </div>

                    {/* Tabella campagne */}
                    <Card title="Dettaglio campagne" subtitle="Clicca un'intestazione per ordinare">
                        <div className="overflow-x-auto -mx-5">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="text-left text-[11px] font-semibold text-slate-400 border-b border-slate-200 dark:border-slate-700">
                                        <th className="px-5 py-2 uppercase tracking-wider">Campagna</th>
                                        <th className="px-3 py-2">{sortBtn('date', 'Data')}</th>
                                        <th className="px-3 py-2 text-right">{sortBtn('sent', 'Inviate')}</th>
                                        <th className="px-3 py-2 text-right">{sortBtn('open', 'Aperture')}</th>
                                        <th className="px-3 py-2 text-right">{sortBtn('click', 'Click')}</th>
                                        <th className="px-3 py-2 text-right uppercase tracking-wider hidden md:table-cell">Click/aperte</th>
                                        <th className="px-3 py-2 text-right uppercase tracking-wider hidden md:table-cell">Non inviate</th>
                                        <th className="px-5 py-2 uppercase tracking-wider hidden lg:table-cell">Oggetto</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                                    {sortedRows.map(r => {
                                        const open = rateLevel(r.openRate, BENCHMARK.openMin, BENCHMARK.openMax);
                                        const click = rateLevel(r.clickRate, BENCHMARK.clickMin, BENCHMARK.clickMax);
                                        const subjectOk = r.subject.length >= BENCHMARK.subjectMin && r.subject.length <= BENCHMARK.subjectMax;
                                        return (
                                            <tr key={r.id} className="text-slate-700 dark:text-slate-200">
                                                <td className="px-5 py-2.5 font-medium">{r.name}</td>
                                                <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                                    {r.sentAt ? new Date(r.sentAt).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                                                </td>
                                                <td className="px-3 py-2.5 text-right tabular-nums">{r.sent}</td>
                                                <td className="px-3 py-2.5 text-right tabular-nums">
                                                    <span className="inline-flex items-center gap-1">{pct(r.openRate)} <span className={LEVEL_UI[open.level].cls} title={open.label}>{LEVEL_UI[open.level].icon}</span></span>
                                                </td>
                                                <td className="px-3 py-2.5 text-right tabular-nums">
                                                    <span className="inline-flex items-center gap-1">{pct(r.clickRate)} <span className={LEVEL_UI[click.level].cls} title={click.label}>{LEVEL_UI[click.level].icon}</span></span>
                                                </td>
                                                <td className="px-3 py-2.5 text-right tabular-nums hidden md:table-cell">{pct(r.ctor)}</td>
                                                <td className={`px-3 py-2.5 text-right tabular-nums hidden md:table-cell ${r.failed > 0 ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-400'}`}>{r.failed}</td>
                                                <td className="px-5 py-2.5 hidden lg:table-cell">
                                                    <span className="text-xs text-slate-500 dark:text-slate-400 line-clamp-1" title={r.subject}>{r.subject || '—'}</span>
                                                    {r.subject && (
                                                        <span className={`text-[10px] ${subjectOk ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                                                            {r.subject.length} caratteri{subjectOk ? '' : ' · ideale 40-60'}
                                                        </span>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </Card>

                    <p className="text-[11px] text-slate-400 dark:text-slate-500 flex items-start gap-1.5">
                        <Info size={12} className="shrink-0 mt-px" />
                        Le aperture sono stimate tramite un'immagine invisibile: alcuni programmi di posta (es. Apple Mail) le aumentano, altri le bloccano. Chi clicca viene contato anche come apertura. I click sono il dato più affidabile, ma alcuni antivirus aziendali aprono i link in automatico: un tasso di click molto alto va letto con prudenza. Le automazioni non sono incluse perché non tracciano aperture e click.
                    </p>
                </>
            )}
        </div>
    );
};

export default MailDashboard;
