import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../ui/Button';
import { toast } from '../../ui/Toaster';
import s from './EconomyAdmin.module.css';

// Panel admina „Happy Hours i szanse” (server/src/routes/economy.rs, src/economy.rs): happy hours (okna z lepszym zwrotem skrzynek),
// ukryta lucky skrzynka dnia (odsłaniana przyciskiem, z dziennikiem) i domyślne szanse rzadkości dla wszystkich skrzynek bez własnych.
interface Cfg {
  happyEnabled: boolean; happyMin: number; happyMax: number; happyBonus: number; dayWindows: number; nightWindows: number; dayStart: number; nightStart: number;
  luckyEnabled: boolean; luckyMin: number; luckyMax: number; luckyBonus: number;
  eventEnabled: boolean; eventFloor: number; eventCap: number;
}
interface EventRow { id: string; name: string; shop: boolean; normal: number; raw: number; now: number; regular: number | null; event: number | null }
interface EventInfo { active: { id: string; name: string; end: number }[]; crates: EventRow[] }
interface CrateSolve { id: string; name: string; factor: number; base: number; achieved: number; status: 'boosted' | 'alreadyAbove' | 'unreachable' }
interface Win { day: string; start: number; end: number; night: boolean; target: number; tomorrow: boolean; crates: CrateSolve[] }
interface Rarity { id: string; name: string; color: string; value: number; base: number; weight: number; custom: boolean }
interface OddsCrate { id: string; name: string; price: number; mode: string; shop: boolean; customOdds: boolean; rtp: number | null; preview: number | null }
interface Odds { rarities: Rarity[]; secretOdds: number; secret: number | null; crates: OddsCrate[]; isDefault: boolean }
interface Data {
  now: number; event: EventInfo; config: Cfg; defaults: Cfg; windows: Win[]; factorMax: number; odds: Odds;
  lucky: { enabled: boolean; set: boolean; today: string };
  history: { day: string; entries: { admin: string; at: number }[] }[];
}
interface Revealed { day: string; name: string; inShop: boolean; enabled: boolean; target: number; solve: { factor: number; base: number; achieved: number; status: string } | null }

const pct = (x: number | null | undefined) => x == null ? '-' : `${(x * 100).toFixed(1).replace('.', ',')}%`;
const hhmm = (ts: number) => new Date(ts * 1000).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
const dt = (ts: number) => new Date(ts * 1000).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const num = (v: string, d: number) => { const x = parseFloat(v.replace(',', '.')); return Number.isFinite(x) ? x : d; };
const STATUS: Record<string, string> = { boosted: 'podbicie', alreadyAbove: 'bez podbicia (i tak zwraca więcej)', unreachable: 'cel nieosiągalny, bez podbicia' };

function cfgDraft(c: Cfg) {
  return {
    happyEnabled: c.happyEnabled, luckyEnabled: c.luckyEnabled, happyMin: String(c.happyMin), happyMax: String(c.happyMax), happyBonus: String(c.happyBonus),
    luckyMin: String(c.luckyMin), luckyMax: String(c.luckyMax), luckyBonus: String(c.luckyBonus), dayWindows: String(c.dayWindows), nightWindows: String(c.nightWindows),
    dayStart: String(c.dayStart), nightStart: String(c.nightStart),
    eventEnabled: c.eventEnabled, eventFloor: String(c.eventFloor), eventCap: String(c.eventCap),
  };
}
type Draft = ReturnType<typeof cfgDraft>;

