import { memo, type ReactNode } from 'react';
import { withReveal, type Reveal } from '../game/reveal';
import { imgUrl, isBlank, isSpecial, person, variantName, vClass, vtClass } from '../game/rules';
import { S } from '../game/store';
import type { Item } from '../game/types';
import { fmt } from '../lib/format';
import { drawingVersions } from './drawingVersions';
import { verName, verOf } from '../game/versions';

interface Props {
  item: Pick<Item, 'person' | 'variant' | 'value'> & { id?: number; draw?: number };
  selected?: boolean;
  onClick?: () => void;
  extra?: ReactNode;
  title?: string;
  reveal?: Reveal;
}

/** Mały kafelek karty do list wyboru (kuźnia, kasyno, rynek, wymiany) */
export const PickTile = memo(function PickTile({ item, selected, onClick, extra, title, reveal }: Props) {
  const v = item.variant || 'normal';
  const [p, img] = withReveal(reveal, () => {
    const x = person(item.person);
    return [x, x && (x.rarity === 'secret' && x.masked ? `/img/${x.id}` : imgUrl(x.id, v, true))];
  });
  if (!p) return null;
  const draw = item.draw ?? item.id;
  const ver = (item as { ver?: string }).ver || verOf(item.id);
  return (
    <button type="button" className={`pick r-${p.rarity} ${vClass(v)}${ver ? ` ver-${ver}` : ''}${selected ? ' sel' : ''}`} style={{ '--rc': S.cfg.rarities[p.rarity].color } as React.CSSProperties} onClick={onClick} title={title ?? p.name}>
      <img src={img} alt="" loading="lazy" draggable={false} />
      {isSpecial(v) && <span className={`ph ${vtClass(v)}`}>{variantName(v).slice(0, 6)}</span>}
      {isBlank(v) && +(draw ?? 0) > 0 && <img className="dr-tile" src={`/drawing/${draw}/photo?v=${drawingVersions[draw!] || 0}`} alt="" loading="lazy" draggable={false} />}
      {ver && <span className={`pver pver-${ver}`}>{ver === 'pu' ? 'PU' : verName(ver)}</span>}
      <span className="pn">{p.name}</span>
      <span className="pv">{fmt(item.value)}</span>
      {extra}
    </button>
  );
});
