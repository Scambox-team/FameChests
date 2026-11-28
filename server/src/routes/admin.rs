//! Panel admina: katalog (skrzynki, karty, zdjęcia), gracze (blokady, pieniądze, skrzynki, dostęp, linki do resetu hasła), wiadomości
//! do graczy, linki do kart specjalnych, dziennik działań adminów.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use axum::extract::{Multipart, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use indexmap::{IndexMap, IndexSet};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use serde_with::serde_as;
use unicode_normalization::UnicodeNormalization;

use super::{ok, JsonBody};
use crate::auth::{user_by_id, Admin, User, UserView};
use crate::catalog::{self, Catalog, Person, RawAbility, RawArenaCfg, RawCard, Table};
use crate::data::g;
use crate::db::{now, Conn};
use crate::error::{bad, fail, AppError, Res};
use crate::game::views::{img_version, variant_photos, CrateJson};
use crate::game::*;
use crate::gotrue::mask_email;
use crate::images::{Crop, Kind};
use crate::lenient::{Num, NumOrText};
use crate::state::AppState;
use crate::text::{clean, fmt_money_signed, Truncate};

fn yes() -> bool {
    true
}

fn not_found(msg: &str) -> AppError {
    AppError::with_status(StatusCode::NOT_FOUND, msg)
}

/// Konto właściciela (OWNER_IDS) zmienia tylko właściciel: inaczej zwykły admin zmieniłby mu hasło, zalogował się
/// na jego konto i pobrał kopię bazy. Dotyczy hasła, admina, blokady, usunięcia konta i kart.
fn guard_owner(st: &AppState, me: &User, target: i64) -> Res<()> {
    if st.cfg.is_owner(target) && !st.cfg.is_owner(me.id) {
        return fail(StatusCode::FORBIDDEN, "To konto właściciela - może je zmieniać tylko właściciel");
    }
    Ok(())
}

/// Identyfikator z nazwy: "Skrzynia Królów" -> "skrzynia_krolow"
pub(super) fn slug(text: &str) -> String {
    static NON_ALNUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-zA-Z0-9]+").unwrap());
    let ascii: String = text.replace('ł', "l").replace('Ł', "L").nfkd().filter(char::is_ascii).collect();
    let t = NON_ALNUM.replace_all(&ascii, "_").trim_matches('_').to_lowercase();
    if t.is_empty() {
        "x".into()
    } else {
        t
    }
}

/// `base`, a gdy zajęte - `base_2`, `base_3`...
pub(super) fn unique_id<'a>(base: &str, taken: impl IntoIterator<Item = &'a String>) -> String {
    let taken: HashSet<&String> = taken.into_iter().collect();
    std::iter::once(base.to_owned()).chain((2..).map(|i| format!("{base}_{i}"))).find(|k| !taken.contains(k)).expect("wolny id")
}

/// Gracz dostał pieniądze / skrzynki od admina - na stałe znika z rankingu
async fn mark_money_generated(c: &mut Conn, uid: i64) -> sqlx::Result<()> {
    sqlx::query!("UPDATE users SET money_generated = 1 WHERE id = $1", uid).execute(c).await?;
    Ok(())
}

// ---------------------------------------------------------------- wiadomości do graczy
// Admin wybiera od kiedy do kiedy wiadomość jest aktywna (przeglądarka wysyła gotowe znaczniki czasu); każdy gracz,
// który wejdzie do gry w tym czasie, zobaczy ją raz. Wiadomość może mieć własne zdjęcie (image_cache/__msg_<id>.webp,
// adres /msgimg/<id>); bez niego gra pokazuje domyślny obrazek okienek (static/img/notice-default.webp).

fn message_image_id(mid: i64) -> String {
    format!("__msg_{mid}")
}

/// Adres zdjęcia wiadomości (z wersją, żeby po podmianie przeglądarka pobrała nowe) - None, gdy go nie ma
pub fn message_image_url(st: &AppState, mid: i64) -> Option<String> {
    let path = st.images.find(&message_image_id(mid), &crate::images::Kind::Main)?;
    Some(format!("/msgimg/{mid}?v={}", crate::images::file_mtime(&path) as i64 % 1_000_000_000))
}

/// /msgimg/<id> - zdjęcie wiadomości (dla zalogowanych)
pub async fn message_image(
    State(st): State<AppState>,
    crate::auth::Me(_): crate::auth::Me,
    Path(mid): Path<i64>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Res {
    let path = st.images.find(&message_image_id(mid), &crate::images::Kind::Main).ok_or(AppError::Status(StatusCode::NOT_FOUND))?;
    let cache = format!("public, max-age={}", if q.contains_key("v") { 30 * 86400 } else { 0 });
    crate::web::send_file(&path, crate::images::mimetype(&path), &headers, &cache).await
}

/// Zdjęcie wiadomości: plik `image` (zapis jako WebP) albo `remove=1`
pub async fn admin_message_image(State(st): State<AppState>, Admin(me): Admin, Path(mid): Path<i64>, mp: Multipart) -> Res {
    let form = super::variants::Form::read(mp).await?;
    let mut tx = st.db.begin().await?;
    let title = sqlx::query_scalar!("SELECT title FROM admin_messages WHERE id = $1", mid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| not_found("Nie ma takiej wiadomości"))?;
    let action = if let Some(blob) = form.upload("image") {
        st.images.save(&message_image_id(mid), blob, &crate::images::Kind::Main).map_err(AppError::bad)?;
        "message_image"
    } else if form.fields.get("remove").map(String::as_str) == Some("1") {
        st.images.delete(&message_image_id(mid), &crate::images::Kind::Main);
        "message_image_delete"
    } else {
        return bad("Wybierz plik");
    };
    log_admin(&mut tx, &me, action, None, &title).await?;
    tx.commit().await?;
    ok(json!({"ok": true, "image": message_image_url(&st, mid)}))
}

#[derive(Serialize)]
struct MessageView {
    id: i64,
    title: String,
    body: String,
    start: f64,
    end: f64,
    admin: String,
    seen: i64,
}

pub async fn admin_messages_list(State(st): State<AppState>, Admin(_): Admin) -> Res {
    let messages: Vec<MessageView> = sqlx::query_as!(
        MessageView,
        r#"SELECT m.id, m.title, m.body, m.starts_at AS start, m.ends_at AS "end", m.admin_name AS admin,
                  (SELECT COUNT(*) FROM admin_message_seen s WHERE s.message_id = m.id) AS "seen!"
           FROM admin_messages m ORDER BY starts_at DESC"#
    )
    .fetch_all(&st.db)
    .await?;
    let messages: Vec<Value> = messages
        .iter()
        .map(|m| {
            let mut v = json!(m);
            v["image"] = json!(message_image_url(&st, m.id));
            v
        })
        .collect();
    ok(json!({"messages": messages}))
}

#[serde_as]
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MessageRequest {
    title: String,
    body: String,
    #[serde_as(as = "Option<Num>")]
    start: Option<f64>,
    #[serde_as(as = "Option<Num>")]
    end: Option<f64>,
}

pub async fn admin_messages_add(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<MessageRequest>) -> Res {
    let title = clean(&req.title, 100);
    let body = clean(&req.body.replace("\r\n", "\n"), 2000);
    let (Some(start), Some(end)) = (req.start, req.end) else { return bad("Podaj początek i koniec wyświetlania") };
    if title.is_empty() || body.is_empty() {
        return bad("Podaj tytuł i treść wiadomości");
    }
    if end <= start {
        return bad("Koniec musi być później niż początek");
    }
    if end <= now() {
        return bad("Ta wiadomość już by się skończyła - wybierz późniejszy koniec");
    }
    let mut tx = st.db.begin().await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO admin_messages (title, body, starts_at, ends_at, created_at, admin_name) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    )
    .bind(&title)
    .bind(&body)
    .bind(start)
    .bind(end)
    .bind(now())
    .bind(&me.username)
    .fetch_one(&mut *tx)
    .await?;
    log_admin(&mut tx, &me, "message_add", None, &title).await?;
    tx.commit().await?;
    ok(json!({"ok": true, "id": id}))
}

