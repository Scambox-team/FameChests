//! Panel admina „Happy Hours i szanse” (uprawnienie rangi `economy`, `/api/admin/economy*`): ustawienia happy hours i lucky
//! skrzynki, lista okien z wyliczonym zwrotem każdej skrzynki, odsłanianie lucky skrzynki dnia (z dziennikiem) oraz domyślne
//! szanse rzadkości dla wszystkich skrzynek. Logika i wzory: `src/economy.rs`. Gracze dostają tylko `economy::player_view`
//! (kiedy happy hour) w `/api/me` - nigdy zwrotu, wag ani lucky skrzynki.

use std::collections::HashSet;
use std::sync::Arc;

use axum::extract::State;
use chrono::{Duration, Local};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{ok, JsonBody};
use crate::auth::Admin;
use crate::catalog::{Catalog, Crate};
use crate::data::{base_game, g};
use crate::db::now;
use crate::economy::{self, Config, RarityOdds, Solve};
use crate::error::{bad, Res};
use crate::game::log_admin;
use crate::game::roll::ReturnModel;
use crate::lenient::NumOrText;
use crate::state::AppState;

fn solve_json(s: &Solve) -> Value {
    json!({"factor": s.factor, "base": s.base, "achieved": s.achieved, "status": s.status})
}

/// Skrzynki, których dotyczą happy hours i lucky (widok w panelu)
fn eligible_crates(cat: &Catalog) -> Vec<&Crate> {
    cat.crates.values().filter(|c| economy::eligible(c)).collect()
}

/// Okno z wyliczonym zwrotem każdej skrzynki (dla dziś; dla jutra wg dzisiejszego katalogu)
fn window_json(cat: &Arc<Catalog>, day: chrono::NaiveDate, w: &economy::Window, bonus: f64, ts: i64) -> Value {
    let crates: Vec<Value> = eligible_crates(cat)
        .into_iter()
        .filter_map(|c| {
            let s = economy::solve(cat, &c.id, w.target, bonus, ts)?;
            let mut v = solve_json(&s);
            v["id"] = json!(c.id);
            v["name"] = json!(c.name);
            Some(v)
        })
        .collect();
    json!({"day": day.to_string(), "start": w.start, "end": w.end, "night": w.night, "target": w.target, "crates": crates})
}

/// Wagi rzadkości do podglądu: skrzynka z własnymi szansami (`customOdds`) zostaje bez zmian, reszta dostaje nowe domyślne
fn preview_for(cat: &Catalog, cr: &Crate, odds: &RarityOdds) -> Option<f64> {
    if cr.custom_odds {
        return crate::game::roll::crate_return(cat, cr);
    }
    let present: HashSet<String> = cat.crate_people(cr).filter(|p| !p.is_special()).map(|p| p.rarity.clone()).collect();
    let w = economy::preview_weights(&present, odds);
    ReturnModel::with_weights(cat, cr, Some(&w)).map(|m| m.eval(1.0))
}

fn odds_json(cat: &Catalog, proposed: Option<&RarityOdds>) -> Value {
    let base = base_game();
    let current = g();
    let odds_now = RarityOdds::from_json(&json!({"weights": current.rarities.iter()
        .filter(|(r, _)| !matches!(r.as_str(), "secret" | "special"))
        .map(|(r, x)| (r.clone(), x.weight)).collect::<IndexMap<_, _>>(), "secret": current.secret_custom}));
    let shown = proposed.cloned().unwrap_or(odds_now.clone());
    let eff = shown.effective();
    let rarities: Vec<Value> = base
        .rarity_order
        .iter()
        .filter(|r| !matches!(r.as_str(), "secret" | "special"))
        .map(|r| {
            let d = &base.rarities[r];
            json!({"id": r, "name": d.name, "color": d.color, "value": d.value, "base": d.weight, "weight": eff[r],
                   "custom": (eff[r] - d.weight).abs() > 1e-12})
        })
        .collect();
    let crates: Vec<Value> = cat
        .crates
        .values()
        .filter(|c| !c.special && c.price > 0)
        .map(|c| {
            json!({"id": c.id, "name": c.name, "price": c.price, "mode": c.mode, "shop": c.shop, "customOdds": c.custom_odds,
                   "rtp": crate::game::roll::crate_return(cat, c), "preview": preview_for(cat, c, &shown)})
        })
        .collect();
    json!({"rarities": rarities, "secretOdds": base.secret_odds, "secret": shown.secret, "crates": crates,
           "isDefault": shown.is_default(), "gameJson": base.rarity_order.iter()
               .filter(|r| !matches!(r.as_str(), "secret" | "special")).map(|r| (r.clone(), base.rarities[r].weight)).collect::<IndexMap<_, _>>()})
}

