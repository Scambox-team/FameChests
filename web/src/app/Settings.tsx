import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, FlaskConical, Lock, Volume1, Volume2, VolumeX } from 'lucide-react';
import { lang, setLang } from '../i18n/i18n';
import { Sound } from '../sound/sound';
import { getTheme, isDeepTheme, setTheme, type Theme } from '../styles/theme';
import { useGame } from '../game/store';
import { deepDefault2D, hasWebGL, setUser3DOff, user3DOff } from '../three/support';
import { casinoIntroOff, setCasinoIntroOff } from '../features/casino/introPref';
import { confettiOff, epicOff, setConfettiOff, setEpicOff } from '../fx/epicPref';
import { liteOn, setLite } from '../fx/perf';
import { RadioSettings } from './RadioSettings';
import styles from './Settings.module.css';

const THEMES: { id: Theme; name: string; desc: string }[] = [
  { id: 'default', name: 'Domyślny', desc: 'Ciemny, spokojny wygląd gry.' },
  { id: 'y2k', name: 'Y2K', desc: 'Róż, brokat i kanciaste krawędzie.' },
  { id: 'aero', name: 'Frutiger Aero', desc: 'Błękit nieba, szkło i bąbelki.' },
  { id: 'warm', name: 'Warm Editorial', desc: 'Kremowy papier, tusz, terakota i szeryfowe nagłówki.' },
  { id: 'vapor', name: 'Vaporwave', desc: 'Neonowy zachód słońca, siatka, róż i błękit.' },
  { id: 'cyber', name: 'Cybercore', desc: 'Czarny ekran, neonowa zieleń i cyjan, siatka, skan-linie i panele jak z hełmofonu.' },
  { id: 'independence', name: 'Niepodległość', desc: 'Kraftowy papier, biel i czerwień, kotyliony i plakaty z 1918 roku. Motyw na święto, nie zostaje na zawsze.' },
];

function FullSettings() {
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const game = useGame();
  const aeroOpen = game.themes.includes('aero');
  const indepOpen = game.themes.includes('independence');
  const [birds, setBirds] = useState(() => !casinoIntroOff());
  const [epic, setEpic] = useState(() => !epicOff());
  const [confetti, setConfetti] = useState(() => !confettiOff());
  const webgl = hasWebGL();

  // sceny 3D powstają przy wejściu na ekran, więc zmiana przeładowuje stronę (po potwierdzeniu)
  const toggle3d = (want: boolean) => {
    if (!confirm('Zmiana grafiki 3D przeładuje stronę. Kontynuować?')) return;
    setUser3DOff(!want);
    location.reload();
  };
  const toggleLite = (want: boolean) => {
    if (!confirm('Zmiana trybu wydajności przeładuje stronę. Kontynuować?')) return;
    setLite(want);
  };
  const pickTheme = (t: Theme) => {
    const prev = getTheme();
    setThemeState(t); setTheme(t);
    if (isDeepTheme(prev) || isDeepTheme(t)) location.reload();   // sceny 3D i układ czytają motyw przy starcie
  };
  const current: Theme = (theme === 'aero' && !aeroOpen) || (theme === 'independence' && !indepOpen) ? 'default' : theme;
  const visibleThemes = THEMES.filter(t => t.id !== 'independence' || indepOpen);
  const selectedTheme = visibleThemes.find(t => t.id === current) ?? visibleThemes[0];

  return (
    <>
      <div className={styles.sep}>
        <label className={styles.check}>
          <input type="checkbox" checked={liteOn()} onChange={e => toggleLite(e.target.checked)} />
          <span><b>Tryb wydajności</b><small>Mniej lagów na słabszym sprzęcie: bez kurzu w tle i rozmyć szkła, karty w listach stoją w miejscu (animuje się tylko karta w podglądzie), prostsze animacje i sceny. Przy dużych lagach wyłącz też Grafikę 3D.</small></span>
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={epic} onChange={e => { setEpic(e.target.checked); setEpicOff(!e.target.checked); }} />
          <span><b>Animacje lepszych kart</b><small>Wielkie odsłonięcie kart od Legendarnej wzwyż. Po wyłączeniu karta pokazuje się od razu, jak każda inna.</small></span>
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={confetti} onChange={e => { setConfetti(e.target.checked); setConfettiOff(!e.target.checked); }} />
          <span><b>Konfetti przy otwieraniu skrzynek</b><small>Wyłącz, jeśli konfetti przeszkadza albo spowalnia grę. Reszta animacji zostaje.</small></span>
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={!user3DOff() && webgl} disabled={!webgl} onChange={e => toggle3d(e.target.checked)} />
          <span><b>Grafika 3D</b><small>{!webgl ? 'Twoja przeglądarka nie obsługuje WebGL.' : deepDefault2D() ? 'W tym motywie domyślnie wyłączona: gra pokazuje jego własne ilustracje 2D. Włącz, jeśli wolisz modele 3D.' : 'Wyłącz, jeśli gra działa wolno. Zostaną płaskie wersje.'}</small></span>
        </label>
      </div>
      <div className={styles.sep}>
        <div className={styles.group}><FlaskConical size={14} strokeWidth={1.8} aria-hidden="true" />Eksperymentalne</div>
        <div className={styles.themeField}>
          <label className={styles.field}>
            <b>Motyw</b>
            <select value={current} onChange={e => pickTheme(e.target.value as Theme)}>
              {visibleThemes.map(t => {
                const locked = t.id === 'aero' && !aeroOpen;
                return (
                  <option key={t.id} value={t.id} disabled={locked}>
                    {locked ? 'Frutiger Aero (zablokowany)' : t.name}
                  </option>
                );
              })}
            </select>
          </label>
          <small className={styles.hint}>{selectedTheme.desc}</small>
          {!aeroOpen && (
            <small className={styles.hint}>
              <Lock size={12} strokeWidth={2} aria-hidden="true" className={styles.lock} />{' '}
              Frutiger Aero: odblokujesz po wylosowaniu karty w wariancie Frutiger Aero
            </small>
          )}
        </div>
        <label className={styles.check}>
          <input type="checkbox" checked={birds} onChange={e => { setBirds(e.target.checked); setCasinoIntroOff(!e.target.checked); }} />
          <span><b>Ptasia wróżba</b><small>Coś leci, zanim usiądziesz do stołu.</small></span>
        </label>
        <RadioSettings />
      </div>
    </>
  );
}