pub async fn admin_messages_delete(State(st): State<AppState>, Admin(me): Admin, Path(mid): Path<i64>) -> Res {
    let mut tx = st.db.begin().await?;
    let title = sqlx::query_scalar!("SELECT title FROM admin_messages WHERE id = $1", mid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| not_found("Nie ma takiej wiadomości"))?;
    sqlx::query!("DELETE FROM admin_message_seen WHERE message_id = $1", mid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM admin_messages WHERE id = $1", mid).execute(&mut *tx).await?;
    log_admin(&mut tx, &me, "message_delete", None, &title).await?;
    tx.commit().await?;
    st.images.delete(&message_image_id(mid), &crate::images::Kind::Main);
    ok(json!({"ok": true}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct LogQuery {
    limit: Option<i64>,
}

#[derive(Serialize)]
struct LogEntry {
    id: i64,
    time: f64,
    admin: String,
    action: String,
    target: String,
    details: String,
}

pub async fn admin_log_list(State(st): State<AppState>, Admin(_): Admin, Query(q): Query<LogQuery>) -> Res {
    let limit = q.limit.unwrap_or(300).clamp(1, 1000);
    let log: Vec<LogEntry> = sqlx::query_as!(
        LogEntry,
        "SELECT id, created_at AS time, admin_name AS admin, action, target_name AS target, details
         FROM admin_log ORDER BY id DESC LIMIT $1",
        limit
    )
    .fetch_all(&st.db)
    .await?;
    ok(json!({"log": log}))
}

// ---------------------------------------------------------------- katalog

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminCrate {
    #[serde(flatten)]
    info: CrateJson,
    builtin: bool,
    modified: bool,
    hidden: bool,
    /// szanse ustawione przez admina (bez wyliczonej szansy tajnej karty)
    custom_weights: IndexMap<String, f64>,
    /// szanse rzadkości tej skrzynki są niestandardowe (zaznaczone przez admina)
    custom_odds: bool,
    /// gracze z dostępem do skrzynki z ograniczeniem
    allowed: Vec<i64>,
    /// współczynnik zwrotu (oczekiwana wartość karty / cena; 0,9 = 90%)
    #[serde(skip_serializing_if = "Option::is_none")]
    rtp: Option<f64>,
}

/// Zdjęcia karty w panelu admina
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Photos {
    has_image: bool,
    has_alt: bool,
    card_variants: Vec<String>,
    variant_photos: IndexMap<String, i64>,
    imgv: i64,
}

impl Photos {
    fn new(st: &AppState, cat: &Catalog, pid: &str) -> Photos {
        Photos {
            has_image: st.images.find(pid, &Kind::Main).is_some(),
            has_alt: st.images.find(pid, &Kind::Alt).is_some(),
            card_variants: cat.photo_variants(pid),
            variant_photos: variant_photos(&st.images, cat, pid),
            imgv: img_version(&st.images, pid),
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum AdminCard {
    Live {
        #[serde(flatten)]
        person: Arc<Person>,
        texts: IndexMap<String, String>,
        bibi: bool,
        wiki: Option<(String, String)>,
        builtin: bool,
        modified: bool,
        #[serde(flatten)]
        photos: Photos,
        owned: i64,
        hidden: bool,
    },
    /// wbudowana karta ukryta przez admina (do przywrócenia)
    Hidden {
        id: String,
        number: i64,
        #[serde(flatten)]
        raw: Box<RawCard>,
        #[serde(flatten)]
        photos: Photos,
        owned: i64,
        hidden: bool,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminCatalog<'a> {
    /// ile skrzynek ma być dziś w sklepie (rotacyjne uzupełniają do tej liczby) i ile jest
    shop_size: usize,
    shop_count: usize,
    crates: Vec<AdminCrate>,
    cards: Vec<AdminCard>,
    rarities: &'a Value,
    rarity_order: &'a [String],
    types: &'a Value,
    ability_kinds: &'a Value,
    max_extra_abilities: usize,
    arena: Value,
    variants: &'a Value,
    exclusive_variants: &'a [String],
    variant_enabled: IndexMap<&'a str, bool>,
    special_variants: &'a [String],
    special_sources: &'a Value,
    special_crate: &'a str,
    card_text_slots: &'a IndexMap<String, String>,
    easter_egg: Value,
    egg_chance: f64,
    default_price: i64,
    users: Vec<UserView>,
}

pub async fn admin_catalog(State(st): State<AppState>, Admin(_): Admin) -> Res {
    let cat = st.cat();
    let g = g();
    let mut c = st.db.acquire().await?;
    let counts: HashMap<String, i64> = sqlx::query!(r#"SELECT person_id, COUNT(*) AS "n!" FROM items GROUP BY person_id"#)
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .map(|r| (r.person_id, r.n))
        .collect();
    let mut access: HashMap<String, Vec<i64>> = HashMap::new();
    for r in sqlx::query!("SELECT user_id, crate_id FROM crate_access").fetch_all(&mut *c).await? {
        access.entry(r.crate_id).or_default().push(r.user_id);
    }
    let allowed = |cid: &str| access.get(cid).cloned().unwrap_or_default();
    let mut crates: Vec<AdminCrate> = cat
        .crates
        .values()
        .map(|cr| AdminCrate {
            info: CrateJson::new(&cat, cr),
            builtin: cr.builtin,
            modified: cr.modified,
            hidden: false,
            custom_weights: cr
                .weights
                .iter()
                .filter(|(r, _)| !(*r == "secret" && cr.auto_secret))
                .map(|(r, w)| (r.clone(), *w))
                .collect(),
            custom_odds: cr.custom_odds,
            allowed: allowed(&cr.id),
            rtp: crate::game::roll::crate_return(&cat, cr),
        })
        .collect();
    crates.extend(cat.hidden_crates.iter().map(|(cid, cr)| AdminCrate {
        info: CrateJson::hidden(cid, cr),
        builtin: true,
        modified: false,
        hidden: true,
        custom_weights: cr.weights.clone(),
        custom_odds: cr.custom_odds,
        allowed: allowed(cid),
        rtp: None,
    }));
    let owned = |pid: &str| counts.get(pid).copied().unwrap_or(0);
    let mut cards: Vec<AdminCard> = cat
        .people
        .values()
        .map(|p| AdminCard::Live {
            person: p.clone(),
            texts: p.texts.clone(),
            bibi: p.bibi,
            wiki: p.wiki.clone(),
            builtin: p.builtin,
            modified: p.modified,
            photos: Photos::new(&st, &cat, &p.id),
            owned: owned(&p.id),
            hidden: false,
        })
        .collect();
    cards.extend(cat.hidden_cards.iter().filter(|(_, p)| p.crate_.as_ref().is_some_and(|c| cat.crates.contains_key(c))).map(
        |(pid, p)| AdminCard::Hidden {
            id: pid.clone(),
            number: 0,
            raw: Box::new(p.clone()),
            photos: Photos::new(&st, &cat, pid),
            owned: owned(pid),
            hidden: true,
        },
    ));
    let users = sqlx::query_as!(User, "SELECT * FROM users ORDER BY LOWER(username)").fetch_all(&mut *c).await?;
    ok(AdminCatalog {
        shop_size: catalog::shop_size(&mut c).await?,
        shop_count: cat.crates.values().filter(|c| c.shop).count(),
        crates,
        cards,
        rarities: &g.rarities_json,
        rarity_order: &g.rarity_order,
        types: &g.types_json,
        ability_kinds: &g.ability_kinds,
        max_extra_abilities: g.max_extra_abilities,
        arena: json!({"effects": g.arena_effects_json, "visuals": g.arena_visuals, "targets": g.arena_targets,
                      "effectTargets": g.arena_effect_targets, "maxEffects": g.max_ability_effects}),
        variants: &g.variants_json,
        exclusive_variants: &g.crate_variants,
        variant_enabled: g.crate_variants.iter().map(|v| (v.as_str(), cat.variant_enabled(v))).collect(),
        special_variants: &g.special_variants,
        special_sources: &g.special_sources_json,
        special_crate: &g.special_crate,
        card_text_slots: &g.card_text_slots,
        easter_egg: super::variants::easter_egg_json(&st),
        egg_chance: g.easter_egg_chance,
        default_price: g.crate_price,
        users: users.iter().map(|u| u.view(&cat)).collect(),
    })
}

/// Formularz skrzynki z panelu admina (pola formularza - liczby jako tekst)
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct CrateRequest {
    /// brak = nowa skrzynka
    id: Option<String>,
    name: String,
    short: String,
    code: String,
    emoji: String,
    color1: String,
    color2: String,
    price: Option<NumOrText>,
    desc: String,
    #[serde(default = "yes")]
    shop: bool,
    /// tryb (catalog::CRATE_MODES); brak = z pola "shop" (stary formularz)
    mode: String,
    #[serde(rename = "seasonFrom")]
    season_from: String,
    #[serde(rename = "seasonTo")]
    season_to: String,
    restricted: bool,
    variants: Vec<String>,
    weights: IndexMap<String, NumOrText>,
    /// niestandardowe szanse rzadkości (wagi z `weights` zamiast stałych domyślnych)
    #[serde(rename = "customOdds")]
    custom_odds: bool,
    /// lista graczy z dostępem (brak = bez zmian)
    allowed: Option<Vec<i64>>,
}

fn or<'a>(value: &'a str, default: &'a str) -> &'a str {
    if value.is_empty() {
        default
    } else {
        value
    }
}

#[derive(Deserialize)]
pub struct ShopSizeRequest {
    size: NumOrText,
}

/// Liczba skrzynek w sklepie: stałe i sezonowe są zawsze, rotacyjne uzupełniają do tej liczby
pub async fn admin_shop_size(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<ShopSizeRequest>) -> Res {
    let size = match req.size.integer() {
        Ok(Some(n)) if (1..=catalog::SHOP_SIZE_MAX).contains(&n) => n,
        _ => return bad("Liczba skrzynek w sklepie: od 1 do 50"),
    };
    let mut tx = st.db.begin().await?;
    sqlx::query("INSERT INTO state (key, value) VALUES ('shop_size', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(size)
        .execute(&mut *tx)
        .await?;
    log_admin(&mut tx, &me, "shop_size", None, &format!("skrzynek w sklepie: {size}")).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true, "shopCount": st.cat().crates.values().filter(|c| c.shop).count()}))
}

pub async fn admin_save_crate(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<CrateRequest>) -> Res {
    let cat = st.cat();
    let g = g();
    let name = req.name.trim();
    if name.is_empty() {
        return bad("Podaj nazwę skrzynki");
    }
    let price = match req.price.as_ref().map(NumOrText::integer).transpose() {
        Ok(p) => p.flatten().filter(|p| *p != 0).unwrap_or(g.crate_price).clamp(1, 1_000_000),
        Err(_) => return bad("Nieprawidłowa cena"),
    };
    let mut weights = Map::new();
    for (rarity, w) in &req.weights {
        if !g.rarities.contains_key(rarity) {
            continue;
        }
        match w.number() {
            Ok(Some(w)) => {
                weights.insert(rarity.clone(), json!(w.clamp(0.0, 1000.0)));
            }
            Ok(None) => {}
            Err(_) => return bad("Szanse muszą być liczbami"),
        }
    }
    let name = name.truncate_chars(60);
    let mut fields = Map::new();
    fields.insert("name".into(), json!(name));
    fields.insert("short".into(), json!(clean(or(&req.short, &name), 24)));
    fields.insert("code".into(), json!(clean(or(&req.code, &name.truncate_chars(2)), 4).to_uppercase().truncate_chars(4)));
    fields.insert("emoji".into(), json!(clean(or(&req.emoji, "📦"), 8)));
    fields.insert("color1".into(), json!(or(&req.color1, "#888888")));
    fields.insert("color2".into(), json!(or(&req.color2, "#333333")));
    fields.insert("price".into(), json!(price));
    fields.insert("desc".into(), json!(clean(&req.desc, 120)));
    let mode = match req.mode.as_str() {
        m if catalog::CRATE_MODES.contains(&m) => m,
        _ if req.shop => "rotation",
        _ => "disabled",
    };
    let (from, to) = (catalog::season_date(&req.season_from), catalog::season_date(&req.season_to));
    if mode == "seasonal" && (from.is_empty() || to.is_empty()) {
        return bad("Skrzynka sezonowa potrzebuje daty początku i końca");
    }
    if mode == "seasonal" && from > to {
        return bad("Koniec sezonu jest przed jego początkiem");
    }
    fields.insert("shop".into(), json!(matches!(mode, "fixed" | "rotation" | "seasonal")));
    fields.insert("mode".into(), json!(mode));
    fields.insert("seasonFrom".into(), json!(from));
    fields.insert("seasonTo".into(), json!(to));
    fields.insert("restricted".into(), json!(req.restricted));
    // warianty przypięte do skrzynki - każdy wariant wypada tylko ze skrzynek, do których jest przypięty
    fields.insert("variants".into(), json!(g.crate_variants.iter().filter(|v| req.variants.contains(v)).collect::<Vec<_>>()));
    fields.insert("variantsAll".into(), json!(true));
    fields.insert("weights".into(), Value::Object(weights));
    fields.insert("customOdds".into(), json!(req.custom_odds));
    let given = req.id.filter(|id| !id.is_empty());
    let cid = given.clone().unwrap_or_else(|| unique_id(&slug(&name), cat.crates.keys().chain(cat.hidden_crates.keys())));
    let mut tx = st.db.begin().await?;
    let details = format!("{}{name} · cena {price} $", if given.is_none() { "nowa: " } else { "" });
    log_admin(&mut tx, &me, "crate_save", None, &details).await?;
    catalog::save_override(&mut tx, Table::Crates, &cid, fields).await?;
    if let Some(allowed) = req.allowed {
        sqlx::query!("DELETE FROM crate_access WHERE crate_id = $1", cid).execute(&mut *tx).await?;
        sqlx::query!(
            "INSERT INTO crate_access (user_id, crate_id) SELECT DISTINCT u, $2 FROM UNNEST($1::bigint[]) AS u ON CONFLICT DO NOTHING",
            &allowed,
            cid
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true, "id": cid}))
}

pub async fn admin_delete_crate(State(st): State<AppState>, Admin(me): Admin, Path(cid): Path<String>) -> Res {
    let cat = st.cat();
    let cr = cat.crates.get(&cid).ok_or_else(|| not_found("Nie ma takiej skrzynki"))?;
    let mut tx = st.db.begin().await?;
    log_admin(&mut tx, &me, "crate_delete", None, &format!("{}{}", cr.name, if cr.builtin { " (ukryta)" } else { "" })).await?;
    if cr.builtin {
        catalog::mark_deleted(&mut tx, Table::Crates, &cid).await?; // wbudowaną tylko ukrywamy
    } else {
        catalog::remove_row(&mut tx, Table::Crates, &cid).await?;
        sqlx::query!("DELETE FROM crate_access WHERE crate_id = $1", cid).execute(&mut *tx).await?;
        // karty tylko z tej skrzynki znikają razem z nią
        for p in cat.crate_people(cr).filter(|p| !p.builtin && p.crates == [cid.clone()]) {
            catalog::remove_row(&mut tx, Table::Cards, &p.id).await?;
        }
    }
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true}))
}

pub async fn admin_restore_crate(State(st): State<AppState>, Admin(me): Admin, Path(cid): Path<String>) -> Res {
    let builtin = catalog::builtin_crate(&cid).ok_or_else(|| AppError::bad("To nie jest wbudowana skrzynka"))?;
    let mut tx = st.db.begin().await?;
    catalog::remove_row(&mut tx, Table::Crates, &cid).await?;
    log_admin(&mut tx, &me, "crate_restore", None, builtin.get("name").and_then(Value::as_str).unwrap_or_default()).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true}))
}