/// Strona panelu: ustawienia, okna (dziś i jutro), dziennik odsłonięć (bez wskazania lucky skrzynki!) i domyślne szanse
pub async fn admin_economy(State(st): State<AppState>, Admin(_): Admin) -> Res {
    let cat = st.cat();
    let cfg = economy::config();
    let today = Local::now().date_naive();
    let ts = Local::now().timestamp();
    let bonus = cfg.happy_bonus;
    let cat2 = cat.clone();
    let cfg2 = cfg.clone();
    let (windows, odds, event) = tokio::task::spawn_blocking(move || {
        let mut windows = vec![];
        for (i, day) in [today, today + Duration::days(1)].into_iter().enumerate() {
            let row = economy::day_row(day).unwrap_or_default();
            for w in economy::windows_of(day, &row, &cfg2) {
                let mut j = window_json(&cat2, day, &w, bonus, ts);
                j["tomorrow"] = json!(i == 1);
                windows.push(j);
            }
        }
        let event = json!({
            "active": cat2.active_game_events().into_iter().map(|(id, name, end)| json!({"id": id, "name": name, "end": end})).collect::<Vec<_>>(),
            "crates": cat2.event_report(),
        });
        (windows, odds_json(&cat2, None), event)
    })
    .await
    .map_err(|e| anyhow::anyhow!("{e}"))?;
    let from = (today - Duration::days(economy::REVEAL_HISTORY_DAYS)).to_string();
    let rows: Vec<(String, String, f64)> =
        sqlx::query_as("SELECT day, admin_name, created_at FROM lucky_reveals WHERE day >= $1 ORDER BY created_at DESC")
            .bind(from)
            .fetch_all(&st.db)
            .await?;
    let mut history: Vec<Value> = vec![];
    for (day, admin, at) in rows {
        let entry = json!({"admin": admin, "at": at});
        match history.last_mut().filter(|h| h["day"] == json!(day)) {
            Some(h) => h["entries"].as_array_mut().expect("tablica").push(entry),
            None => history.push(json!({"day": day, "entries": [entry]})),
        }
    }
    let row = economy::day_row(today);
    ok(json!({
        "now": ts,
        "config": &*cfg,
        "defaults": Config::default(),
        "windows": windows,
        // zawsze tylko informacja, że lucky skrzynka jest wybrana - która, pokazuje dopiero „Odsłoń”
        "lucky": {"enabled": cfg.lucky_enabled, "set": row.as_ref().is_some_and(|r| r.lucky.is_some()), "today": today.to_string()},
        "history": history,
        "odds": odds,
        "event": event,
        "factorMax": economy::FACTOR_MAX,
    }))
}

fn field_f64(v: &Value, key: &str) -> Option<f64> {
    match v.get(key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().replace(',', ".").parse().ok(),
        _ => None,
    }
}

fn field_bool(v: &Value, key: &str) -> Option<bool> {
    v.get(key)?.as_bool()
}

