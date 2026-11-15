import React from 'react';
import { RefreshCw } from 'lucide-react';

interface RefreshButtonProps {
    onClick: () => void;
    isRefreshing: boolean;
    lastUpdated: Date | null;
}

// Ricarica i dati della pagina senza ricaricare il browser; mostra l'ora dell'ultimo aggiornamento
const RefreshButton: React.FC<RefreshButtonProps> = ({ onClick, isRefreshing, lastUpdated }) => (
    <div className="flex items-center gap-2">
        {lastUpdated && (
            <span className="text-xs text-slate-400 dark:text-slate-500 hidden sm:inline">
                Aggiornato alle {lastUpdated.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
        )}
        <button
            type="button"
            onClick={onClick}
            disabled={isRefreshing}
            title="Aggiorna i dati"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-white dark:bg-slate-800 text-slate-600 dark:text-gray-300 border-slate-200 dark:border-slate-700 hover:border-slate-400 disabled:opacity-60 transition-all"
        >
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            {isRefreshing ? 'Aggiornamento...' : 'Aggiorna'}
        </button>
    </div>
);

export default RefreshButton;
