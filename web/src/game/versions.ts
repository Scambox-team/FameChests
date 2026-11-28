// Wersje kart (Powered Up, Lucky): osobne od wariantów, nie zmieniają wartości karty (server/src/versions.rs).
// Serwer dopisuje `ver` do kart w odpowiedziach (`{id, ver}`), a przeglądarka zapamiętuje je pod numerem egzemplarza w `S.ver`,
// skąd bierze je `cardHTML(pid, variant, uid)`. Powered Up podnosi HP i ataki (`cardVersions.pu.mult`), Lucky daje drugą szansę w kasynie.
import { Sound } from '../sound/sound';
import { toast } from '../ui/Toaster';
import { person } from './rules';
import { S } from './store';

export type Ver = '' | 'pu' | 'lucky';

/** Wersja egzemplarza o numerze `uid` ('' = brak) */
export function verOf(uid: unknown): Ver {
  if (uid == null || uid === '') return '';
  const v = S.ver?.[Number(uid)];
  return v === 'pu' || v === 'lucky' ? v : '';
}

/** Wyszukuje w odpowiedzi serwera karty z wersją ({id, ver}) i zapamiętuje je w S.ver */
export function noteVersions(x: any, depth = 0): void {
  if (!x || typeof x !== 'object' || depth > 7) return;
  if (Array.isArray(x)) { for (const v of x) noteVersions(v, depth + 1); return; }
  if (typeof x.id === 'number' && typeof x.ver === 'string' && (x.ver === 'pu' || x.ver === 'lucky')) S.ver[x.id] = x.ver;
  for (const k in x) { const v = x[k]; if (v && typeof v === 'object') noteVersions(v, depth + 1); }
}

// komunikat o nowej karcie z wersją (po wymianie, wygranej w kasynie, od admina): nie przy pierwszym wczytaniu ekwipunku
const seen = new Set<number>();
let baseline = false;
export function announceNewVersions(): void {
  const items = S.items;
  if (!items?.length) return;
  if (!baseline) { for (const i of items) if (S.ver[i.id]) seen.add(i.id); baseline = true; return; }
  const fresh = items.filter(i => S.ver[i.id] && !seen.has(i.id));
  if (!fresh.length) return;
  fresh.forEach(i => seen.add(i.id));
  const i = fresh[0], ver = S.ver[i.id], name = person(i.person)?.name ?? '';
  const more = fresh.length > 1 ? ` (i jeszcze ${fresh.length - 1})` : '';
  toast(ver === 'pu' ? `Powered Up! ${name} ma teraz wyższe HP i ataki${more}.` : `Lucky! ${name} zwiększa szansę wygranej w kasynie${more}.`);
  Sound.gold();
}

export const verName = (v: string) => S.cfg?.cardVersions?.[v]?.name ?? (v === 'pu' ? 'Powered Up' : v === 'lucky' ? 'Lucky' : '');

/** Funkcja podnosząca liczbę (HP, atak) dla wersji; bez Powered Up zwraca liczbę bez zmian */
export function verBoost(ver: Ver): (n: any) => any {
  if (ver !== 'pu') return n => n;
  const mult = S.cfg?.cardVersions?.pu?.mult ?? 1.25;
  return n => { const x = Number(n); return Number.isFinite(x) && x > 0 ? Math.max(x + 1, Math.round(x * mult)) : n; };
}
export const verBoosted = (ver: Ver) => ver === 'pu';

// Warstwa wersji. DOM: .ver-fx (za kartą, wystaje 14% poza nią): .vg poświata, .vr krążący obrys, <i> cząsteczki;
// .ver-in (na karcie): .vs błysk, <i> iskry na zdjęciu, inset-poświata nachodząca na brzegi karty; .ver-tag plakietka. Ruch robi CSS (versions.css).
// cząsteczki wokół karty po elipsie, stałe (odrysowanie karty niczego nie zmienia)
const N_OUT = 14, N_IN = 7;
const OUT = Array.from({ length: N_OUT }, (_, k) => {
  const a = (k / N_OUT) * Math.PI * 2 + 0.3, c = Math.cos(a), sn = Math.sin(a);
  return `<i style="--x:${(50 + 41 * c).toFixed(1)}%;--y:${(50 + 45 * sn).toFixed(1)}%;--dx:${(c * 7).toFixed(1)};--dy:${(sn * 7).toFixed(1)};--d:${((k * 0.37) % 2.4).toFixed(2)}s;--s:${(0.7 + ((k * 37) % 6) / 10).toFixed(1)}"></i>`;
}).join('');
const INNER = Array.from({ length: N_IN }, (_, k) =>
  `<i style="--x:${12 + ((k * 53) % 76)}%;--y:${14 + ((k * 31) % 56)}%;--d:${((k * 0.61) % 2.6).toFixed(2)}s;--s:${(0.8 + ((k * 17) % 5) / 10).toFixed(1)}"></i>`).join('');

/** Poświata, cząsteczki wokół karty, błysk na karcie i plakietka wersji (dokładane do karty z uid) */
export function versionLayer(ver: Ver): string {
  if (!ver) return '';
  const label = ver === 'pu' ? '⚡ ' + verName('pu').toUpperCase() : '☘ ' + verName('lucky').toUpperCase();
  return `<div class="ver-fx ver-${ver}" aria-hidden="true"><span class="vg"></span><span class="vr"></span>${OUT}</div>`
    + `<div class="ver-in ver-${ver}" aria-hidden="true"><span class="vs"></span>${INNER}</div>`
    + `<div class="ver-tag ver-tag-${ver}">${label}</div>`;
}