/// Odpina wszystkie karty od skrzynki (karty zostają w grze i u graczy). Karta, która nie ma innej skrzynki, zostaje:
/// bez skrzynki nie mogłaby istnieć. Skrzynka Czarnych dziedziczy karty po Białych, więc czyszczą się obie.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct TestOpenRequest {
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestDrop {
    id: i64,
    person: String,
    variant: String,
    value: i64,
    created: f64,
    fav: bool,
    first: bool,
    test: bool,
}

/// Czyste losowanie testowego otwarcia: to samo `roll` co prawdziwe otwarcie, nic nie zapisuje (id ujemne, tymczasowe)
pub fn roll_test_drops(cat: &Catalog, cr: &catalog::Crate, count: i64) -> Result<Vec<TestDrop>, AppError> {
    if cr.special {
        return Err(AppError::bad("Karty specjalne zdobywa się w kasynie albo z linku — tej skrzynki nie da się losować"));
    }
    let now = now();
    (0..count)
        .map(|i| {
            let (person, variant) = crate::game::roll::roll(cat, cr).ok_or_else(|| AppError::bad("Ta skrzynka jest pusta"))?;
            Ok(TestDrop {
                id: -(i + 1),
                value: person.value(&variant),
                person: person.id.clone(),
                variant,
                created: now,
                fav: false,
                first: false,
                test: true,
            })
        })
        .collect()
}

/// Testowe otwarcie dowolnej skrzynki przez admina: prawdziwe losowanie, zero zapisu (poza wpisem w dzienniku admina)
pub async fn admin_test_open(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(cid): Path<String>,
    JsonBody(req): JsonBody<TestOpenRequest>,
) -> Res {
    let cat = st.cat();
    let cr = cat.crates.get(&cid).ok_or_else(|| not_found("Nie ma takiej skrzynki"))?;
    if !(1..=10).contains(&req.count) {
        return bad("Liczba otwarć: od 1 do 10");
    }
    let drops = roll_test_drops(&cat, cr, req.count)?;
    let mut c = st.db.acquire().await?;
    log_admin(&mut c, &me, "crate_test_open", None, &format!("{} ({}): {}", cr.name, cr.id, req.count)).await?;
    ok(json!({"test": true, "crate": cr.id, "drops": drops}))
}

