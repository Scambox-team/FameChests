import { Avatar, type UserRef } from './UserLink';
import type { CosmeticView } from '../features/profile/cosmetics';

/** Ikona gracza z JEDNĄ wskazaną obramówką (podglądy kosmetyków, miniprofil, profil): to samo co `Avatar`, tylko `frame` brak = bez obramówki
 *  (zwykły `Avatar` bierze wtedy obramówkę z `user.frameImg`). */
export function FramedAvatar({ user, size, frame }: { user: UserRef; size: number; frame?: CosmeticView | null }) {
  return <Avatar user={user} size={size} frame={frame ?? null} />;
}
