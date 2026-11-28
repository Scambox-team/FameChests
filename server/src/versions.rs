//! Wersje kart: coś RÓWNOLEGŁEGO do wariantów, nie zamiast nich. Karta (egzemplarz) może mieć wariant (Złota, Flagowa...) i do tego
//! jedną wersję; wersja NIE zmienia wartości karty, tylko dokłada coś od siebie:
//! - `pu` Powered Up: karta zdobyta w wymianie od drugiego gracza z pewną szansą staje się Powered Up (podwyższone HP i ataki),
//! - `lucky` Lucky: karta wygrana w kasynie bywa Lucky (jedna z wygranych, nie dodatkowa); postawiona w kasynie zwiększa szansę wygranej.
//! Wersja leży przy egzemplarzu w tabeli `card_versions` (`item_id` -> `items` ON DELETE CASCADE), więc idzie za kartą przy każdym
//! przekazaniu (rynek, wymiana, jackpot) i znika razem z nią. Ustawienia: `cardVersions` w game.json.

use std::collections::HashMap;

use crate::catalog::Catalog;
use crate::data::g;
use crate::db::{now, Conn};
use crate::game::roll::random;
use crate::game::ItemJson;

pub const PU: &str = "pu";
pub const LUCKY: &str = "lucky";

pub fn is_version(v: &str) -> bool {
    v == PU || v == LUCKY
}

/// Zapisuje wersję egzemplarza (jedna na kartę: nowa zastępuje starą)
pub async fn set(c: &mut Conn, item_id: i64, ver: &str) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO card_versions (item_id, ver, at) VALUES ($1, $2, $3) ON CONFLICT (item_id) DO UPDATE SET ver = EXCLUDED.ver, at = EXCLUDED.at")
        .bind(item_id)
        .bind(ver)
        .bind(now())
        .execute(c)
        .await?;
    Ok(())
}

/// Wersje podanych egzemplarzy (tylko te, które jakąś mają)
pub async fn of_items(c: &mut Conn, ids: &[i64]) -> sqlx::Result<HashMap<i64, String>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT item_id, ver FROM card_versions WHERE item_id = ANY($1)").bind(ids).fetch_all(c).await?;
    Ok(rows.into_iter().collect())
}

/// Dopisuje wersje do kart wysyłanych do przeglądarki
pub async fn attach(c: &mut Conn, items: &mut [ItemJson]) -> sqlx::Result<()> {
    let ids: Vec<i64> = items.iter().map(|i| i.id).collect();
    let map = of_items(c, &ids).await?;
    for i in items {
        i.ver = map.get(&i.id).cloned();
    }
    Ok(())
}

/// To samo dla jednej karty (albo żadnej)
pub async fn attach_opt(c: &mut Conn, item: Option<ItemJson>) -> sqlx::Result<Option<ItemJson>> {
    let Some(mut i) = item else { return Ok(None) };
    attach(c, std::slice::from_mut(&mut i)).await?;
    Ok(Some(i))
}

/// Udział Lucky w stawce (0..1): wartość postawionych kart Lucky / wartość całej stawki
pub async fn lucky_share(c: &mut Conn, cat: &Catalog, ids: &[i64]) -> sqlx::Result<f64> {
    let vers = of_items(c, ids).await?;
    if !vers.values().any(|v| v == LUCKY) {
        return Ok(0.0);
    }
    let rows: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT id, person_id, variant FROM items WHERE id = ANY($1)").bind(ids).fetch_all(c).await?;
    let (mut total, mut lucky) = (0.0, 0.0);
    for (id, pid, variant) in rows {
        let v = cat.person(&pid).map_or(0, |p| p.value(&variant)).max(1) as f64;
        total += v;
        if vers.get(&id).is_some_and(|x| x == LUCKY) {
            lucky += v;
        }
    }
    Ok(if total > 0.0 { lucky / total } else { 0.0 })
}

/// Szansa na ponowne losowanie przegranej przy danym udziale Lucky w stawce
pub fn second_chance_prob(share: f64) -> f64 {
    (g().card_versions.lucky.reroll * share).clamp(0.0, 1.0)
}

/// Czy przegrana dostaje drugie losowanie (kasyno: ruletka, bandyta, plinko, ulepszacz, wyścig solo)
pub fn second_chance(share: f64) -> bool {
    share > 0.0 && random() < second_chance_prob(share)
}

/// Wymiana: każda karta, którą gracz dostał od drugiego, z szansą `tradeChance` staje się Powered Up (jeśli nie ma jeszcze wersji).
/// Zwraca numery kart, które zostały Powered Up.
pub async fn roll_trade(c: &mut Conn, cat: &Catalog, ids: &[i64]) -> sqlx::Result<Vec<i64>> {
    let chance = g().card_versions.pu.trade_chance;
    if ids.is_empty() || chance <= 0.0 {
        return Ok(vec![]);
    }
    let have = of_items(c, ids).await?;
    let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, person_id FROM items WHERE id = ANY($1)").bind(ids).fetch_all(&mut *c).await?;
    let mut made = vec![];
    for (id, pid) in rows {
        if have.contains_key(&id) || cat.person(&pid).is_none_or(|p| p.is_special()) {
            continue;
        }
        if random() < chance {
            set(c, id, PU).await?;
            made.push(id);
        }
    }
    Ok(made)
}

/// Wersja wygranej karty w kasynie: z szansą `casinoChance` Lucky
pub fn roll_casino() -> Option<&'static str> {
    (random() < g().card_versions.lucky.casino_chance).then_some(LUCKY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_is_sane() {
        let c = &g().card_versions;
        assert!(c.pu.mult > 1.0 && (0.0..=1.0).contains(&c.pu.trade_chance));
        assert!((0.0..=1.0).contains(&c.lucky.casino_chance) && (0.0..=1.0).contains(&c.lucky.reroll));
    }

    #[test]
    fn second_chance_scales_with_the_lucky_share() {
        let r = g().card_versions.lucky.reroll;
        assert_eq!(second_chance_prob(0.0), 0.0);
        assert!((second_chance_prob(1.0) - r).abs() < 1e-12);
        assert!(second_chance_prob(0.5) < second_chance_prob(1.0));
        assert!(!second_chance(0.0));
    }
}