pub async fn admin_clear_crate(State(st): State<AppState>, Admin(me): Admin, Path(cid): Path<String>) -> Res {
    let cat = st.cat();
    let cr = cat.crates.get(&cid).ok_or_else(|| not_found("Nie ma takiej skrzynki"))?;
    let g = g();
    let chess = [&g.chess.crate_white, &g.chess.crate_black];
    let drop: Vec<&String> = if chess.contains(&&cid) { chess.to_vec() } else { vec![&cid] };
    // pełna lista: wbudowane "shared" nie wrócą po następnym złożeniu katalogu (merge_cards)
    let crates_seen: std::collections::BTreeSet<&String> = cat.crates.keys().chain(cat.hidden_crates.keys()).collect();
    let (mut removed, mut kept) = (0, 0);
    let mut tx = st.db.begin().await?;
    for p in cat.crate_people(cr) {
        let left: Vec<&String> = p.crates.iter().filter(|c| !drop.contains(c)).collect();
        let Some(main) = left.first() else {
            kept += 1;
            continue;
        };
        let exclusive: Vec<&String> = p.exclusive.iter().filter(|c| !drop.contains(c)).collect();
        let mut fields = Map::new();
        fields.insert("crate".into(), json!(main));
        fields.insert("crates".into(), json!(left));
        fields.insert("exclusive".into(), json!(exclusive));
        fields.insert("crates_seen".into(), json!(crates_seen));
        catalog::save_override(&mut tx, Table::Cards, &p.id, fields).await?;
        removed += 1;
    }
    log_admin(&mut tx, &me, "crate_clear", None, &format!("{}: odpięto {removed}, zostało {kept}", cr.name)).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"removed": removed, "kept": kept}))
}

/// Formularz karty z panelu admina (multipart: pola + pliki zdjęć)
#[derive(Default)]
struct CardForm {
    fields: Vec<(String, String)>,
    files: HashMap<String, (String, Vec<u8>)>,
}

impl CardForm {
    async fn read(mut mp: Multipart) -> Res<CardForm> {
        let invalid = |e: axum::extract::multipart::MultipartError| AppError::bad(format!("Nieprawidłowy formularz: {e}"));
        let mut form = CardForm::default();
        while let Some(field) = mp.next_field().await.map_err(invalid)? {
            let name = field.name().unwrap_or_default().to_owned();
            match field.file_name().map(str::to_owned) {
                Some(filename) => {
                    let bytes = field.bytes().await.map_err(invalid)?;
                    form.files.insert(name, (filename, bytes.to_vec()));
                }
                None => {
                    let text = field.text().await.map_err(invalid)?;
                    form.fields.push((name, text));
                }
            }
        }
        Ok(form)
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.fields.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    /// pole albo pusty napis
    fn text(&self, key: &str) -> &str {
        self.get(key).unwrap_or_default()
    }

    fn list<'a>(&'a self, key: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.fields.iter().filter(move |(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    /// wgrany plik (z nazwą)
    fn upload(&self, key: &str) -> Option<&[u8]> {
        self.files.get(key).filter(|(name, _)| !name.is_empty()).map(|(_, b)| b.as_slice())
    }

    /// liczba z pola (puste = `default`); None = to nie liczba
    fn int(&self, key: &str, default: i64) -> Option<i64> {
        let v = self.text(key).trim();
        if v.is_empty() {
            Some(default)
        } else {
            v.parse().ok()
        }
    }
}

/// Zdjęcie z formularza: plik > adres URL > usunięcie. None = bez zmian. Pole `crop<suffix>` (JSON {x,y,w,h} jako ułamki
/// oryginału) wycina kadr z pliku albo z pobranego zdjęcia.
async fn update_photo(st: &AppState, form: &CardForm, pid: &str, kind: &Kind, suffix: &str) -> Option<Result<(), String>> {
    let crop = match Crop::parse(form.text(&format!("crop{suffix}"))) {
        Ok(c) => c,
        Err(e) => return Some(Err(e)),
    };
    if let Some(blob) = form.upload(&format!("image{suffix}")) {
        return Some(st.images.save_cropped(pid, blob, kind, crop));
    }
    let url = form.text(&format!("image_url{suffix}")).trim();
    if !url.is_empty() {
        return Some(st.images.save_url_cropped(pid, url, kind, crop).await);
    }
    if form.get(&format!("remove{suffix}")) == Some("1") {
        st.images.delete(pid, kind);
        return Some(Ok(()));
    }
    None
}

pub async fn admin_save_card(State(st): State<AppState>, Admin(me): Admin, mp: Multipart) -> Res {
    let form = CardForm::read(mp).await?;
    let cat = st.cat();
    let g = g();
    let name = form.text("name").trim().to_owned();
    let mut chosen: IndexSet<&str> = form.list("crates").collect();
    if chosen.is_empty() {
        chosen.extend(form.get("crate"));
    }
    // karta specjalna jest tylko w skrzynce kart specjalnych (której nie da się otworzyć), a zwykła karta - nigdy
    let crates: Vec<String> = if form.get("rarity") == Some("special") && cat.crates.contains_key(&g.special_crate) {
        vec![g.special_crate.clone()]
    } else {
        chosen.into_iter().filter(|c| cat.crates.get(*c).is_some_and(|cr| !cr.special)).map(str::to_owned).collect()
    };
    if name.is_empty() {
        return bad("Podaj nazwę karty");
    }
    let Some(main_crate) = crates.first().cloned() else { return bad("Wybierz co najmniej jedną skrzynkę") };
    let (Some(rarity), Some(type_)) =
        (form.get("rarity").filter(|r| g.rarities.contains_key(*r)), form.get("type").filter(|t| g.types.contains_key(*t)))
    else {
        return bad("Nieprawidłowa rzadkość lub typ");
    };
    let (Some(hp), Some(dmg)) = (form.int("hp", 50), form.int("dmg", 30)) else {
        return bad("HP i obrażenia muszą być liczbami");
    };
    let dmg2 = form.int("dmg2", 0).unwrap_or(0).clamp(0, 9999);
    let wiki_title = form.text("wiki_title").trim().to_owned();
    let wiki_lang = clean(or(form.text("wiki_lang"), "pl"), 5);
    let wiki = (!wiki_title.is_empty()).then(|| (wiki_lang, wiki_title.clone()));
    let kind = |k: &str| form.get(k).filter(|x| g.ability_kinds.get(*x).is_some()).unwrap_or("off").to_owned();
    let abilities: Vec<RawAbility> = form
        .list("ab_name")
        .zip(form.list("ab_kind"))
        .zip(form.list("ab_value"))
        .map(|((name, kind), value)| RawAbility {
            name: name.into(),
            kind: Some(kind.into()),
            value: value.trim().parse().unwrap_or(0),
        })
        .collect();
    let Ok(arena) = serde_json::from_str::<Vec<RawArenaCfg>>(or(form.text("arena_json"), "[]")) else {
        return bad("Nieprawidłowe ustawienia Areny");
    };
    let arena = catalog::clean_arena(&arena);
    // efekt unikalny może mieć tylko jedna karta
    let pid_now = form.text("id");
    for e in arena.iter().flat_map(|cfg| &cfg.effects) {
        let Some(info) = g.arena_effects.get(&e.id).filter(|i| i.unique) else { continue };
        let holder =
            cat.people.values().find(|p| p.id != pid_now && p.arena.iter().flat_map(|c| &c.effects).any(|x| x.id == e.id));
        if let Some(other) = holder {
            return bad(format!("Efekt „{}” jest unikalny - ma go już karta {}", info.name, other.name));
        }
    }
    let attack2 = clean(form.text("attack2"), 40);
    let crates_seen: std::collections::BTreeSet<&String> = cat.crates.keys().chain(cat.hidden_crates.keys()).collect();
    let mut fields = Map::new();
    fields.insert("name".into(), json!(name.truncate_chars(60)));
    fields.insert("crate".into(), json!(main_crate));
    fields.insert("crates".into(), json!(crates));
    // skrzynki, w których karta jest ekskluzywna (nie wypada z kasyna, ulepszacza, kuźni, wyścigów)
    let exclusive: Vec<&str> = form.list("exclusive").filter(|c| crates.iter().any(|x| x == c)).collect();
    fields.insert("exclusive".into(), json!(exclusive));
    fields.insert("rarity".into(), json!(rarity));
    fields.insert("type".into(), json!(type_));
    fields.insert("hp".into(), json!(hp.clamp(0, 9999)));
    fields.insert("dmg".into(), json!(dmg.clamp(0, 9999)));
    fields.insert("attack".into(), json!(clean(or(form.text("attack"), "Atak"), 40)));
    fields.insert("attack2".into(), if attack2.is_empty() { Value::Null } else { json!(attack2) });
    fields.insert("dmg2".into(), json!(dmg2));
    fields.insert("wiki".into(), json!(wiki));
    fields.insert("kind1".into(), json!(kind("kind1")));
    fields.insert("kind2".into(), json!(kind("kind2")));
    fields.insert("abilities".into(), json!(catalog::clean_abilities(&abilities)));
    fields.insert("country".into(), json!(catalog::clean_country(form.text("country"))));
    // podtytuł - krótki tekst na karcie; opis - dłuższy tekst obok karty w podglądzie
    fields.insert("subtitle".into(), json!(clean(form.text("subtitle"), catalog::SUBTITLE_MAX)));
    fields.insert("desc".into(), json!(clean(&form.text("desc").replace("\r\n", "\n"), catalog::DESC_MAX)));
    // karta specjalna: skąd (kasyno / link), jedyny wariant i wygląd (katalog sprawdza)
    // easter egg: wypadnięcie tej karty pokazuje obrazek (bibiShow)
    fields.insert("bibi".into(), json!(form.get("bibi").is_some_and(|b| !b.is_empty())));
    // własne napisy na karcie (karty specjalne) - niezależne od statystyk
    let texts: Map<String, Value> =
        g.card_text_slots.keys().filter_map(|k| form.get(&format!("t_{k}")).map(|t| (k.clone(), json!(t)))).collect();
    fields.insert("texts".into(), json!(catalog::clean_texts(&Value::Object(texts))));
    fields.insert("source".into(), json!(form.get("source")));
    fields.insert("fixedVariant".into(), json!(form.get("fixed_variant")));
    fields.insert("style".into(), json!(form.get("style")));
    // skrzynki istniejące w chwili zapisu - nowe wbudowane skrzynki dodane później dopiszą tę kartę
    fields.insert("crates_seen".into(), json!(crates_seen));
    fields.insert("arena".into(), json!(arena));
    let given = form.get("id").filter(|p| !p.is_empty()).map(str::to_owned);
    let old: Option<Arc<Person>> = given.as_deref().and_then(|p| cat.person(p).cloned());
    // ustawienia wariantów dla tej karty (Tabloid: kółko, strzałka, napis); bez pola w formularzu zostają stare
    let vx = match form.get("vx_json") {
        Some(s) => catalog::clean_vx(&serde_json::from_str(s).unwrap_or_default()),
        None => old.as_ref().map(|p| p.vx.clone()).unwrap_or_default(),
    };
    fields.insert("vx".into(), Value::Object(vx));
    let pid = given.unwrap_or_else(|| {
        let prefix = if main_crate == "world" { "w" } else { main_crate.as_str() };
        unique_id(&format!("{prefix}_{}", slug(&name)), cat.people.keys().chain(cat.hidden_cards.keys()))
    });
    let mut tx = st.db.begin().await?;
    let details =
        format!("{}{} · {}", if old.is_none() { "nowa: " } else { "" }, name.truncate_chars(60), g.rarities[rarity].name);
    catalog::save_override(&mut tx, Table::Cards, &pid, fields).await?;
    log_admin(&mut tx, &me, "card_save", None, &details).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    let cat = st.cat();

    // zdjęcia: plik > URL > Wikipedia (gdy zmienił się artykuł albo brak zdjęcia)
    let mut warnings: Vec<String> = vec![];
    match update_photo(&st, &form, &pid, &Kind::Main, "").await {
        Some(Err(e)) => warnings.push(format!("Zdjęcie: {e}")),
        Some(Ok(())) => {}
        None => {
            let wiki_changed = old.as_ref().is_some_and(|o| o.wiki != wiki);
            if wiki.is_some() && (st.images.find(&pid, &Kind::Main).is_none() || wiki_changed) {
                let fetched = st.images.fetch(&[(pid.clone(), wiki.clone())], true).await;
                if !fetched.get(&pid).copied().unwrap_or(false) {
                    warnings.push("Nie znaleziono zdjęcia w artykule Wikipedii".into());
                }
            }
        }
    }
    if let Some(Err(e)) = update_photo(&st, &form, &pid, &Kind::Alt, "_alt").await {
        warnings.push(format!("Zdjęcie alt: {e}"));
    }
    // własne zdjęcie wariantu tej karty (Rzulty, Halloweenowa...)
    for v in cat.photo_variants(&pid) {
        if let Some(Err(e)) = update_photo(&st, &form, &pid, &Kind::Variant(v.clone()), &format!("_v_{v}")).await {
            warnings.push(format!("Zdjęcie wariantu {}: {e}", g.variants[&v].name));
        }
    }
    ok(json!({"ok": true, "id": pid, "warnings": warnings}))
}

pub async fn admin_delete_card(State(st): State<AppState>, Admin(me): Admin, Path(pid): Path<String>) -> Res {
    let cat = st.cat();
    let p = cat.person(&pid).ok_or_else(|| not_found("Nie ma takiej karty"))?;
    let mut tx = st.db.begin().await?;
    log_admin(&mut tx, &me, "card_delete", None, &format!("{}{}", p.name, if p.builtin { " (ukryta)" } else { "" })).await?;
    if p.builtin {
        catalog::mark_deleted(&mut tx, Table::Cards, &pid).await?;
    } else {
        catalog::remove_row(&mut tx, Table::Cards, &pid).await?;
        st.images.delete(&pid, &Kind::Main);
        st.images.delete(&pid, &Kind::Alt);
    }
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true}))
}

