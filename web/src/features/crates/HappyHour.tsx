import { useEffect, useState } from 'react';
import { Clock, Sparkles } from 'lucide-react';
import { S, useGame } from '../../game/store';
import s from './HappyHour.module.css';

// Happy Hour: skrzynki w sklepie przez godzinę wypadają lepiej. Serwer podaje tylko kiedy (`happy` w /api/me: trwa teraz, następne
// okno) - bez zwrotu, szans i wskazania skrzynek. Odliczanie liczy przeglądarka z poprawką na zegar serwera (`skew`).
export interface HappyWin { start: number; end: number }
export interface HappyInfo { active: HappyWin | null; next: HappyWin | null; skew: number }

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (ts: number) => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayDiff = (ts: number) => {
  const a = new Date(ts * 1000), b = new Date();
  return Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime() - new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime()) / 86400000);
};

/** „23 min 10 s”, „2 godz. 5 min” */
function span(sec: number) {
  const t = Math.max(0, Math.ceil(sec));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60;
  if (h) return `${h} godz. ${m} min`;
  if (m) return `${m} min ${r} s`;
  return `${r} s`;
}

/** Stan Happy Hour teraz (null: wyłączone). Odświeża się co sekundę, dopóki jest używany. */
export function useHappy(): { active: HappyWin | null; next: HappyWin | null; now: number } | null {
  const game = useGame();
  const [, tick] = useState(0);
  const h = game.happy as HappyInfo | null | undefined;
  useEffect(() => {
    if (!h) return;
    const t = setInterval(() => tick(x => x + 1), 1000);
    return () => clearInterval(t);
  }, [!!h]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!h) return null;
  const now = Date.now() / 1000 - h.skew;
  let active = h.active && now < h.active.end ? h.active : null;
  let next = h.next && now < h.next.end ? h.next : null;
  if (!active && next && now >= next.start) { active = next; next = null; }
  return { active, next, now };
}

/** Czy Happy Hour trwa teraz (do wyróżnienia skrzynek w sklepie) */
export const happyLive = () => {
  const h = S.happy as HappyInfo | null | undefined;
  if (!h) return false;
  const now = Date.now() / 1000 - h.skew;
  return !!(h.active && now < h.active.end) || !!(h.next && now >= h.next.start && now < h.next.end);
};

/** Skrzynka objęta Happy Hour: sprzedawana w sklepie, dostępna dla wszystkich (to samo wie serwer, bez żadnych wag) */
export const happyCrate = (c: { shop?: boolean; special?: boolean; restricted?: boolean; test?: boolean }) => !!c.shop && !c.special && !c.restricted && !c.test;

export function HappyBanner() {
  const h = useHappy();
  if (!h || (!h.active && !h.next)) return null;
  const live = !!h.active;
  const w = (h.active ?? h.next)!;
  const day = dayDiff(w.start);
  const when = day <= 0 ? 'dziś' : day === 1 ? 'jutro' : new Date(w.start * 1000).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
  return (
    <section className={`${s.banner}${live ? ` ${s.live}` : ''}`} role="status" aria-label="Happy Hour">
      <span className={s.ico} aria-hidden="true">{live ? <Sparkles size={22} /> : <Clock size={22} />}</span>
      <div className={s.text}>
        <b>Happy Hour</b>
        <span>{live ? `Trwa do ${hhmm(w.end)}` : `Następny ${when} ${hhmm(w.start)}-${hhmm(w.end)}`}</span>
      </div>
      <span className={s.timer}>{live ? `zostało ${span(w.end - h.now)}` : `Zaczyna się za ${span(w.start - h.now)}`}</span>
    </section>
  );
}
