import { Link } from 'react-router-dom';
import { vClass } from '../game/rules';
import { S } from '../game/store';
import { useCosmeticSrc, type CosmeticView } from '../features/profile/cosmetics';
import styles from './UserLink.module.css';

export interface UserRef { username: string; avatarCard?: string | null; avatarRarity?: string | null; avatarVariant?: string | null; /** własne zdjęcie profilowe z kosmetyków (Sklep); zastępuje zdjęcie z karty */ avatarImg?: string | null; /** obramówka zdjęcia profilowego z kosmetyków (adres obrazka; serwer dokłada ją w każdej odpowiedzi z graczem) */ frameImg?: string | null }

/** Zdjęcie gracza bez obramówki: jego karta, własne zdjęcie z kosmetyków albo pierwsza litera nazwy */
function Photo({ user, size }: { user: UserRef; size: number }) {
  // animowane zdjęcie stoi w miejscu przy ograniczonym ruchu i w trybie wydajności (pierwsza klatka)
  const img = useCosmeticSrc(user.avatarImg ? { id: '', kind: 'avatar', name: '', url: user.avatarImg, animated: true } : null);
  if (user.avatarImg && img) {
    return <span className={`${styles.ava} ${styles.custom}`} style={{ width: size, height: size }}><img src={img} alt="" draggable={false} /></span>;
  }
  if (user.avatarCard) {
    const rc = S.cfg?.rarities[user.avatarRarity ?? '']?.color || '#ffffff55';
    return (
      <span className={`av-card ${vClass(user.avatarVariant, 'avv-')}${user.avatarRarity === 'secret' ? ' av-secret' : ''} ${styles.ava}`} style={{ '--rc': rc, width: size, height: size } as React.CSSProperties}>
        <img src={`/avatar/${encodeURIComponent(user.username)}?c=${encodeURIComponent(user.avatarCard)}`} alt="" draggable={false} />
      </span>
    );
  }
  return <span className={styles.letter} style={{ width: size, height: size, fontSize: size * .45 }} aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>;
}

/** Obramówka 256 x 256 ma przezroczysty środek, w którym zdjęcie zajmuje 70% szerokości (`cosmetics.rs`). Od 48 px obramówka mieści się w rozmiarze ikony
 *  (zdjęcie się zmniejsza), mniejsza lekko wychodzi poza obrys (absolutnie, więc wysokość wiersza się nie zmienia), żeby zdjęcie nie schodziło do kilkunastu pikseli. */
const FRAME_SPAN = 1.17;
const FRAME_FULL_FROM = 48;

/** Ikona gracza - JEDEN komponent dla całej gry (ranking, znajomi, rynek, gry, pasek boczny, miniprofil, profil): zdjęcie + obramówka z kosmetyków.
 *  Obramówka domyślnie z `user.frameImg`; `frame` ją nadpisuje (null = bez obramówki; podglądy kosmetyków i miniprofil). */
export function Avatar({ user, size = 26, frame }: { user: UserRef; size?: number; frame?: CosmeticView | null }) {
  const view: CosmeticView | null = frame !== undefined ? frame : user.frameImg ? { id: '', kind: 'frame', name: '', url: user.frameImg, animated: true } : null;
  const src = useCosmeticSrc(view);   // animowana obramówka stoi w miejscu w trybie wydajności i przy ograniczonym ruchu (pierwsza klatka)
  if (!view || !src) return <Photo user={user} size={size} />;
  const span = size >= FRAME_FULL_FROM ? 1 : FRAME_SPAN;
  const box = Math.round(size * span * 10) / 10;
  const off = (size - box) / 2;
  return (
    <span className={styles.fa} style={{ width: size, height: size }}>
      <span className={styles.faIn}><Photo user={user} size={Math.round(box * 0.7)} /></span>
      <img className={styles.faFrame} src={src} alt="" draggable={false} style={{ width: box, height: box, left: off, top: off }} />
    </span>
  );
}

export function UserLink({ user }: { user: UserRef }) {
  const to = `/player/${encodeURIComponent(user.username)}`;
  const inner = <><Avatar user={user} /><span>{user.username}</span></>;
  return <Link className={styles.link} to={to} data-player={user.username}>{inner}</Link>;
}