pub async fn admin_restore_card(State(st): State<AppState>, Admin(me): Admin, Path(pid): Path<String>) -> Res {
    let builtin = catalog::builtin_card(&pid).ok_or_else(|| AppError::bad("To nie jest wbudowana karta"))?;
    let mut tx = st.db.begin().await?;
    catalog::remove_row(&mut tx, Table::Cards, &pid).await?;
    log_admin(&mut tx, &me, "card_restore", None, builtin.get("name").and_then(Value::as_str).unwrap_or_default()).await?;
    tx.commit().await?;
    st.refresh_catalog().await?;
    ok(json!({"ok": true}))
}

pub async fn admin_refetch(State(st): State<AppState>, Admin(_): Admin, Path(pid): Path<String>) -> Res {
    let wiki = st.cat().person(&pid).ok_or_else(|| not_found("Nie ma takiej karty"))?.wiki.clone();
    let res = st.images.fetch(&[(pid.clone(), wiki)], true).await;
    ok(json!({"ok": true, "main": res.get(&pid).copied().unwrap_or(false)}))
}

// ---------------------------------------------------------------- linki do kart specjalnych
// Admin tworzy link do karty specjalnej (źródło "link"): każdy gracz, który go otworzy, dostaje tę kartę - raz na link.
// max_uses = 0 - bez limitu graczy. Wyłączony link przestaje działać.