/// Zapis ustawień (brakujące pola zostają bez zmian). Zmiana liczby okien albo godzin losuje dziś i jutro od nowa.
pub async fn admin_economy_config(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<Value>) -> Res {
    let old = (*economy::config()).clone();
    let mut c = old.clone();
    let f = |k: &str, d: f64| field_f64(&req, k).unwrap_or(d);
    c.happy_enabled = field_bool(&req, "happyEnabled").unwrap_or(c.happy_enabled);
    c.lucky_enabled = field_bool(&req, "luckyEnabled").unwrap_or(c.lucky_enabled);
    c.happy_min = f("happyMin", c.happy_min);
    c.happy_max = f("happyMax", c.happy_max);
    c.happy_bonus = f("happyBonus", c.happy_bonus);
    c.lucky_min = f("luckyMin", c.lucky_min);
    c.lucky_max = f("luckyMax", c.lucky_max);
    c.lucky_bonus = f("luckyBonus", c.lucky_bonus);
    c.event_enabled = field_bool(&req, "eventEnabled").unwrap_or(c.event_enabled);
    c.event_floor = f("eventFloor", c.event_floor);
    c.event_cap = f("eventCap", c.event_cap);
    let h = |k: &str, d: u32| field_f64(&req, k).filter(|x| *x >= 0.0).map_or(d, |x| x as u32);
    c.day_windows = h("dayWindows", c.day_windows);
    c.night_windows = h("nightWindows", c.night_windows);
    c.day_start = h("dayStart", c.day_start);
    c.night_start = h("nightStart", c.night_start);
    let c = c.clean();
    if (c.happy_max - c.happy_min).abs() > 100.0 || (c.lucky_max - c.lucky_min).abs() > 100.0 {
        return bad("Zakres zwrotu jest zbyt szeroki");
    }
    let mut tx = st.db.begin().await?;
    economy::save_config(&mut tx, &c).await?;
    let details = format!(
        "happy hours: {}, {}-{}%, okien {}+{} ({}:00-{}:00); lucky: {}, {}-{}%; premie {}/{} pp; wyrównanie eventu: {}, zwykłe warianty do {}%, zwrot najwyżej {}%",
        if c.happy_enabled { "włączone" } else { "wyłączone" },
        c.happy_min,
        c.happy_max,
        c.day_windows,
        c.night_windows,
        c.day_start,
        c.night_start,
        if c.lucky_enabled { "włączona" } else { "wyłączona" },
        c.lucky_min,
        c.lucky_max,
        c.happy_bonus,
        c.lucky_bonus,
        if c.event_enabled { "włączone" } else { "wyłączone" },
        c.event_floor,
        c.event_cap
    );
    log_admin(&mut tx, &me, "economy_config", None, &details).await?;
    tx.commit().await?;
    let mut conn = st.db.acquire().await?;
    economy::reload(&mut conn).await?;
    if economy::structure_changed(&old, &c) {
        let today = Local::now().date_naive();
        economy::reroll(&mut conn, today).await?;
        economy::reroll(&mut conn, today + Duration::days(1)).await?;
    }
    if (old.event_enabled, old.event_floor, old.event_cap) != (c.event_enabled, c.event_floor, c.event_cap) {
        st.refresh_catalog().await?;
    }
    economy::ensure(&mut conn, &st.cat()).await?;
    ok(json!({"ok": true}))
}