/** Zawartość ustawień: dźwięk, język, grafika 3D i funkcje eksperymentalne (zapamiętane w przeglądarce).
 *  Wersję skróconą (`quick`) pokazuje okienko pod ikoną w pasku bocznym oraz arkusz „Więcej”. */
export function SettingsPanel({ className, quick, onMore }: { className?: string; quick?: boolean; onMore?: () => void }) {
  const [on, setOn] = useState(Sound.enabled);
  const [vol, setVol] = useState(Math.round(Sound.volume * 100));

  const change = (v: number) => {
    setVol(v);
    Sound.setVolume(v / 100);
    if (v > 0 && !Sound.enabled) setOn(Sound.toggle());
  };

  return (
    <div className={`${styles.body} ${className ?? ''}`}>
      <div className={styles.row}>
        <b>Głośność</b>
        <span>{on ? `${vol}%` : 'Wyciszone'}</span>
      </div>
      <input type="range" min={0} max={100} step={5} value={vol} aria-label="Głośność" disabled={!on}
        onChange={e => change(+e.target.value)} onPointerUp={() => Sound.click()} />
      <label className={styles.check}>
        <input type="checkbox" checked={!on} onChange={() => setOn(Sound.toggle())} />Wycisz grę
      </label>
      <div className={`${styles.row} ${styles.sep}`}><b>Język</b><LangSwitch /></div>
      {quick ? (
        <div className={styles.sep}>
          <Link className={styles.more} to="/ustawienia" onClick={onMore}>
            Więcej ustawień
            <ChevronRight size={16} strokeWidth={1.8} aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <FullSettings />
      )}
    </div>
  );
}

/** Ustawienia: ikona otwiera okienko (pasek boczny na komputerze) */
export function SoundControl({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  const vol = Sound.volume * 100;
  const Icon = !Sound.enabled || vol === 0 ? VolumeX : vol < 50 ? Volume1 : Volume2;
  return (
    <div className={styles.wrap} ref={box}>
      <button className={className} type="button" aria-label="Ustawienia: dźwięk, język, grafika" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon size={17} strokeWidth={1.6} />
      </button>
      {open && (
        <div className={styles.pop} role="dialog" aria-label="Ustawienia">
          <SettingsPanel quick onMore={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** Język gry: PL / EN (zmiana przeładowuje stronę) */
export function LangSwitch() {
  return (
    <div className={styles.lang} role="group" aria-label="Język">
      <button type="button" aria-pressed={lang === 'pl'} onClick={() => setLang('pl')} title="Polski">PL</button>
      <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')} title="English">EN</button>
    </div>
  );
}