/// Karta specjalna, którą można dawać linkiem
pub fn link_card<'a>(cat: &'a Catalog, pid: &str) -> Option<&'a Arc<Person>> {
    cat.person(pid).filter(|p| p.is_special() && p.source.as_deref() == Some("link"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LinkView {
    id: i64,
    token: String,
    path: String,
    person: String,
    name: String,
    variant: Option<String>,
    note: String,
    created: f64,
    created_by: Option<String>,
    active: bool,
    max_uses: i32,
    uses: i32,
    claimed_by: Vec<String>,
}

#[derive(Serialize)]
struct LinkCard {
    id: String,
    name: String,
    variant: Option<String>,
}

pub async fn admin_links(State(st): State<AppState>, Admin(_): Admin) -> Res {
    let cat = st.cat();
    let mut c = st.db.acquire().await?;
    let users: HashMap<i64, String> = sqlx::query!("SELECT id, username FROM users")
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .map(|r| (r.id, r.username))
        .collect();
    let mut claims: HashMap<i64, Vec<String>> = HashMap::new();
    for r in sqlx::query!("SELECT link_id, user_id FROM card_link_claims ORDER BY claimed_at DESC").fetch_all(&mut *c).await? {
        claims.entry(r.link_id).or_default().push(users.get(&r.user_id).cloned().unwrap_or_else(|| "?".into()));
    }
    let links: Vec<LinkView> = sqlx::query!("SELECT * FROM card_links ORDER BY id DESC")
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .map(|r| {
            let p = cat.person(&r.person_id);
            LinkView {
                id: r.id,
                path: format!("/link/{}", r.token),
                token: r.token,
                name: p.map_or_else(|| r.person_id.clone(), |p| p.name.clone()),
                variant: p.and_then(|p| p.fixed_variant.clone()),
                person: r.person_id,
                note: r.note,
                created: r.created_at,
                created_by: r.created_by.and_then(|u| users.get(&u).cloned()),
                active: r.active != 0,
                max_uses: r.max_uses,
                uses: r.uses,
                claimed_by: claims.remove(&r.id).unwrap_or_default(),
            }
        })
        .collect();
    let cards: Vec<LinkCard> = cat
        .people
        .values()
        .filter(|p| link_card(&cat, &p.id).is_some())
        .map(|p| LinkCard { id: p.id.clone(), name: p.name.clone(), variant: p.fixed_variant.clone() })
        .collect();
    ok(json!({"links": links, "cards": cards}))
}

#[serde_as]
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct LinkRequest {
    person: String,
    note: String,
    /// najwięcej graczy (0 = bez limitu)
    #[serde_as(as = "Num")]
    max_uses: i64,
}

pub async fn admin_link_create(State(st): State<AppState>, Admin(me): Admin, JsonBody(req): JsonBody<LinkRequest>) -> Res {
    let cat = st.cat();
    let Some(p) = link_card(&cat, &req.person) else {
        return bad("Wybierz kartę specjalną ze źródłem „Link od admina”");
    };
    let max_uses = req.max_uses.clamp(0, 100_000) as i32;
    let note = clean(&req.note, 80);
    let token = crate::arena::token();
    let mut tx = st.db.begin().await?;
    sqlx::query!(
        "INSERT INTO card_links (token, person_id, note, created_by, created_at, max_uses) VALUES ($1, $2, $3, $4, $5, $6)",
        token,
        p.id,
        note,
        me.id,
        now(),
        max_uses
    )
    .execute(&mut *tx)
    .await?;
    let mut details = p.name.clone();
    if !note.is_empty() {
        details += &format!(" · {note}");
    }
    if max_uses > 0 {
        details += &format!(" · max {max_uses}");
    }
    log_admin(&mut tx, &me, "link_create", None, &details).await?;
    tx.commit().await?;
    ok(json!({"ok": true, "path": format!("/link/{token}")}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ActiveRequest {
    active: bool,
}

pub async fn admin_link_toggle(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(link_id): Path<i64>,
    JsonBody(req): JsonBody<ActiveRequest>,
) -> Res {
    let cat = st.cat();
    let mut tx = st.db.begin().await?;
    let link = sqlx::query!("SELECT person_id, note FROM card_links WHERE id = $1", link_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| not_found("Nie ma takiego linku"))?;
    sqlx::query!("UPDATE card_links SET active = $1 WHERE id = $2", i32::from(req.active), link_id).execute(&mut *tx).await?;
    let name = cat.person(&link.person_id).map_or_else(|| link.person_id.clone(), |p| p.name.clone());
    let details = if link.note.is_empty() { name } else { format!("{name} · {}", link.note) };
    log_admin(&mut tx, &me, if req.active { "link_on" } else { "link_off" }, None, &details).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

// ---------------------------------------------------------------- gracze

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminUser {
    #[serde(flatten)]
    brief: UserBrief,
    balance: i64,
    created: f64,
    chests: Chests,
    banned: bool,
    ban_reason: String,
    access: Vec<String>,
    ranking_hidden: bool,
    money_generated: bool,
}

/// Skrzynka dostępna tylko dla wybranych graczy
#[derive(Serialize)]
struct RestrictedCrate {
    id: String,
    name: String,
    emoji: String,
    shop: bool,
}

#[derive(Serialize)]
struct ChestKind {
    kind: String,
    name: String,
    emoji: String,
}

pub async fn admin_users(State(st): State<AppState>, Admin(me): Admin) -> Res {
    let cat = st.cat();
    let mut c = st.db.acquire().await?;
    let stats = collection_stats(&mut c, &cat).await?;
    let balances: HashMap<i64, i64> = sqlx::query!("SELECT user_id, value FROM user_state WHERE key = 'balance'")
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .map(|r| (r.user_id, r.value))
        .collect();
    let mut access: HashMap<i64, Vec<String>> = HashMap::new();
    for r in sqlx::query!("SELECT user_id, crate_id FROM crate_access").fetch_all(&mut *c).await? {
        access.entry(r.user_id).or_default().push(r.crate_id);
    }
    let mut users = vec![];
    for u in sqlx::query_as!(User, "SELECT * FROM users ORDER BY id").fetch_all(&mut *c).await? {
        users.push(AdminUser {
            brief: UserBrief::new(&cat, &u, &stats),
            balance: balances.get(&u.id).copied().unwrap_or(0),
            created: u.created_at,
            chests: get_chests(&mut c, &cat, u.id).await?,
            banned: u.banned != 0,
            access: access.remove(&u.id).unwrap_or_default(),
            ranking_hidden: u.ranking_hidden != 0,
            money_generated: u.money_generated != 0,
            ban_reason: u.ban_reason,
        });
    }
    let restricted: Vec<RestrictedCrate> = cat
        .crates
        .values()
        .filter(|c| c.restricted)
        .map(|c| RestrictedCrate { id: c.id.clone(), name: c.name.clone(), emoji: c.emoji.clone(), shop: c.shop })
        .collect();
    let kinds: Vec<ChestKind> = cat
        .crates
        .values()
        .filter(|c| !c.special)
        .map(|c| ChestKind { kind: c.id.clone(), name: c.name.clone(), emoji: c.emoji.clone() })
        .chain(g().money_chests.iter().map(|(k, m)| ChestKind {
            kind: format!("money_{k}"),
            name: m.name.clone(),
            emoji: m.emoji.clone(),
        }))
        .collect();
    ok(json!({"users": users, "me": me.id, "chestKinds": kinds, "restrictedCrates": restricted}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct BanRequest {
    #[serde(default = "yes")]
    ban: bool,
    reason: String,
}

pub async fn admin_ban(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<BanRequest>,
) -> Res {
    if uid == me.id {
        return bad("Nie możesz zablokować samego siebie");
    }
    guard_owner(&st, &me, uid)?;
    let reason = if req.ban { clean(&req.reason, 200) } else { String::new() };
    let mut tx = st.db.begin().await?;
    sqlx::query!("UPDATE users SET banned = $1, ban_reason = $2 WHERE id = $3", i32::from(req.ban), reason, uid)
        .execute(&mut *tx)
        .await?;
    log_admin(&mut tx, &me, if req.ban { "ban" } else { "unban" }, Some(uid), &reason).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct HiddenRequest {
    #[serde(default = "yes")]
    hidden: bool,
}

pub async fn admin_ranking_hidden(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<HiddenRequest>,
) -> Res {
    let mut tx = st.db.begin().await?;
    sqlx::query!("UPDATE users SET ranking_hidden = $1 WHERE id = $2", i32::from(req.hidden), uid).execute(&mut *tx).await?;
    log_admin(&mut tx, &me, if req.hidden { "ranking_hide" } else { "ranking_show" }, Some(uid), "").await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

#[derive(Serialize)]
struct UserCard {
    person: String,
    name: String,
    rarity: String,
    variant: String,
    count: i64,
    value: i64,
}

pub async fn admin_user_cards(State(st): State<AppState>, Admin(_): Admin, Path(uid): Path<i64>) -> Res {
    let cat = st.cat();
    let g = g();
    let mut cards: Vec<UserCard> = sqlx::query!(
        r#"SELECT person_id, variant, COUNT(*) AS "n!" FROM items WHERE user_id = $1 GROUP BY person_id, variant"#,
        uid
    )
    .fetch_all(&st.db)
    .await?
    .into_iter()
    .filter_map(|r| {
        let p = cat.person(&r.person_id)?;
        Some(UserCard {
            person: p.id.clone(),
            name: p.name.clone(),
            rarity: p.rarity.clone(),
            value: p.value(&r.variant),
            variant: r.variant,
            count: r.n,
        })
    })
    .collect();
    // od najrzadszych, potem po nazwie i wariancie
    cards.sort_by(|a, b| {
        g.rarity_idx(&b.rarity)
            .cmp(&g.rarity_idx(&a.rarity))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.variant.cmp(&b.variant))
    });
    let variants: IndexMap<&String, &String> = g.variants.iter().map(|(k, v)| (k, &v.name)).collect();
    ok(json!({"cards": cards, "variants": variants}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct DeleteCardsRequest {
    /// wszystkie karty gracza
    all: bool,
    person: String,
    variant: String,
    count: Option<i64>,
}

pub async fn admin_delete_user_cards(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<DeleteCardsRequest>,
) -> Res {
    guard_owner(&st, &me, uid)?;
    let cat = st.cat();
    let mut tx = st.db.begin().await?;
    let ids: Vec<i64> = if req.all {
        sqlx::query_scalar!("SELECT id FROM items WHERE user_id = $1", uid).fetch_all(&mut *tx).await?
    } else {
        sqlx::query_scalar!(
            "SELECT id FROM items WHERE user_id = $1 AND person_id = $2 AND variant = $3 ORDER BY id DESC LIMIT $4",
            uid,
            req.person,
            req.variant,
            req.count.filter(|n| *n != 0).unwrap_or(1).max(1)
        )
        .fetch_all(&mut *tx)
        .await?
    };
    if !ids.is_empty() {
        sqlx::query!("DELETE FROM items WHERE id = ANY($1)", &ids).execute(&mut *tx).await?;
        sqlx::query!("DELETE FROM showcase WHERE item_id = ANY($1)", &ids).execute(&mut *tx).await?;
        let what = if req.all {
            "wszystkie karty".to_owned()
        } else {
            let person = cat.person(&req.person).map_or_else(|| req.person.clone(), |p| p.name.clone());
            let variant = g().variants.get(&req.variant).map_or_else(|| "?".to_owned(), |v| v.name.clone());
            format!("{person} · {variant}")
        };
        log_admin(&mut tx, &me, "cards_delete", Some(uid), &format!("{} szt. ({what})", ids.len())).await?;
    }
    tx.commit().await?;
    ok(json!({"ok": true, "deleted": ids.len()}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct AccessRequest {
    crates: Vec<String>,
}

pub async fn admin_set_access(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<AccessRequest>,
) -> Res {
    let cat = st.cat();
    let crates: Vec<String> = req.crates.into_iter().filter(|c| cat.crates.contains_key(c)).collect();
    let mut tx = st.db.begin().await?;
    sqlx::query!("DELETE FROM crate_access WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!(
        "INSERT INTO crate_access (user_id, crate_id) SELECT $1, c FROM UNNEST($2::text[]) AS c ON CONFLICT DO NOTHING",
        uid,
        &crates
    )
    .execute(&mut *tx)
    .await?;
    let names: Vec<&str> = crates.iter().map(|c| cat.crates[c].name.as_str()).collect();
    let details = if names.is_empty() { "brak".to_owned() } else { names.join(", ") };
    log_admin(&mut tx, &me, "access", Some(uid), &details).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ChestsRequest {
    kind: String,
    count: Option<i64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct GiveCardRequest {
    person: String,
    variant: String,
    /// wersja karty: puste = brak, "pu" Powered Up, "lucky" Lucky
    ver: String,
    count: i64,
}

/// Admin daje graczowi karty (w wybranym wariancie i z wersją) - do testów wersji kart i prezentów. Źródło "casino" = bez wpisu do Hall of Fame.
pub async fn admin_give_card(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<GiveCardRequest>,
) -> Res {
    let cat = st.cat();
    let Some(p) = cat.person(&req.person) else { return bad("Nie ma takiej karty") };
    let variant = if req.variant.is_empty() { "normal" } else { req.variant.as_str() };
    if !g().is_variant(variant) {
        return bad("Nie ma takiego wariantu");
    }
    if !req.ver.is_empty() && !crate::versions::is_version(&req.ver) {
        return bad("Nie ma takiej wersji karty");
    }
    if !(1..=20).contains(&req.count) {
        return bad("Ilość kart: od 1 do 20");
    }
    let mut tx = st.db.begin().await?;
    let Some(target) = user_by_id(&mut tx, uid).await? else { return fail(StatusCode::NOT_FOUND, "Nie ma takiego gracza") };
    for _ in 0..req.count {
        let item = insert_for(&mut tx, &cat, uid, target.hidden_from_ranking(), &p.id, variant, "casino").await?;
        if !req.ver.is_empty() {
            crate::versions::set(&mut tx, item.id, &req.ver).await?;
        }
    }
    mark_money_generated(&mut tx, uid).await?;
    log_admin(&mut tx, &me, "give_card", Some(uid), &format!("{} × {} ({variant}{})", req.count, p.name, if req.ver.is_empty() { String::new() } else { format!(", {}", req.ver) })).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

pub async fn admin_give_chests(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<ChestsRequest>,
) -> Res {
    let cat = st.cat();
    let count = req.count.unwrap_or(0);
    if !valid_chest_kind(&cat, &req.kind) || !(-1000..=1000).contains(&count) || count == 0 {
        return bad("Nieprawidłowa skrzynka lub ilość");
    }
    let mut tx = st.db.begin().await?;
    if crate::auth::user_by_id(&mut tx, uid).await?.is_none() {
        return fail(StatusCode::NOT_FOUND, "Nie ma takiego gracza");
    }
    add_chests(&mut tx, uid, &req.kind, count).await?;
    if count > 0 {
        mark_money_generated(&mut tx, uid).await?; // skrzynki od admina to darmowe pieniądze / karty
    }
    let name = match g().money_kind(&req.kind) {
        Some(m) => g().money_chests[m].name.clone(),
        None => cat.crates.get(&req.kind).map(|c| c.name.clone()).unwrap_or_default(),
    };
    log_admin(&mut tx, &me, "chests", Some(uid), &format!("{name} {count:+}")).await?;
    let chests = get_chests(&mut tx, &cat, uid).await?;
    tx.commit().await?;
    ok(json!({"ok": true, "chests": chests}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MoneyRequest {
    amount: Option<i64>,
}

pub async fn admin_money(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<MoneyRequest>,
) -> Res {
    let amount = req.amount.unwrap_or(0);
    let max = g().max_deposit;
    if !(-max..=max).contains(&amount) || amount == 0 {
        return bad("Nieprawidłowa kwota");
    }
    let mut tx = st.db.begin().await?;
    ensure_state(&mut tx, uid).await?;
    add_state(&mut tx, uid, "balance", amount).await?;
    if amount > 0 {
        add_state(&mut tx, uid, "deposited", amount).await?;
        mark_money_generated(&mut tx, uid).await?;
    }
    log_admin(&mut tx, &me, "money", Some(uid), &fmt_money_signed(amount)).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

/// Euro dla gracza (także dla samego siebie): dopisanie albo odjęcie. W odróżnieniu od groszy NIE wyklucza gracza z rankingu
/// (euro jest tylko na kosmetyki i nie wpływa na ranking kolekcji). Ślad w dzienniku adminów.
pub async fn admin_euro(
    State(st): State<AppState>,
    Admin(me): Admin,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<MoneyRequest>,
) -> Res {
    let amount = req.amount.unwrap_or(0);
    if !(-1_000_000..=1_000_000).contains(&amount) || amount == 0 {
        return bad("Nieprawidłowa kwota euro");
    }
    let mut tx = st.db.begin().await?;
    ensure_state(&mut tx, uid).await?;
    crate::db::lock_me(&mut tx, uid).await?;
    let have = crate::game::get_state(&mut tx, uid).await?.get("euro").copied().unwrap_or(0);
    if have + amount < 0 {
        return bad("Gracz ma za mało euro");
    }
    crate::game::add_euro(&mut tx, uid, amount).await?;
    log_admin(&mut tx, &me, "euro", Some(uid), &format!("{amount:+} euro")).await?;
    tx.commit().await?;
    ok(json!({"ok": true, "euro": have + amount}))
}

pub async fn admin_toggle(State(st): State<AppState>, Admin(me): Admin, Path(uid): Path<i64>) -> Res {
    if uid == me.id {
        return bad("Nie możesz odebrać uprawnień samemu sobie");
    }
    guard_owner(&st, &me, uid)?;
    let mut tx = st.db.begin().await?;
    let now_admin = sqlx::query_scalar!("UPDATE users SET is_admin = 1 - is_admin WHERE id = $1 RETURNING is_admin", uid)
        .fetch_optional(&mut *tx)
        .await?;
    if now_admin.is_some_and(|a| a == 0) {
        // odebrany admin traci też rangę (inaczej po ponownym nadaniu admina wróciłaby ta sama)
        sqlx::query("DELETE FROM admin_staff WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    }
    log_admin(&mut tx, &me, if now_admin.is_some_and(|a| a != 0) { "admin_grant" } else { "admin_revoke" }, Some(uid), "")
        .await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ResetLink {
    /// adres, na który wysłać link; pusty = email z konta gracza
    email: String,
}

/// Link do resetu hasła mailem - ten sam co „zapomniałem hasła”. Admin nie ustawia hasła sam, więc nie może się
/// zalogować na cudze konto. Gracz bez emaila (zgubił hasło przed dodaniem emaila) nie ma konta w Supabase Auth, a mail
/// idzie tylko do takich kont - dlatego wpisany adres jest mu wtedy przypisywany (`admin_attach_email`).
/// Odpowiedź jest zawsze taka sama: nie zdradza, czy adres wysyłki ma konto.
pub async fn admin_reset_link(
    State(st): State<AppState>,
    Admin(me): Admin,
    headers: HeaderMap,
    Path(uid): Path<i64>,
    JsonBody(req): JsonBody<ResetLink>,
) -> Res {
    guard_owner(&st, &me, uid)?;
    let mut tx = st.db.begin().await?;
    let Some(target) = user_by_id(&mut tx, uid).await? else { return Err(AppError::not_found()) };
    let typed = req.email.trim();
    let link = super::account::auth_link(&mut tx, uid).await?;
    let mut created: Option<String> = None;   // konto w Supabase Auth założone w tym zapytaniu
    let (email, how) = match (typed.is_empty(), link) {
        (true, Some(link)) => (link.email, "email z konta"),
        (true, None) => return bad("Ten gracz nie ma emaila w koncie - wpisz adres, na który ma dostać link"),
        (false, None) => {
            created = Some(super::account::admin_attach_email(&st, &mut tx, &target, typed).await?);
            (typed.to_owned(), "email przypisany do konta")
        }
        (false, Some(_)) => (typed.to_owned(), "wpisany adres"),
    };
    // własny mail z tokenem (gdy jest SMTP) albo Supabase Auth `recover`; strict: admin widzi błędy wysyłki
    let base = super::account_mail::base_url(&st, &headers);
    if let Err(e) = super::account_mail::deliver_reset(&st, &mut tx, &base, &email, true).await {
        // mail nie wyszedł: transakcja się cofa, więc konta w Supabase Auth też nie zostawiamy (adres musi zostać wolny)
        if let (Some(id), Some(gt)) = (&created, &st.cfg.gotrue) {
            if !id.starts_with(super::account::LOCAL_PREFIX) {
                let _ = gt.admin_delete(id).await;
            }
        }
        return Err(e);
    }
    let details = format!("{how}: {}", mask_email(&email.to_lowercase()));
    log_admin(&mut tx, &me, "password_link", Some(uid), &details).await?;
    tx.commit().await?;
    ok(json!({"ok": true}))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct SetEmail {
    email: String,
}

/// Admin zmienia email gracza ręcznie (np. gracz stracił dostęp do starej skrzynki). Gracz z emailem: `change_email`
/// (Supabase Auth, jeśli konto tam jest) + powiadomienie na stary adres; bez emaila: dopisanie adresu (`admin_attach_email`).
/// Tak jak reset hasła pozwala przejąć konto, więc zaczyna się od `guard_owner`.
pub async fn admin_set_email(State(st): State<AppState>, Admin(me): Admin, Path(uid): Path<i64>, JsonBody(req): JsonBody<SetEmail>) -> Res {
    guard_owner(&st, &me, uid)?;
    let email = req.email.trim().to_lowercase();
    let mut tx = st.db.begin().await?;
    let Some(target) = user_by_id(&mut tx, uid).await? else { return Err(AppError::not_found()) };
    let (old, created) = match super::account::auth_link(&mut tx, uid).await? {
        Some(_) => (Some(super::account_mail::change_email(&st, &mut tx, &target, &email).await?), None),
        None => (None, Some(super::account::admin_attach_email(&st, &mut tx, &target, &email).await?)),
    };
    let details = match &old {
        Some(o) => format!("{} -> {}", mask_email(o), mask_email(&email)),
        None => format!("dopisany: {}", mask_email(&email)),
    };
    log_admin(&mut tx, &me, "email_change", Some(uid), &details).await?;
    if let Err(e) = tx.commit().await {
        if let (Some(id), Some(gt)) = (&created, &st.cfg.gotrue) {
            let _ = gt.admin_delete(id).await;
        }
        return Err(e.into());
    }
    if let Some(old) = old {
        let mut c = st.db.acquire().await?;
        super::account_mail::notify_email_changed(&st, &mut c, &target, &old, &email).await;
    }
    ok(json!({"ok": true}))
}

pub async fn admin_delete_user(State(st): State<AppState>, Admin(me): Admin, Path(uid): Path<i64>) -> Res {
    if uid == me.id {
        return bad("Nie możesz usunąć samego siebie");
    }
    guard_owner(&st, &me, uid)?;
    let mut tx = st.db.begin().await?;
    // konta "local:" nie ma w Supabase Auth
    let auth_id = super::account::auth_link(&mut tx, uid).await?.filter(|l| !l.is_local()).map(|l| l.auth_id);
    sqlx::query("DELETE FROM account_tokens WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    log_admin(&mut tx, &me, "user_delete", Some(uid), "").await?; // przed usunięciem - żeby zapisać nazwę gracza
    super::market::market_forget_user(&mut tx, uid).await?; // jego oferty na rynku i lobby jackpota
    super::casino::blackjack_forget_user(&mut tx, uid).await?; // rozdanie w trakcie i postawione w nim karty
    super::referral::referral_forget_user(&mut tx, uid).await?; // kod polecenia i polecenia
    super::poker::poker_forget_user(&mut tx, &st.cat(), uid).await?; // miejsce przy stole pokera i przyniesione karty
    super::christmas::christmas_forget_user(&mut tx, uid).await?; // karty powieszone na choince
    super::horses::horse_forget_user(&mut tx, uid).await?; // zakłady na wyścigi konne i postawione w nich karty
    sqlx::query("DELETE FROM user_counters WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM passport_stamps WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM piggy_contrib WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    for table in ["user_exp", "level_claims", "level_choices", "exp_daily", "exp_badges", "sticker_items", "user_cosmetics", "user_profile_style"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table} WHERE user_id = $1"))).bind(uid).execute(&mut *tx).await?;
    }
    sqlx::query("DELETE FROM passport_last WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM pinball_runs WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM user_achievements WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM items WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM user_state WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM user_discovered WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM daily_claims WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM user_collected WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM showcase WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM feed WHERE author_id = $1 OR to_user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM user_chests WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM crate_access WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM arena_daily WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM card_link_claims WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM admin_message_seen WHERE user_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM trade_lines WHERE trade_id IN (SELECT id FROM trades WHERE from_id = $1 OR to_id = $1)", uid)
        .execute(&mut *tx)
        .await?;
    sqlx::query!("DELETE FROM trades WHERE from_id = $1 OR to_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM friendships WHERE requester_id = $1 OR addressee_id = $1", uid).execute(&mut *tx).await?;
    sqlx::query!("DELETE FROM users WHERE id = $1", uid).execute(&mut *tx).await?;
    tx.commit().await?;
    // konto w Supabase Auth też znika - inaczej email zostałby zajęty
    if let (Some(gt), Some(id)) = (&st.cfg.gotrue, auth_id) {
        if gt.admin_delete(&id).await.is_err() {
            tracing::warn!("nie udało się usunąć konta {id} w Supabase Auth (gracz {uid} usunięty z gry)");
        }
    }
    ok(json!({"ok": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_and_ids() {
        assert_eq!(slug("Skrzynia Królów"), "skrzynia_krolow");
        assert_eq!(slug("Łódź!"), "lodz");
        assert_eq!(slug("???"), "x");
        let taken = ["pl_a".to_string(), "pl_a_2".to_string()];
        assert_eq!(unique_id("pl_a", &taken), "pl_a_3");
        assert_eq!(unique_id("pl_b", &taken), "pl_b");
    }

    #[test]
    fn admin_forms() {
        // formularz skrzynki: liczby jako tekst (Object.fromEntries(FormData))
        let r: CrateRequest =
            serde_json::from_str(r#"{"name": "X", "price": "250", "weights": {"green": "40"}, "allowed": [1, 2], "shop": true}"#)
                .unwrap();
        assert_eq!(r.price.unwrap().integer().unwrap(), Some(250));
        assert_eq!(r.weights["green"].number().unwrap(), Some(40.0));
        let r: CrateRequest = serde_json::from_str(r#"{"name": "X", "price": ""}"#).unwrap();
        assert_eq!(r.price.unwrap().integer().unwrap(), None);
        assert!(r.shop && r.allowed.is_none());
        let r: LinkRequest = serde_json::from_str(r#"{"person": "x", "maxUses": "5"}"#).unwrap();
        assert_eq!(r.max_uses, 5);
    }

    #[test]
    fn test_open_is_pure_roll() {
        let cat = catalog::build(&[], &[]);
        let cr = &cat.crates["pl"];
        let drops = roll_test_drops(&cat, cr, 10).unwrap();
        assert_eq!(drops.len(), 10);
        for (i, d) in drops.iter().enumerate() {
            assert_eq!(d.id, -(i as i64 + 1));
            assert!(d.test && !d.first && !d.fav);
            let p = &cat.people[&d.person];
            assert!(p.crates.contains(&cr.id));
            let (avail, _) = cat.drop_variants(cr, Some(p));
            assert!(d.variant == "normal" || avail.contains(&d.variant), "{}", d.variant);
            assert_eq!(d.value, p.value(&d.variant));
        }
        assert!(roll_test_drops(&cat, &cat.crates["specjalne"], 1).is_err());
    }
}