/// „Wylosuj ponownie dzisiejsze okna” (dziennik admina)
pub async fn admin_economy_reroll(State(st): State<AppState>, Admin(me): Admin) -> Res {
    let today = Local::now().date_naive();
    let mut tx = st.db.begin().await?;
    let row = economy::reroll(&mut tx, today).await?;
    let hours: Vec<String> = row.windows.iter().map(|w| format!("{}:00", w.hour)).collect();
    log_admin(&mut tx, &me, "economy_reroll", None, &format!("nowe okna na {today}: {}", hours.join(", "))).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

/// „Odsłoń”: pokazuje adminowi dzisiejszą lucky skrzynkę i jej zwrot; każde odsłonięcie trafia do dziennika (kto, kiedy)
pub async fn admin_economy_reveal(State(st): State<AppState>, Admin(me): Admin) -> Res {
    let cat = st.cat();
    let cfg = economy::config();
    let today = Local::now().date_naive();
    let Some(l) = economy::day_row(today).and_then(|r| r.lucky) else {
        return bad("Dziś nie ma lucky skrzynki (brak skrzynek, z których można ją wylosować)");
    };
    let mut tx = st.db.begin().await?;
    sqlx::query("INSERT INTO lucky_reveals (day, admin_id, admin_name, crate_id, created_at) VALUES ($1, $2, $3, $4, $5)")
        .bind(today.to_string())
        .bind(me.id)
        .bind(&me.username)
        .bind(&l.crate_id)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    // w dzienniku admina nie ma nazwy skrzynki: dziennik czyta każdy admin z uprawnieniem „log”
    log_admin(&mut tx, &me, "lucky_reveal", None, &format!("odsłonięto lucky skrzynkę dnia {today}")).await?;
    tx.commit().await?;
    let target = economy::lucky_target(&l, &cfg);
    let (cat2, id, bonus) = (cat.clone(), l.crate_id.clone(), cfg.lucky_bonus);
    let ts = Local::now().timestamp();
    let solve = tokio::task::spawn_blocking(move || economy::solve(&cat2, &id, target, bonus, ts)).await.map_err(|e| anyhow::anyhow!("{e}"))?;
    let cr = cat.crates.get(&l.crate_id);
    ok(json!({
        "day": today.to_string(),
        "crateId": l.crate_id,
        "name": cr.map_or(l.crate_id.clone(), |c| c.name.clone()),
        "inShop": cr.is_some_and(|c| c.shop),
        "enabled": cfg.lucky_enabled,
        "target": target,
        "solve": solve.as_ref().map(solve_json),
    }))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct OddsRequest {
    /// waga na rzadkość (puste = z game.json)
    weights: IndexMap<String, NumOrText>,
    /// własna waga tajnej (puste = automatycznie 1 na secretOdds)
    secret: Option<NumOrText>,
    /// przywróć wartości z game.json
    reset: bool,
}

/// Sprawdza dane z panelu i zamienia je na domyślne szanse (`reset` = wartości z game.json)
fn parse_odds(req: &OddsRequest) -> Result<RarityOdds, crate::error::AppError> {
    if req.reset {
        return Ok(RarityOdds::default());
    }
    let base = base_game();
    let mut raw = serde_json::Map::new();
    for (r, w) in &req.weights {
        if !base.rarities.contains_key(r) || matches!(r.as_str(), "secret" | "special") {
            continue;
        }
        match w.number() {
            Ok(Some(x)) if x.is_finite() && x >= 0.0 => {
                raw.insert(r.clone(), json!(x));
            }
            Ok(None) => {}
            _ => return Err(crate::error::AppError::bad("Szanse muszą być liczbami nie mniejszymi od zera")),
        }
    }
    let secret = match req.secret.as_ref().map(NumOrText::number) {
        None | Some(Ok(None)) => None,
        Some(Ok(Some(x))) if x.is_finite() && x >= 0.0 => Some(x),
        _ => return Err(crate::error::AppError::bad("Waga tajnej musi być liczbą nie mniejszą od zera")),
    };
    let odds = RarityOdds::from_json(&json!({"weights": raw, "secret": secret}));
    if odds.effective().values().sum::<f64>() <= 0.0 {
        return Err(crate::error::AppError::bad("Suma szans musi być większa od zera"));
    }
    Ok(odds)
}

/// Podgląd domyślnych szans bez zapisu: zwrot każdej skrzynki przy proponowanych szansach
pub async fn admin_economy_odds_preview(State(st): State<AppState>, Admin(_): Admin, JsonBody(req): JsonBody<OddsRequest>) -> Res {
    let odds = parse_odds(&req)?;
    let cat = st.cat();
    let v = tokio::task::spawn_blocking(move || odds_json(&cat, Some(&odds))).await.map_err(|e| anyhow::anyhow!("{e}"))?;
    ok(v)
}

/// Zapis domyślnych szans rzadkości: obowiązują wszystkie skrzynki bez własnych szans (losowanie, zwrot, podgląd szans, quest Wanted)
pub async fn admin_economy_odds(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<OddsRequest>) -> Res {
    let odds = parse_odds(&req)?;
    let mut tx = st.db.begin().await?;
    let details = if odds.is_default() {
        sqlx::query("DELETE FROM catalog_variants WHERE id = $1").bind(economy::ODDS_ROW).execute(&mut *tx).await?;
        "domyślne szanse rzadkości: wartości z game.json".to_owned()
    } else {
        sqlx::query(
            "INSERT INTO catalog_variants (id, data, deleted) VALUES ($1, $2, 0) ON CONFLICT(id) DO UPDATE SET data = excluded.data, deleted = 0",
        )
        .bind(economy::ODDS_ROW)
        .bind(odds.to_json().to_string())
        .execute(&mut *tx)
        .await?;
        let base = base_game();
        let parts: Vec<String> =
            odds.effective().iter().map(|(r, w)| format!("{} {} (było {})", base.rarities[r].name, w, base.rarities[r].weight)).collect();
        format!("domyślne szanse rzadkości: {}{}", parts.join(", "), odds.secret.map_or(String::new(), |s| format!("; tajna {s}")))
    };
    log_admin(&mut tx, &me, "rarity_odds", None, &details).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true, "odds": odds_json(&st.cat(), None)}))
}
