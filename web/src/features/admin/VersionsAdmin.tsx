import { useEffect, useMemo, useState } from 'react';
import { cardHTML } from '../../cards/cardHtml';
import { possibleVariants, variantName } from '../../game/rules';
import { S } from '../../game/store';
import { Button } from '../../ui/Button';
import s from './VersionsAdmin.module.css';

// Panel admina „Wersje kart” (server/src/versions.rs, game/versions.ts, cards/css/versions.css): podgląd poświaty i efektów wersji Powered Up i Lucky.
// Wersja jest osobna od wariantu: karta ma wariant (np. Złota) i do tego wersję. Pokazujemy JEDEN wybrany wariant naraz (karta bez wersji, Powered Up,
// Lucky) - wszystkie warianty na raz to dziesiątki animowanych kart, które mocno zwalniają przeglądarkę.
const CELLS: { ver: 'pu' | 'lucky' | null; name: string; desc: string }[] = [
  { ver: null, name: 'Bez wersji', desc: 'Dla porównania.' },
  { ver: 'pu', name: 'Powered Up', desc: 'Fioletowa. Z wymiany (cardVersions.pu.tradeChance). HP i ataki ×' },
  { ver: 'lucky', name: 'Lucky', desc: 'Zielona. Z kasyna (cardVersions.lucky.casinoChance). Postawiona daje przegranej drugie losowanie.' }
];

export default function VersionsAdmin() {
  const people = useMemo(() => (Object.values(S.cfg.people) as any[]).filter(p => !p.masked && !p.fixedVariant).sort((a, b) => a.name.localeCompare(b.name, 'pl')), []);
  const [name, setName] = useState(() => (people.find(p => p.rarity === 'purple') || people[0])?.name ?? '');
  const [variant, setVariant] = useState('normal');
  const [bg, setBg] = useState<'dark' | 'light' | 'mid'>('dark');
  const [all, setAll] = useState(false);
  const [combos, setCombos] = useState(false);
  const person = people.find(p => p.name.toLowerCase() === name.trim().toLowerCase());

  // warianty do wyboru: możliwe dla karty (albo wszystkie warianty gry), bez połączeń warstw, chyba że zaznaczone
  const variants = useMemo(() => {
    if (!person) return [] as string[];
    const list: string[] = all ? S.cfg.variantOrder : possibleVariants(person);
    return list.filter((v: string) => S.cfg.variants[v] && !S.cfg.variants[v].special && (combos || !S.cfg.variants[v].combo));
  }, [person, all, combos]);
  useEffect(() => { if (variants.length && !variants.includes(variant)) setVariant(variants[0]); }, [variants, variant]);
  const step = (d: number) => { const i = variants.indexOf(variant); setVariant(variants[(i + d + variants.length) % variants.length]); };
  const mult = S.cfg.cardVersions?.pu?.mult ?? 1.25;

  return (
    <section className={s.page}>
      <p className="muted">Podgląd wersji kart. Wersja jest osobna od wariantu: karta może mieć wariant (np. Złota) i do tego wersję, a wersja nie zmienia jej wartości.
        Wybierz kartę i wariant, a zobaczysz ją bez wersji, jako Powered Up i jako Lucky. Poświata wystaje poza kartę, więc tło ma znaczenie - przełącz je poniżej.</p>
      <div className={`panel ${s.controls}`}>
        <label>Karta<input type="text" list="vers-cards" value={name} onChange={e => setName(e.target.value)} placeholder="Wpisz nazwę karty…" autoComplete="off" />
          <datalist id="vers-cards">{people.map(p => <option key={p.id} value={p.name} />)}</datalist></label>
        <label>Wariant<span className={s.stepper}>
          <Button onClick={() => step(-1)} disabled={variants.length < 2} aria-label="Poprzedni wariant">‹</Button>
          <select value={variant} onChange={e => setVariant(e.target.value)}>{variants.map(v => <option key={v} value={v}>{variantName(v)}</option>)}</select>
          <Button onClick={() => step(1)} disabled={variants.length < 2} aria-label="Następny wariant">›</Button></span></label>
        <label>Tło<select value={bg} onChange={e => setBg(e.target.value as typeof bg)}><option value="dark">Ciemne</option><option value="light">Jasne</option><option value="mid">Kolorowe</option></select></label>
        <label className={s.check}><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Wszystkie warianty gry (nie tylko możliwe dla karty)</label>
        <label className={s.check}><input type="checkbox" checked={combos} onChange={e => setCombos(e.target.checked)} /> Połączenia wariantów</label>
      </div>
      {!person && <p className="muted">Nie ma takiej karty - wybierz z listy.</p>}
      {person && (
        <div className={s.grid}>
          {CELLS.map(c => (
            <div key={c.name} className={`panel ${s.cell}`}>
              <div className={`${s.stage} ${s[bg]}`} dangerouslySetInnerHTML={{ __html: cardHTML(person.id, variant, null, c.ver) }} />
              <div className={s.name}>{c.name}</div>
              <div className="muted small">{c.ver === 'pu' ? `${c.desc}${String(mult).replace('.', ',')}.` : c.desc}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
