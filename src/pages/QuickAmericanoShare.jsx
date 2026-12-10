import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { supabase } from '../supabaseClient';
import { americanoStandings } from '../utils/americano.js';

export default function QuickAmericanoShare() {
    const { id } = useParams();
    const [game, setGame] = useState(null);
    const [status, setStatus] = useState('loading');
    const [tab, setTab] = useState('standings');

    useEffect(() => {
        setGame(null);
        setStatus('loading');
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id || '')) {
            setStatus('missing');
            return;
        }
        const controller = new AbortController();
        async function load() {
            const { data, error } = await supabase.rpc('get_quick_americano', { p_id: id }).abortSignal(controller.signal);
            if (controller.signal.aborted) return;
            setGame(data);
            setStatus(error ? 'error' : data ? 'ready' : 'missing');
        }
        void load();
        const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 15000);
        return () => { window.clearInterval(timer); controller.abort(); };
    }, [id]);

    const names = new Map(game?.players.map(player => [player.id, player.name]));
    const team = (slots) => slots.map(slot => names.get(slot)).join(' / ');
    const completed = game?.fixtures.filter(match => match.score).length ?? 0;
    const round = game?.fixtures.find(match => !match.score)?.round ?? game?.rounds;
    return <main className="min-h-[75vh] bg-[#f3f5f2] px-5 py-12 text-[#12261e]">
        <div className="mx-auto max-w-2xl space-y-5">
            <header className="space-y-2">
                <p className="text-sm font-semibold text-[#315e18]">Quick Americano</p>
                <h1 className="text-3xl font-bold">{game?.name || 'Shared game'}</h1>
                {game && <p className="text-sm text-[#50675d]">{[game.club, game.players.length + ' players', game.points + ' points per match'].filter(Boolean).join(' · ')}</p>}
                {game && <a className="inline-flex min-h-11 items-center rounded-full bg-[#315e18] px-5 py-2 text-sm font-semibold text-white"
                    href={`fourmpadel://americano/${game.id}`}>Open in the 4M app</a>}
            </header>
            {status === 'loading' && <p role="status">Loading game…</p>}
            {status === 'missing' && <p>This game is unavailable.</p>}
            {status === 'error' && <p role="alert">This game couldn’t load. Refresh to try again.</p>}
            {game && <>
                <p role="status" className="rounded-xl bg-[#e7ece4] px-4 py-3 text-sm">{completed === game.fixtures.length ? 'Game complete' : 'Game in progress'} · {completed} of {game.fixtures.length} matches scored</p>
                <div aria-label="Game view" className="flex gap-2">
                    {['standings', 'rounds'].map(item => <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}
                        className={`min-h-11 rounded-full border border-[#cdd8ce] px-4 text-sm font-semibold ${tab === item ? 'bg-[#e7ece4]' : 'bg-white'}`}>
                        {item === 'standings' ? 'Standings' : 'Current round'}
                    </button>)}
                </div>
                {tab === 'standings' ? <table className="w-full rounded-xl border border-[#d9e3da] bg-white text-sm">
                    <caption className="sr-only">Individual standings</caption>
                    <thead><tr className="text-left"><th scope="col" className="p-3">#</th><th scope="col" className="p-3">Player</th><th scope="col" className="p-3 text-right">Played</th><th scope="col" className="p-3 text-right">Points</th></tr></thead>
                    <tbody>{americanoStandings(game).map(player => <tr key={player.id} className="border-t border-[#e8ede8]">
                        <td className="p-3">{completed ? player.position : '—'}</td><th scope="row" className="p-3 text-left">{player.name}</th>
                        <td className="p-3 text-right tabular-nums">{player.played}</td><td className="p-3 text-right font-semibold tabular-nums">{player.points}</td>
                    </tr>)}</tbody>
                </table> : <div className="space-y-3"><h2 className="text-lg font-bold">Round {round}</h2>
                    {game.fixtures.filter(match => match.round === round).map(match => <section key={match.id} className="space-y-2 rounded-xl border border-[#d9e3da] bg-white p-4">
                        <h3 className="text-sm text-[#50675d]">Court {match.court} · Wave {match.wave}</h3>
                        <div className="flex justify-between gap-4 font-semibold"><span>{team(match.one)}</span><span>{match.score?.[0] ?? '—'}</span></div>
                        <div className="flex justify-between gap-4 font-semibold"><span>{team(match.two)}</span><span>{match.score?.[1] ?? '—'}</span></div>
                    </section>)}
                </div>}
            </>}
        </div>
    </main>;
}