export default function EconomyAdmin() {
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState('');
  const [odds, setOdds] = useState<Record<string, string>>({});
  const [oddsSaved, setOddsSaved] = useState('');
  const [secret, setSecret] = useState('');
  const [preview, setPreview] = useState<OddsCrate[] | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const load = () => api<Data>('/api/admin/economy').then(d => {
    const dr = cfgDraft(d.config);
    setData(d); setDraft(dr); setSaved(JSON.stringify(dr));
    const o = Object.fromEntries(d.odds.rarities.map(r => [r.id, String(r.weight)]));
    setOdds(o); setSecret(d.odds.secret == null ? '' : String(d.odds.secret)); setOddsSaved(JSON.stringify([o, d.odds.secret == null ? '' : String(d.odds.secret)])); setPreview(null);
  }).catch(e => toast(e.message, true));
  useEffect(() => { load(); }, []);

  const oddsBody = (reset = false) => ({ weights: Object.fromEntries(Object.entries(odds).map(([k, v]) => [k, v.trim()])), secret: secret.trim(), reset });
  // podgląd zwrotu skrzynek przy proponowanych szansach (serwer liczy tym samym kodem co losowanie)
  const oddsDirty = JSON.stringify([odds, secret]) !== oddsSaved;
  useEffect(() => {
    if (!data || !oddsDirty) { setPreview(null); return; }
    const my = ++seq.current;
    const t = setTimeout(() => {
      api<Odds>('/api/admin/economy/odds/preview', oddsBody()).then(o => { if (my === seq.current) setPreview(o.crates); }).catch(() => { if (my === seq.current) setPreview(null); });
    }, 450);
    return () => clearTimeout(t);
  }, [JSON.stringify([odds, secret]), data?.now]);   // eslint-disable-line react-hooks/exhaustive-deps

  const share = useMemo(() => {
    if (!data) return {} as Record<string, number>;
    const w = Object.fromEntries(data.odds.rarities.map(r => [r.id, Math.max(0, num(odds[r.id] ?? '', r.base))]));
    const total = Object.values(w).reduce((a, b) => a + b, 0);
    const sec = secret.trim() === '' ? total / (data.odds.secretOdds - 1) : Math.max(0, num(secret, 0));
    const all = total + sec || 1;
    return { ...Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v / all * 100])), secret: sec / all * 100 };
  }, [data, odds, secret]);

  if (!data || !draft) return <p className="muted">Wczytywanie…</p>;
  const dirty = JSON.stringify(draft) !== saved;
  const upd = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast(done); await load(); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  };
  const saveCfg = () => run(() => api('/api/admin/economy/config', {
    happyEnabled: draft.happyEnabled, luckyEnabled: draft.luckyEnabled,
    happyMin: num(draft.happyMin, 105), happyMax: num(draft.happyMax, 110), happyBonus: num(draft.happyBonus, 0),
    luckyMin: num(draft.luckyMin, 101), luckyMax: num(draft.luckyMax, 105), luckyBonus: num(draft.luckyBonus, 0),
    dayWindows: num(draft.dayWindows, 2), nightWindows: num(draft.nightWindows, 2), dayStart: num(draft.dayStart, 8), nightStart: num(draft.nightStart, 22),
    eventEnabled: draft.eventEnabled, eventFloor: num(draft.eventFloor, 50), eventCap: num(draft.eventCap, 110),
  }), 'Zapisano ustawienia');
  const reroll = () => confirm('Wylosować ponownie dzisiejsze okna Happy Hour? Obecne okna przestaną obowiązywać (także trwające).') && run(() => api('/api/admin/economy/reroll', {}), 'Wylosowano nowe okna na dziś');
  const reveal = async () => {
    setBusy(true);
    try { setRevealed(await api<Revealed>('/api/admin/economy/lucky', {})); await load(); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  };
  const saveOdds = () => run(() => api('/api/admin/economy/odds', oddsBody()), 'Zapisano domyślne szanse rzadkości');
  const resetOdds = () => confirm('Przywrócić domyślne szanse rzadkości z game.json?') && run(() => api('/api/admin/economy/odds', oddsBody(true)), 'Przywrócono wartości z game.json');

  const shownCrates = (preview ?? data.odds.crates).filter(c => !c.customOdds || c.rtp != null);
  const dayWins = data.windows.filter(w => !w.tomorrow), tomorrowWins = data.windows.filter(w => w.tomorrow);
  const winTable = (w: Win) => (
    <details key={w.start} className={s.win}>
      <summary><b>{w.day} {hhmm(w.start)}-{hhmm(w.end)}</b> <span className={s.muted}>{w.night ? 'noc' : 'dzień'}, cel zwrotu {pct(w.target)}</span>{data.now >= w.start && data.now < w.end && <span className={s.live}>trwa</span>}</summary>
      <table className={s.tbl}>
        <thead><tr><th>Skrzynka</th><th>Zwykły zwrot</th><th>Podbicie</th><th>Zwrot w oknie</th><th>Uwagi</th></tr></thead>
        <tbody>{w.crates.map(c => (
          <tr key={c.id}><td>{c.name}</td><td>{pct(c.base)}</td><td>{c.status === 'boosted' ? `×${c.factor.toFixed(2).replace('.', ',')}` : '-'}</td><td><b>{pct(c.achieved)}</b></td><td className={c.status === 'unreachable' ? s.warn : s.muted}>{STATUS[c.status]}</td></tr>
        ))}</tbody>
      </table>
    </details>
  );

  return (
    <section className={s.page}>
      <p className="muted">Trzy narzędzia ekonomii skrzynek. <b>Happy Hours</b>: każdego dnia kilka losowych pełnych godzin, w których skrzynki ze sklepu zwracają więcej. <b>Lucky skrzynka dnia</b>: jedna ukryta skrzynka ma cały dzień podwyższony zwrot,
        gracze o niej nie wiedzą. <b>Domyślne szanse rzadkości</b>: wspólne dla wszystkich skrzynek bez własnych szans. Zwrot = oczekiwana wartość wypadającej karty (z wariantami) przez cenę skrzynki; gracze nie widzą zwrotu ani wag, tylko kiedy jest Happy Hour.</p>

      <div className={`panel ${s.block}`}>
        <h3>Happy Hours</h3>
        <label className={s.chk}><input type="checkbox" checked={draft.happyEnabled} onChange={e => upd({ happyEnabled: e.target.checked })} /><span>Happy Hours włączone <span className={s.muted}>(domyślnie wyłączone, dopóki ich nie włączysz)</span></span></label>
        <p className="muted small">W oknie szanse kart od Epickiej wzwyż i drogich wariantów (mnożnik wartości co najmniej 5x) rosną o tyle samo, żeby zwrot skrzynki wyniósł wylosowany cel z zakresu poniżej. Szansa karty tajnej i jej wariantów (w tym Rzułtego) nigdy nie rośnie.
          Skrzynka, która i tak zwraca więcej niż cel, zostaje bez zmian (chyba że ustawisz premię minimalną). Okna wynikają z klucza serwera i daty, więc po restarcie są te same.</p>
        <div className={s.fields}>
          <label>Zwrot w oknie od (%)<input inputMode="decimal" value={draft.happyMin} onChange={e => upd({ happyMin: e.target.value })} /></label>
          <label>Zwrot w oknie do (%)<input inputMode="decimal" value={draft.happyMax} onChange={e => upd({ happyMax: e.target.value })} /></label>
          <label>Premia minimalna (pkt proc.)<input inputMode="decimal" value={draft.happyBonus} onChange={e => upd({ happyBonus: e.target.value })} /><small className="muted">0 = skrzynki zwracające już więcej niż cel nie dostają podbicia. Wpisz np. 3, żeby każda zyskała co najmniej 3 pkt proc. ponad swój zwykły zwrot.</small></label>
          <label>Okien w ciągu dnia<input inputMode="numeric" value={draft.dayWindows} onChange={e => upd({ dayWindows: e.target.value })} /></label>
          <label>Okien w nocy<input inputMode="numeric" value={draft.nightWindows} onChange={e => upd({ nightWindows: e.target.value })} /></label>
          <label>Dzień zaczyna się o (godz.)<input inputMode="numeric" value={draft.dayStart} onChange={e => upd({ dayStart: e.target.value })} /></label>
          <label>Noc zaczyna się o (godz.)<input inputMode="numeric" value={draft.nightStart} onChange={e => upd({ nightStart: e.target.value })} /><small className="muted">Czas serwera. Zmiana liczby okien albo godzin losuje dziś i jutro od nowa.</small></label>
        </div>
      </div>

      <div className={`panel ${s.block}`}>
        <h3>Zwrot skrzynek w czasie eventu</h3>
        <label className={s.chk}><input type="checkbox" checked={draft.eventEnabled} onChange={e => upd({ eventEnabled: e.target.checked })} /><span>Wyrównanie zwrotu w czasie eventu włączone</span></label>
        <p className="muted small">Warianty eventu (np. świąteczne) zabierają szansę zwykłej karcie, więc bez wyrównania zwrot skrzynek rośnie. Serwer przycina wtedy szanse: najpierw RÓWNO wszystkich zwykłych wariantów (proporcje między nimi zostają),
          nie niżej niż do wartości poniżej, a resztę przycina szansa wariantów eventu. Cel zwrotu to zwrot bez eventu, ale najwyżej „Najwyższy zwrot”. Ceny skrzynek, wartości kart i mnożniki wariantów się nie zmieniają. Zapis przelicza katalog od razu.</p>
        <div className={s.fields}>
          <label>Zwykłe warianty najmniej do (% ich szansy)<input inputMode="decimal" value={draft.eventFloor} onChange={e => upd({ eventFloor: e.target.value })} /><small className="muted">100 = nie ruszaj zwykłych wariantów (przycinane są tylko warianty eventu), 50 = dwa razy rzadsze.</small></label>
          <label>Najwyższy zwrot w czasie eventu (%)<input inputMode="decimal" value={draft.eventCap} onChange={e => upd({ eventCap: e.target.value })} /><small className="muted">Skrzynka, która normalnie zwraca więcej, jest na ten czas ścinana do tej granicy (jeśli się da); poniżej granicy zostaje jak bez eventu.</small></label>
        </div>
        {data.event.active.length === 0 ? <p className="muted small">Teraz nie trwa żaden event z dropem wariantów, więc nic nie jest przycinane.</p> : (
          <>
            <p className="muted small">Trwa: {data.event.active.map(e => `${e.name.replace(/^Event: /, '')} (do ${dt(e.end)})`).join(', ')}.{dirty && ' Tabela pokazuje ostatnio zapisane ustawienia.'}</p>
            <table className={s.tbl}>
              <thead><tr><th>Skrzynka</th><th>Zwrot bez eventu</th><th>Event bez wyrównania</th><th>Zwrot teraz</th><th>Zwykłe warianty</th><th>Warianty eventu</th></tr></thead>
              <tbody>{data.event.crates.map(c => (
                <tr key={c.id}><td>{c.name}{c.shop ? '' : <span className={s.muted}> (poza sklepem)</span>}</td><td>{pct(c.normal)}</td><td>{pct(c.raw)}</td><td><b>{pct(c.now)}</b></td>
                  <td>{c.regular == null ? '-' : `×${c.regular.toFixed(2).replace('.', ',')}`}</td><td>{c.event == null ? '-' : `×${c.event.toFixed(2).replace('.', ',')}`}</td></tr>
              ))}</tbody>
            </table>
          </>
        )}
      </div>

      <div className={`panel ${s.block}`}>
        <h3>Lucky skrzynka dnia</h3>
        <label className={s.chk}><input type="checkbox" checked={draft.luckyEnabled} onChange={e => upd({ luckyEnabled: e.target.checked })} /><span>Lucky skrzynka włączona</span></label>
        <p className="muted small">Co dzień (od północy do północy, czas serwera) jedna losowa skrzynka z dzisiejszego sklepu ma podwyższony zwrot z tego zakresu, na tej samej zasadzie co Happy Hour. Gracze nie dostają żadnej wskazówki: ani w interfejsie, ani w danych z serwera.
          Gdy trwa też Happy Hour, obowiązuje większy z dwóch celów (nie suma).</p>
        <div className={s.fields}>
          <label>Zwrot od (%)<input inputMode="decimal" value={draft.luckyMin} onChange={e => upd({ luckyMin: e.target.value })} /></label>
          <label>Zwrot do (%)<input inputMode="decimal" value={draft.luckyMax} onChange={e => upd({ luckyMax: e.target.value })} /></label>
          <label>Premia minimalna (pkt proc.)<input inputMode="decimal" value={draft.luckyBonus} onChange={e => upd({ luckyBonus: e.target.value })} /></label>
        </div>
        <div className={s.reveal}>
          <p className="muted small">Dziś ({data.lucky.today}): {data.lucky.set ? 'lucky skrzynka jest wybrana.' : 'brak lucky skrzynki (nie było z czego wybrać).'} Która - zobaczysz dopiero po kliknięciu, a kliknięcie trafia do dziennika poniżej.</p>
          <Button disabled={busy || !data.lucky.set} onClick={reveal}>Odsłoń lucky skrzynkę dnia</Button>
          {revealed && (
            <div className={s.revealed} role="status">
              <b>{revealed.name}</b>{revealed.inShop ? '' : ' (dziś poza sklepem)'}{revealed.enabled ? '' : ' (lucky wyłączona, nie działa)'}
              <span>cel zwrotu {pct(revealed.target)}{revealed.solve && <>, zwykły zwrot {pct(revealed.solve.base)}, w ciągu dnia {pct(revealed.solve.achieved)}{revealed.solve.factor > 1 ? ` (podbicie ×${revealed.solve.factor.toFixed(2).replace('.', ',')})` : ' (bez podbicia)'}</>}</span>
            </div>
          )}
        </div>
        <h4>Dziennik odsłonięć (ostatnie 30 dni)</h4>
        {data.history.length === 0 ? <p className="muted small">Nikt jeszcze nie odsłaniał lucky skrzynki.</p> : (
          <table className={s.tbl}>
            <thead><tr><th>Dzień</th><th>Admin</th><th>Kiedy</th></tr></thead>
            <tbody>{data.history.flatMap(h => h.entries.map((e, i) => <tr key={`${h.day}${i}`}><td>{h.day}</td><td>{e.admin}</td><td>{dt(e.at)}</td></tr>))}</tbody>
          </table>
        )}
      </div>

      <div className={`panel ${s.block}`}>
        <h3>Okna Happy Hour</h3>
        <div className={s.tools}>
          <Button disabled={busy} onClick={reroll}>Wylosuj ponownie dzisiejsze okna</Button>
          {!data.config.happyEnabled && <span className={s.warn}>Happy Hours są wyłączone: okna istnieją, ale nic nie podbijają.</span>}
        </div>
        <p className="muted small">Dla każdej skrzynki w sklepie: zwykły zwrot, podbicie i zwrot w oknie. Okna jutrzejsze liczone wg dzisiejszego katalogu (jutro w sklepie mogą być inne skrzynki rotacyjne).</p>
        <h4>Dziś</h4>
        {dayWins.length ? dayWins.map(winTable) : <p className="muted small">Brak okien (ustaw liczbę okien powyżej 0).</p>}
        <h4>Jutro</h4>
        {tomorrowWins.length ? tomorrowWins.map(winTable) : <p className="muted small">Brak okien.</p>}
      </div>

      <div className={`panel ${s.block}`}>
        <h3>Domyślne szanse rzadkości</h3>
        <p className="muted small">Wagi, według których losuje się rzadkość karty w KAŻDEJ skrzynce bez własnych szans (skrzynka z zaznaczonym „niestandardowe szanse” w edycji ma swoje). Procent to waga podzielona przez sumę wag wszystkich rzadkości, razem z tajną.
          Tajna zostaje liczona automatycznie: 1 na {data.odds.secretOdds} otwartych skrzynek, chyba że wpiszesz jej wagę. Zmiana działa od razu na losowanie, zwrot skrzynek, szanse pokazywane graczom i quest Wanted. „Przywróć domyślne” = wartości z game.json.</p>
        <table className={s.tbl}>
          <thead><tr><th>Rzadkość</th><th>game.json</th><th>Waga</th><th>Szansa</th></tr></thead>
          <tbody>
            {data.odds.rarities.map(r => (
              <tr key={r.id}>
                <td><i className={s.dot} style={{ background: r.color }} />{r.name}</td>
                <td className={s.muted}>{r.base}</td>
                <td><input className={s.w} inputMode="decimal" value={odds[r.id] ?? ''} aria-label={`Waga: ${r.name}`} onChange={e => setOdds({ ...odds, [r.id]: e.target.value })} /></td>
                <td>{(share[r.id] ?? 0).toFixed(share[r.id] < 1 ? 3 : 2).replace('.', ',')}%</td>
              </tr>
            ))}
            <tr>
              <td>Tajna</td>
              <td className={s.muted}>auto (1 : {data.odds.secretOdds})</td>
              <td><input className={s.w} inputMode="decimal" placeholder="auto" value={secret} aria-label="Waga tajnej (puste = automatycznie)" onChange={e => setSecret(e.target.value)} /></td>
              <td>{(share.secret ?? 0).toFixed(3).replace('.', ',')}%</td>
            </tr>
          </tbody>
        </table>
        <div className={s.tools}>
          <Button kind="hue" disabled={busy || !oddsDirty} onClick={saveOdds}>Zapisz szanse</Button>
          <Button disabled={busy || (data.odds.isDefault && !oddsDirty)} onClick={resetOdds}>Przywróć domyślne</Button>
          {oddsDirty && <span className={s.dirty}>Niezapisane zmiany</span>}
        </div>
        <h4>Zwrot skrzynek{oddsDirty ? ' przy proponowanych szansach' : ''}</h4>
        <table className={s.tbl}>
          <thead><tr><th>Skrzynka</th><th>Cena</th><th>Teraz</th>{oddsDirty && <th>Po zmianie</th>}<th>Uwagi</th></tr></thead>
          <tbody>{shownCrates.map(c => (
            <tr key={c.id}><td>{c.name}</td><td>{c.price}</td><td>{pct(data.odds.crates.find(x => x.id === c.id)?.rtp)}</td>{oddsDirty && <td><b>{pct(c.preview)}</b></td>}
              <td className={s.muted}>{c.customOdds ? 'własne szanse (bez zmian)' : c.shop ? 'w sklepie' : ''}</td></tr>
          ))}</tbody>
        </table>
      </div>

      <div className={s.save}>
        <Button kind="hue" disabled={busy || !dirty} onClick={saveCfg}>Zapisz ustawienia Happy Hours i lucky</Button>
        {dirty && <span className={s.dirty}>Niezapisane zmiany</span>}
        <Button kind="quiet" disabled={busy} onClick={() => upd(cfgDraft(data.defaults))}>Wstaw wartości domyślne</Button>
      </div>
    </section>
  );
}
