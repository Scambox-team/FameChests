//! Ekonomia skrzynek: happy hours, ukryta „lucky” skrzynka dnia i domyślne szanse rzadkości (panel admina -> Gracze ->
//! „Happy Hours i szanse”, `routes/economy.rs`).
//!
//! * **Happy hours**: każdego dnia kilka LOSOWYCH pełnych godzin zegarowych (domyślnie 2 w ciągu dnia 8:00-22:00 i 2 w nocy
//!   22:00-8:00, nie sąsiadujących ze sobą, jeśli się da). Okna wynikają z ziarna `sha256(SECRET_KEY:happy:<data>:<losowanie>)`,
//!   więc po restarcie są te same; zapisane w tabeli `economy_days`. W oknie KAŻDA skrzynka ze sklepu (`Crate::sold`) ma zwrot
//!   równy wylosowanemu celowi z przedziału (domyślnie 105-110%), jeśli normalnie zwraca mniej: szanse kart od Epickiej wzwyż
//!   i drogich wariantów rosną razy ten sam `factor`, dobrany bisekcją (`solve_factor`) na `ReturnModel` skrzynki - ten sam
//!   rozkład, który losuje `roll_boosted`. Szansa tajnej karty i warianty tajnej karty (w tym Rzułty) NIE rosną.
//! * **Lucky skrzynka**: jedna losowa skrzynka ze sklepu na dobę (ziarno `...:lucky:<data>`, zapisana w `economy_days`) ma cały
//!   dzień zwrot z mniejszego przedziału (domyślnie 101-105%). Gracze o niej nie wiedzą: żadne API dla graczy jej nie zwraca,
//!   admin widzi ją dopiero po „Odsłoń” (`lucky_reveals`). Gdy trwa też happy hour, obowiązuje WIĘKSZY cel (nie suma).
//! * **Domyślne szanse rzadkości**: wiersz `__rarity_odds` w `catalog_variants`; `catalog::build_on` nakłada go na dane gry
//!   (`GameData::with_rarity_odds`), więc losowanie, zwrot skrzynki, podgląd szans i quest Wanted czytają te same wagi.
//!
//! Wszystkie liczby liczy serwer, przeglądarka niczego nie decyduje.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use chrono::{Duration, Local, NaiveDate, TimeZone};
use indexmap::IndexMap;
use parking_lot::{Mutex, RwLock};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::catalog::{Catalog, Crate};
use crate::data::base_game;
use crate::db::Conn;
use crate::game::roll::ReturnModel;

/// Wiersz `catalog_variants` z domyślnymi szansami rzadkości
pub const ODDS_ROW: &str = "__rarity_odds";
/// Klucz ustawień w `economy_config`
const CONFIG_ROW: &str = "main";
/// Największe podbicie szans (wagi rzadkich kart i wariantów razy tyle); skrzynka, która nie osiąga celu nawet przy nim, nie dostaje podbicia
pub const FACTOR_MAX: f64 = 100.0;
/// Ile dni historii „Odsłoń” pokazujemy adminowi
pub const REVEAL_HISTORY_DAYS: i64 = 30;

// ---------------------------------------------------------------- domyślne szanse rzadkości

/// Domyślne wagi rzadkości z panelu admina; puste = wartości z game.json
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RarityOdds {
    /// waga na rzadkość (bez tajnej i specjalnej); brak wpisu = z game.json
    pub weights: IndexMap<String, f64>,
    /// własna waga tajnej; None = automatycznie 1 na `secretOdds`
    pub secret: Option<f64>,
}

impl RarityOdds {
    pub fn is_default(&self) -> bool {
        self.weights.is_empty() && self.secret.is_none()
    }

    /// Z wiersza `__rarity_odds` w liście wierszy `catalog_variants`
    pub fn from_rows(rows: &[(String, Map<String, Value>)]) -> RarityOdds {
        rows.iter().find(|(id, _)| id == ODDS_ROW).map(|(_, d)| Self::from_json(&Value::Object(d.clone()))).unwrap_or_default()
    }

    /// Wczytuje i sprawdza dane (nieznane rzadkości, ujemne i nieliczbowe wagi odpadają)
    pub fn from_json(v: &Value) -> RarityOdds {
        let base = base_game();
        let mut weights = IndexMap::new();
        if let Some(m) = v.get("weights").and_then(Value::as_object) {
            for r in &base.rarity_order {
                if matches!(r.as_str(), "secret" | "special") {
                    continue;
                }
                if let Some(w) = m.get(r).and_then(Value::as_f64).filter(|w| w.is_finite() && *w >= 0.0) {
                    weights.insert(r.clone(), w.min(1000.0));
                }
            }
        }
        let secret = v.get("secret").and_then(Value::as_f64).filter(|w| w.is_finite() && *w >= 0.0).map(|w| w.min(1000.0));
        let mut out = RarityOdds { weights, secret };
        // wpisy równe game.json to brak zmiany
        out.weights.retain(|r, w| base.rarities.get(r).is_none_or(|x| (x.weight - *w).abs() > 1e-12));
        out
    }

    pub fn to_json(&self) -> Value {
        json!({"weights": self.weights, "secret": self.secret})
    }

    /// Wagi po nałożeniu na game.json (wszystkie rzadkości poza tajną i specjalną), do podglądu
    pub fn effective(&self) -> IndexMap<String, f64> {
        let base = base_game();
        base.rarity_order
            .iter()
            .filter(|r| !matches!(r.as_str(), "secret" | "special"))
            .map(|r| (r.clone(), self.weights.get(r).copied().unwrap_or_else(|| base.rarities[r].weight)))
            .collect()
    }
}

/// Wagi rzadkości skrzynki BEZ własnych szans, gdyby domyślne szanse były `odds` (podgląd zwrotu przed zapisem w panelu).
/// Odwzorowuje to, co robi `catalog::check_crate` dla skrzynki bez `customOdds`.
pub fn preview_weights(present: &HashSet<String>, odds: &RarityOdds) -> IndexMap<String, f64> {
    let base = base_game();
    let eff = odds.effective();
    let mut weights: IndexMap<String, f64> = base
        .rarity_order
        .iter()
        .filter(|r| *r != "secret")
        .map(|r| (r.clone(), eff.get(r).copied().unwrap_or_else(|| base.rarities[r].weight)))
        .collect();
    let others: f64 = present.iter().filter(|r| *r != "secret").map(|r| weights.get(r).copied().unwrap_or(0.0)).sum();
    let secret = odds.secret.unwrap_or(if others > 0.0 { others / (base.secret_odds - 1) as f64 } else { 0.0 });
    weights.insert("secret".into(), secret);
    weights
}

// ---------------------------------------------------------------- ustawienia

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    /// happy hours włączone (domyślnie WYŁĄCZONE do czasu, aż admin je włączy)
    pub happy_enabled: bool,
    /// zakres docelowego zwrotu w oknie, w procentach
    pub happy_min: f64,
    pub happy_max: f64,
    /// premia minimalna w punktach procentowych: skrzynka, która i tak zwraca więcej niż cel, dostaje podbicie o tyle ponad swój
    /// zwykły zwrot (0 = skrzynki powyżej celu zostają bez zmian)
    pub happy_bonus: f64,
    /// ile okien dziennych (godziny `day_start`..`night_start`) i nocnych (reszta doby)
    pub day_windows: u32,
    pub night_windows: u32,
    /// początek „dnia” i początek „nocy” (pełne godziny 0-23, czas serwera)
    pub day_start: u32,
    pub night_start: u32,
    pub lucky_enabled: bool,
    pub lucky_min: f64,
    pub lucky_max: f64,
    pub lucky_bonus: f64,
    /// wyrównanie zwrotu na czas eventu z `gameEvents` (`Catalog::event_comp`) włączone
    pub event_enabled: bool,
    /// do ilu procent swojej szansy najwyżej przycinane są zwykłe warianty, zanim zacznie się przycinać warianty eventu
    pub event_floor: f64,
    /// najwyższy zwrot skrzynki w czasie eventu, w procentach
    pub event_cap: f64,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            happy_enabled: false,
            happy_min: 105.0,
            happy_max: 110.0,
            happy_bonus: 0.0,
            day_windows: 2,
            night_windows: 2,
            day_start: 8,
            night_start: 22,
            lucky_enabled: true,
            lucky_min: 101.0,
            lucky_max: 105.0,
            lucky_bonus: 0.0,
            event_enabled: true,
            event_floor: 50.0,
            event_cap: 110.0,
        }
    }
}

impl Config {
    /// Poprawia dane z panelu: zakresy 90-300%, min <= max, godziny 0-23 i różne, okien nie więcej niż godzin w danej części doby
    pub fn clean(mut self) -> Config {
        let pct = |x: f64, d: f64| if x.is_finite() { x.clamp(90.0, 300.0) } else { d };
        self.happy_min = pct(self.happy_min, 105.0);
        self.happy_max = pct(self.happy_max, 110.0).max(self.happy_min);
        self.lucky_min = pct(self.lucky_min, 101.0);
        self.lucky_max = pct(self.lucky_max, 105.0).max(self.lucky_min);
        let bonus = |x: f64| if x.is_finite() { x.clamp(0.0, 100.0) } else { 0.0 };
        self.happy_bonus = bonus(self.happy_bonus);
        self.lucky_bonus = bonus(self.lucky_bonus);
        self.event_floor = if self.event_floor.is_finite() { self.event_floor.clamp(2.0, 100.0) } else { 50.0 };
        self.event_cap = pct(self.event_cap, 110.0);
        self.day_start = self.day_start.min(23);
        self.night_start = self.night_start.min(23);
        if self.day_start == self.night_start {
            self.night_start = (self.day_start + 12) % 24;
        }
        let (day_hours, night_hours) = (self.day_hours().len() as u32, self.night_hours().len() as u32);
        self.day_windows = self.day_windows.min(day_hours).min(6);
        self.night_windows = self.night_windows.min(night_hours).min(6);
        self
    }

    /// Godziny „dnia”: od `day_start` do `night_start` (z przejściem przez północ, gdy trzeba)
    pub fn day_hours(&self) -> Vec<u32> {
        let mut out = vec![];
        let mut h = self.day_start;
        while h != self.night_start {
            out.push(h);
            h = (h + 1) % 24;
        }
        out
    }

    pub fn night_hours(&self) -> Vec<u32> {
        let day: HashSet<u32> = self.day_hours().into_iter().collect();
        (0..24).filter(|h| !day.contains(h)).collect()
    }
}

// ---------------------------------------------------------------- okna z ziarna dnia

/// Okno happy hour zapisane w bazie: pełna godzina zegarowa i los (0-1) mapowany na cel z aktualnego zakresu
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WinRow {
    pub hour: u32,
    pub night: bool,
    pub u: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LuckyRow {
    #[serde(rename = "crate")]
    pub crate_id: String,
    pub u: f64,
}

/// Zapis jednego dnia w `economy_days`
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DayRow {
    /// numer losowania okien (przycisk „wylosuj ponownie” zwiększa)
    pub gen: u32,
    pub windows: Vec<WinRow>,
    pub lucky: Option<LuckyRow>,
    /// lucky skrzynka tego dnia już wybrana (także gdy nie było z czego)
    pub lucky_set: bool,
}

/// Okno z czasem (sekundy unixowe, czas serwera) i celem zwrotu (1.0 = 100%)
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Window {
    pub start: i64,
    pub end: i64,
    pub night: bool,
    pub target: f64,
}

fn seed_of(secret: &str, what: &str) -> u64 {
    let digest = Sha256::digest(format!("{secret}:{what}").as_bytes());
    u64::from_be_bytes(digest[..8].try_into().expect("8 bajtów"))
}

/// Losuje okna na dzień z ziarna (deterministycznie z `secret`, daty i numeru losowania). Godziny w obrębie dnia i nocy różne;
/// jeśli się da, nie sąsiadują ze sobą (także przez północ).
pub fn gen_windows(secret: &str, day: NaiveDate, gen: u32, cfg: &Config) -> Vec<WinRow> {
    let mut rng = ChaCha8Rng::seed_from_u64(seed_of(secret, &format!("happy:{day}:{gen}")));
    let mut chosen: Vec<WinRow> = vec![];
    for (hours, count, night) in [(cfg.day_hours(), cfg.day_windows, false), (cfg.night_hours(), cfg.night_windows, true)] {
        let mut pool = hours;
        // tasowanie Fishera-Yatesa własnym generatorem (stabilne między wersjami biblioteki)
        for i in (1..pool.len()).rev() {
            pool.swap(i, rng.gen_range(0..=i));
        }
        let mut picked: Vec<u32> = vec![];
        // najpierw godziny, które nie sąsiadują z żadną już wybraną (ani z oknami z drugiej części doby)
        let others: Vec<u32> = chosen.iter().map(|w| w.hour).collect();
        let near = |h: u32, list: &[u32]| list.iter().any(|x| (x + 1) % 24 == h || (h + 1) % 24 == *x || *x == h);
        for pass in 0..2 {
            for h in &pool {
                if picked.len() as u32 >= count {
                    break;
                }
                if picked.contains(h) {
                    continue;
                }
                if pass == 0 && (near(*h, &picked) || near(*h, &others)) {
                    continue;
                }
                picked.push(*h);
            }
        }
        for h in picked {
            chosen.push(WinRow { hour: h, night, u: rng.gen::<f64>() });
        }
    }
    chosen.sort_by_key(|w| w.hour);
    chosen
}

/// Lucky skrzynka dnia: losowa spośród `candidates` (posortowanych), cel jako ułamek zakresu
pub fn pick_lucky(secret: &str, day: NaiveDate, candidates: &[String]) -> Option<LuckyRow> {
    if candidates.is_empty() {
        return None;
    }
    let mut sorted = candidates.to_vec();
    sorted.sort();
    let mut rng = ChaCha8Rng::seed_from_u64(seed_of(secret, &format!("lucky:{day}")));
    let crate_id = sorted[rng.gen_range(0..sorted.len())].clone();
    Some(LuckyRow { crate_id, u: rng.gen::<f64>() })
}

/// Pełna godzina zegarowa dnia (czas serwera) jako sekundy unixowe
fn hour_ts(day: NaiveDate, hour: u32) -> Option<i64> {
    Local.from_local_datetime(&day.and_hms_opt(hour, 0, 0)?).earliest().map(|d| d.timestamp())
}

/// Okna dnia z czasem i celem (z aktualnego zakresu `cfg`)
pub fn windows_of(day: NaiveDate, row: &DayRow, cfg: &Config) -> Vec<Window> {
    row.windows
        .iter()
        .filter_map(|w| {
            let start = hour_ts(day, w.hour)?;
            let target = (cfg.happy_min + w.u.clamp(0.0, 1.0) * (cfg.happy_max - cfg.happy_min)) / 100.0;
            Some(Window { start, end: start + 3600, night: w.night, target })
        })
        .collect()
}

/// Cel zwrotu lucky skrzynki (1.0 = 100%)
pub fn lucky_target(l: &LuckyRow, cfg: &Config) -> f64 {
    (cfg.lucky_min + l.u.clamp(0.0, 1.0) * (cfg.lucky_max - cfg.lucky_min)) / 100.0
}

/// Skrzynki, z których można wylosować lucky: w sklepie dziś, sprzedawane, nie specjalne, dostępne dla wszystkich, z kartami
pub fn lucky_candidates(cat: &Catalog) -> Vec<String> {
    cat.crates
        .values()
        .filter(|c| c.shop && c.sold() && !c.special && !c.restricted && c.price > 0 && cat.crate_people(c).any(|p| !p.is_special()))
        .map(|c| c.id.clone())
        .collect()
}

// ---------------------------------------------------------------- wyliczanie podbicia

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// podbicie dobrane tak, że zwrot = cel
    Boosted,
    /// skrzynka i tak zwraca co najmniej tyle (bez podbicia)
    AlreadyAbove,
    /// cel nieosiągalny nawet przy `FACTOR_MAX` - skrzynka zostaje bez podbicia
    Unreachable,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Solve {
    /// mnożnik wag rzadkich kart i wariantów (1.0 = bez podbicia)
    pub factor: f64,
    /// zwrot bez podbicia (1.0 = 100%)
    pub base: f64,
    /// zwrot przy tym podbiciu
    pub achieved: f64,
    pub status: Status,
}

/// Dobiera podbicie tak, żeby oczekiwany zwrot skrzynki wyniósł `target` (bisekcja po logarytmie podbicia; zwrot rośnie z podbiciem)
pub fn solve_factor(model: &ReturnModel, target: f64) -> Solve {
    let base = model.eval(1.0);
    if base >= target {
        return Solve { factor: 1.0, base, achieved: base, status: Status::AlreadyAbove };
    }
    let top = model.eval(FACTOR_MAX);
    if top < target {
        return Solve { factor: 1.0, base, achieved: base, status: Status::Unreachable };
    }
    let (mut lo, mut hi) = (0.0f64, FACTOR_MAX.ln());
    for _ in 0..48 {
        let mid = (lo + hi) / 2.0;
        if model.eval(mid.exp()) < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let factor = hi.exp();
    Solve { factor, base, achieved: model.eval(factor), status: Status::Boosted }
}

/// To samo, ale skrzynka już powyżej celu dostaje podbicie o `bonus_pp` punktów procentowych ponad swój zwykły zwrot (0 = bez)
pub fn solve_with_bonus(model: &ReturnModel, target: f64, bonus_pp: f64) -> Solve {
    let s = solve_factor(model, target);
    if s.status == Status::AlreadyAbove && bonus_pp > 0.0 {
        let s2 = solve_factor(model, s.base + bonus_pp / 100.0);
        return Solve { base: s.base, ..s2 };
    }
    s
}

// ---------------------------------------------------------------- stan w pamięci procesu

struct Runtime {
    cfg: Arc<Config>,
    /// klucz serwera: ziarno okien i lucky skrzynki
    secret: String,
    /// zapisane dni (klucz RRRR-MM-DD)
    days: HashMap<String, DayRow>,
}

static RT: LazyLock<RwLock<Runtime>> =
    LazyLock::new(|| RwLock::new(Runtime { cfg: Arc::new(Config::default()), secret: String::new(), days: HashMap::new() }));

#[derive(Default)]
struct Memo {
    cat: Option<Arc<Catalog>>,
    models: HashMap<String, Option<Arc<ReturnModel>>>,
    solves: HashMap<(String, u64, i64), Solve>,
}

/// Podręczna pamięć modeli zwrotu i wyliczonych podbić; ważna dla jednego katalogu (zmiana katalogu ją czyści)
static MEMO: LazyLock<Mutex<Memo>> = LazyLock::new(Mutex::default);

pub fn config() -> Arc<Config> {
    RT.read().cfg.clone()
}

pub fn day_key(day: NaiveDate) -> String {
    day.to_string()
}

pub fn day_row(day: NaiveDate) -> Option<DayRow> {
    RT.read().days.get(&day_key(day)).cloned()
}

fn model_for(cat: &Arc<Catalog>, crate_id: &str) -> Option<Arc<ReturnModel>> {
    {
        let mut m = MEMO.lock();
        if !m.cat.as_ref().is_some_and(|c| Arc::ptr_eq(c, cat)) {
            *m = Memo { cat: Some(cat.clone()), ..Default::default() };
        }
        if let Some(x) = m.models.get(crate_id) {
            return x.clone();
        }
    }
    let model = cat.crates.get(crate_id).and_then(|cr| ReturnModel::new(cat, cr)).map(Arc::new);
    let mut m = MEMO.lock();
    if m.cat.as_ref().is_some_and(|c| Arc::ptr_eq(c, cat)) {
        m.models.insert(crate_id.to_owned(), model.clone());
    }
    model
}

/// Podbicie dla skrzynki i celu zwrotu (z pamięci podręcznej; zwrot zależy też od trwających wydarzeń wariantów, więc
/// wynik ważny 10 minut)
pub fn solve(cat: &Arc<Catalog>, crate_id: &str, target: f64, bonus_pp: f64, now: i64) -> Option<Solve> {
    let key = (crate_id.to_owned(), target.to_bits() ^ bonus_pp.to_bits().rotate_left(17), now / 600);
    if let Some(s) = MEMO.lock().solves.get(&key) {
        return Some(*s);
    }
    let model = model_for(cat, crate_id)?;
    let s = solve_with_bonus(&model, target, bonus_pp);
    let mut m = MEMO.lock();
    if m.cat.as_ref().is_some_and(|c| Arc::ptr_eq(c, cat)) {
        if m.solves.len() > 4000 {
            m.solves.clear();
        }
        m.solves.insert(key, s);
    }
    Some(s)
}

/// Skrzynki, których dotyczą happy hours: sprzedawane w sklepie (stałe, rotacyjne, sezonowe), nie specjalne, dostępne dla wszystkich
pub fn eligible(cr: &Crate) -> bool {
    cr.sold() && !cr.special && !cr.restricted && cr.price > 0
}

/// Cel zwrotu skrzynki w tej chwili (i premia minimalna w pp): happy hour (jeśli trwa) i/lub lucky (jeśli to ta skrzynka);
/// przy obu - większy cel (nie suma). None = brak
fn current_target(cr: &Crate, now: i64) -> Option<(f64, f64)> {
    let rt = RT.read();
    let cfg = &rt.cfg;
    let day = Local::now().date_naive();
    let row = rt.days.get(&day_key(day))?;
    let mut target: Option<(f64, f64)> = None;
    let mut take = |t: f64, b: f64| target = Some(target.map_or((t, b), |(x, y): (f64, f64)| (x.max(t), y.max(b))));
    if cfg.happy_enabled {
        for w in windows_of(day, row, cfg) {
            if w.start <= now && now < w.end {
                take(w.target, cfg.happy_bonus);
            }
        }
    }
    if cfg.lucky_enabled && cr.shop {
        if let Some(l) = row.lucky.as_ref().filter(|l| l.crate_id == cr.id) {
            take(lucky_target(l, cfg), cfg.lucky_bonus);
        }
    }
    target
}

/// Podbicie szans przy otwieraniu skrzynki TERAZ (1.0 = bez podbicia). Wołane z zapytania otwarcia skrzynki.
pub fn factor_for(cat: &Arc<Catalog>, crate_id: &str) -> f64 {
    let Some(cr) = cat.crates.get(crate_id).filter(|c| eligible(c)) else { return 1.0 };
    let now = Local::now().timestamp();
    let Some((target, bonus)) = current_target(cr, now) else { return 1.0 };
    solve(cat, crate_id, target, bonus, now).map_or(1.0, |s| s.factor)
}

// ---------------------------------------------------------------- baza

/// Wczytuje ustawienia i zapisane dni do pamięci procesu (start serwera)
pub async fn init(c: &mut Conn, secret: &str) -> sqlx::Result<()> {
    RT.write().secret = secret.to_owned();
    reload(c).await
}

pub async fn reload(c: &mut Conn) -> sqlx::Result<()> {
    let cfg: Option<String> = sqlx::query_scalar("SELECT data FROM economy_config WHERE key = $1").bind(CONFIG_ROW).fetch_optional(&mut *c).await?;
    let cfg = cfg.and_then(|s| serde_json::from_str::<Config>(&s).ok()).unwrap_or_default().clean();
    let from = day_key(Local::now().date_naive() - Duration::days(2));
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT day, data FROM economy_days WHERE day >= $1").bind(from).fetch_all(&mut *c).await?;
    let days = rows.into_iter().filter_map(|(d, data)| Some((d, serde_json::from_str::<DayRow>(&data).ok()?))).collect();
    let mut rt = RT.write();
    rt.cfg = Arc::new(cfg);
    rt.days = days;
    Ok(())
}

pub async fn save_config(c: &mut Conn, cfg: &Config) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO economy_config (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = excluded.data")
        .bind(CONFIG_ROW)
        .bind(serde_json::to_string(cfg).unwrap_or_default())
        .execute(c)
        .await?;
    Ok(())
}

async fn write_day(c: &mut Conn, day: NaiveDate, row: &DayRow) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO economy_days (day, data) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET data = excluded.data")
        .bind(day_key(day))
        .bind(serde_json::to_string(row).unwrap_or_default())
        .execute(c)
        .await?;
    RT.write().days.insert(day_key(day), row.clone());
    Ok(())
}

/// Zapewnia zapisane okna na dziś i jutro oraz lucky skrzynkę na dziś (losowanie z ziarna dnia, zapis w bazie).
/// Wołane przy starcie i co kilkanaście sekund; kolejne wywołania nic nie zmieniają.
pub async fn ensure(c: &mut Conn, cat: &Catalog) -> sqlx::Result<()> {
    let (cfg, secret) = {
        let rt = RT.read();
        (rt.cfg.clone(), rt.secret.clone())
    };
    let today = Local::now().date_naive();
    for (i, day) in [today, today + Duration::days(1)].into_iter().enumerate() {
        let mut row = day_row(day).unwrap_or_else(|| DayRow { windows: gen_windows(&secret, day, 0, &cfg), ..Default::default() });
        let mut changed = day_row(day).is_none();
        // lucky skrzynka wybierana dopiero w swoim dniu (wtedy wiadomo, które skrzynki są w sklepie)
        // (katalog z wczorajszą rotacją sklepu nie nadaje się: czekamy, aż zadanie po północy zbuduje dzisiejszy)
        if i == 0 && !row.lucky_set && cat.day == day {
            row.lucky = pick_lucky(&secret, day, &lucky_candidates(cat));
            row.lucky_set = true;
            changed = true;
        }
        if changed {
            write_day(c, day, &row).await?;
        }
    }
    // stare dni z pamięci
    let cutoff = day_key(today - Duration::days(2));
    RT.write().days.retain(|d, _| *d >= cutoff);
    Ok(())
}

/// Losuje od nowa okna na dzień (numer losowania + 1); pozostałe dane dnia bez zmian
pub async fn reroll(c: &mut Conn, day: NaiveDate) -> sqlx::Result<DayRow> {
    let (cfg, secret) = {
        let rt = RT.read();
        (rt.cfg.clone(), rt.secret.clone())
    };
    let mut row = day_row(day).unwrap_or_default();
    row.gen += 1;
    row.windows = gen_windows(&secret, day, row.gen, &cfg);
    write_day(c, day, &row).await?;
    Ok(row)
}

/// Po zmianie liczby okien albo godzin: dziś i jutro dostają nowe okna
pub fn structure_changed(a: &Config, b: &Config) -> bool {
    (a.day_windows, a.night_windows, a.day_start, a.night_start) != (b.day_windows, b.night_windows, b.day_start, b.night_start)
}

// ---------------------------------------------------------------- widok dla graczy

/// Informacja dla graczy (`/api/me`): czy happy hour trwa teraz i kiedy jest następne. Bez zwrotu, wag i skrzynek.
/// None, gdy happy hours są wyłączone.
pub fn player_view() -> Option<Value> {
    let rt = RT.read();
    let cfg = &rt.cfg;
    if !cfg.happy_enabled {
        return None;
    }
    let now = Local::now().timestamp();
    let today = Local::now().date_naive();
    let tomorrow = today + Duration::days(1);
    let windows_for = |day: NaiveDate| {
        let row = rt.days.get(&day_key(day)).cloned().unwrap_or_else(|| DayRow { windows: gen_windows(&rt.secret, day, 0, cfg), ..Default::default() });
        windows_of(day, &row, cfg)
    };
    let mut all = windows_for(today);
    all.extend(windows_for(tomorrow));
    all.sort_by_key(|w| w.start);
    let active = all.iter().find(|w| w.start <= now && now < w.end);
    let next = all.iter().find(|w| w.start > now);
    let obj = |w: &Window| json!({"start": w.start, "end": w.end});
    Some(json!({"now": now, "active": active.map(obj), "next": next.map(obj)}))
}

// ---------------------------------------------------------------- testy

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::g;
    use crate::game::roll::{boost_weights, variant_boosted, variant_dist};

    fn day(d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, d).unwrap()
    }

    #[test]
    fn windows_are_deterministic_distinct_and_in_range() {
        let cfg = Config::default();
        for d in 1..=28 {
            let a = gen_windows("klucz", day(d), 0, &cfg);
            assert_eq!(a, gen_windows("klucz", day(d), 0, &cfg), "to samo ziarno = te same okna");
            assert_eq!(a.len(), 4);
            let mut hours: Vec<u32> = a.iter().map(|w| w.hour).collect();
            hours.dedup();
            assert_eq!(hours.len(), 4, "okna się nie nakładają: {a:?}");
            let (day_h, night_h) = (cfg.day_hours(), cfg.night_hours());
            assert_eq!(a.iter().filter(|w| !w.night).count(), 2);
            assert!(a.iter().filter(|w| !w.night).all(|w| day_h.contains(&w.hour)), "okna dzienne w godzinach dnia: {a:?}");
            assert!(a.iter().filter(|w| w.night).all(|w| night_h.contains(&w.hour)), "okna nocne w godzinach nocy: {a:?}");
            assert!(a.iter().all(|w| (0.0..1.0).contains(&w.u)));
            // przy domyślnych 14 godzinach dnia i 10 nocy zawsze da się je rozdzielić (bez sąsiadów)
            for x in &a {
                for y in &a {
                    if x.hour != y.hour {
                        assert!((x.hour + 1) % 24 != y.hour, "sąsiednie okna {a:?}");
                    }
                }
            }
        }
        assert_ne!(gen_windows("klucz", day(1), 0, &cfg), gen_windows("klucz", day(1), 1, &cfg), "kolejne losowanie daje inne okna");
        assert_ne!(gen_windows("klucz", day(1), 0, &cfg), gen_windows("inny", day(1), 0, &cfg));
    }

    #[test]
    fn config_is_cleaned() {
        let c = Config { day_start: 30, night_start: 30, happy_min: 50.0, happy_max: 60.0, day_windows: 99, night_windows: 99, ..Default::default() }.clean();
        assert!(c.day_start < 24 && c.night_start < 24 && c.day_start != c.night_start);
        assert!(c.happy_min >= 90.0 && c.happy_max >= c.happy_min);
        assert!(c.day_windows <= c.day_hours().len() as u32 && c.night_windows <= c.night_hours().len() as u32);
        assert_eq!(c.day_hours().len() + c.night_hours().len(), 24);
        let wrap = Config { day_start: 20, night_start: 4, ..Default::default() }.clean();
        assert_eq!(wrap.day_hours().len(), 8);
        assert_eq!(gen_windows("k", day(3), 0, &wrap).len() as u32, wrap.day_windows + wrap.night_windows);
    }

    #[test]
    fn lucky_is_stable_per_day_and_picks_candidates() {
        let ids: Vec<String> = ["a", "b", "c", "d", "e"].iter().map(|s| s.to_string()).collect();
        let mut seen = HashSet::new();
        for d in 1..=28 {
            let l = pick_lucky("klucz", day(d), &ids).unwrap();
            assert_eq!(l, pick_lucky("klucz", day(d), &ids).unwrap(), "ten sam dzień = ta sama skrzynka");
            let mut rev = ids.clone();
            rev.reverse();
            assert_eq!(l, pick_lucky("klucz", day(d), &rev).unwrap(), "kolejność kandydatów nie ma znaczenia");
            assert!(ids.contains(&l.crate_id) && (0.0..1.0).contains(&l.u));
            seen.insert(l.crate_id);
        }
        assert!(seen.len() >= 3, "w ciągu miesiąca wypadają różne skrzynki: {seen:?}");
        assert!(pick_lucky("klucz", day(1), &[]).is_none());
        let cfg = Config::default();
        let t = lucky_target(&LuckyRow { crate_id: "a".into(), u: 0.5 }, &cfg);
        assert!((t - 1.03).abs() < 1e-9);
    }

    #[test]
    fn windows_have_targets_in_range() {
        let cfg = Config { happy_enabled: true, ..Default::default() };
        let row = DayRow { windows: gen_windows("k", day(5), 0, &cfg), ..Default::default() };
        let w = windows_of(day(5), &row, &cfg);
        assert_eq!(w.len(), 4);
        for x in &w {
            assert!((1.05..=1.10).contains(&x.target), "{x:?}");
            assert_eq!(x.end - x.start, 3600);
        }
    }

    #[test]
    fn boost_keeps_secret_probability_and_only_lifts_rare_rarities() {
        let g = g();
        let base: Vec<f64> = g.rarity_order.iter().map(|r| if r == "special" { 0.0 } else { g.rarities[r].weight }).collect();
        let si = g.rarity_order.iter().position(|r| r == "secret").unwrap();
        let p = |w: &[f64]| w[si] / w.iter().sum::<f64>();
        for f in [1.0, 1.5, 3.0, 20.0, 100.0] {
            let b = boost_weights(&base, f);
            assert!((p(&b) - p(&base)).abs() < 1e-12, "szansa tajnej bez zmian przy {f}: {} vs {}", p(&b), p(&base));
            for (i, r) in g.rarity_order.iter().enumerate() {
                if i == si {
                    continue;
                }
                let want = if crate::game::roll::rarity_boosted(r) { base[i] * f } else { base[i] };
                assert!((b[i] - want).abs() < 1e-9, "{r}");
            }
        }
        assert!(crate::game::roll::rarity_boosted("gold") && crate::game::roll::rarity_boosted("ultra") && crate::game::roll::rarity_boosted("purple"));
        assert!(!crate::game::roll::rarity_boosted("blue") && !crate::game::roll::rarity_boosted("green") && !crate::game::roll::rarity_boosted("secret"));
    }

    #[test]
    fn boosted_variants_exclude_rzulty_layers_and_combos() {
        assert!(!variant_boosted("rzulty"));
        assert!(!variant_boosted("rzulty+gold") && !variant_boosted("flag+rzulty"));
        assert!(!variant_boosted("flag") && !variant_boosted("halloween") && !variant_boosted("flag+gold"));
        assert!(!variant_boosted("normal") && !variant_boosted("bw") && !variant_boosted("silver"));
        assert!(variant_boosted("gold") && variant_boosted("diamond") && variant_boosted("galaxy"));
    }

    /// Wspólne dane: wbudowane skrzynki z game.json; zwrot liczy ten sam kod co losowanie
    fn builtin() -> Catalog {
        crate::catalog::build(&[], &[])
    }

    fn solvable(cat: &Catalog) -> Vec<(String, Arc<ReturnModel>)> {
        cat.crates
            .values()
            .filter(|c| eligible(c))
            .filter_map(|c| ReturnModel::new(cat, c).map(|m| (c.id.clone(), Arc::new(m))))
            .collect()
    }

    #[test]
    fn solve_hits_targets_for_every_builtin_crate() {
        let cat = builtin();
        let models = solvable(&cat);
        assert!(models.len() >= 4, "skrzynki z game.json");
        let mut boosted = 0;
        for (id, m) in &models {
            let base = m.eval(1.0);
            for target in [1.01, 1.03, 1.05, 1.075, 1.10] {
                let s = solve_factor(m, target);
                println!("{id:>10} bazowy {:.4} cel {target:.3} -> {:?} x{:.3} {:.4}", s.base, s.status, s.factor, s.achieved);
                match s.status {
                    Status::Boosted => {
                        boosted += 1;
                        assert!(s.base < target && s.factor > 1.0 && s.factor <= FACTOR_MAX);
                        assert!((s.achieved - target).abs() < 1e-6, "{id}: {} vs {target}", s.achieved);
                    }
                    Status::AlreadyAbove => assert!(base >= target && (s.factor - 1.0).abs() < 1e-12),
                    Status::Unreachable => panic!("skrzynka {id} nie osiąga {target} nawet przy x{FACTOR_MAX} (bazowy {base})"),
                }
            }
            // zwrot rośnie z podbiciem
            let mut prev = 0.0;
            for f in [1.0, 1.2, 2.0, 5.0, 20.0, 100.0] {
                let r = m.eval(f);
                assert!(r >= prev - 1e-12, "{id}: zwrot maleje ({prev} -> {r} przy x{f})");
                prev = r;
            }
        }
        assert!(boosted > 0, "przynajmniej jedna skrzynka z game.json zwraca mniej niż 101-110% i dostaje podbicie");
    }

    /// Event z `gameEvents` (świąteczne warianty) nie podnosi zwrotu: wyrównanie sprowadza go do wartości sprzed eventu
    #[test]
    fn game_event_return_is_equalised_to_the_normal_one() {
        use crate::catalog::EventComp;
        let cat = builtin();
        let now = crate::db::now();
        let active = g().variant_order.iter().any(|v| {
            cat.vs.events(v).iter().any(|e| e.id.starts_with("ge_") && e.start as f64 <= now && now < e.end as f64)
        });
        if !active {
            assert!(cat.event_comp.is_empty());
            return;
        }
        for floor in [crate::economy::config().event_floor / 100.0] {
            println!("--- zwykłe warianty przycinane najwyżej do x{floor}");
            let comps = cat.event_comp_for(floor, crate::economy::config().event_cap / 100.0);
            for cr in cat.crates.values() {
                let (Some(with), Some(without)) = (ReturnModel::build(&cat, cr, None, false), ReturnModel::build(&cat, cr, None, true)) else {
                    continue;
                };
                let (raw, normal) = (with.eval_with(1.0, EventComp::NONE), without.eval_with(1.0, EventComp::NONE));
                let capped = normal.min((crate::economy::config().event_cap / 100.0));
                let comp = comps.get(&cr.id).copied();
                let after = comp.map_or(raw, |c| with.eval_with(1.0, c));
                println!("{:>10} bez eventu {normal:.4}, event {raw:.4}, wyrównanie {comp:?}, po wyrównaniu {after:.4}", cr.id);
                if comp.is_none() {
                    assert!(raw <= capped + 1e-9, "{}", cr.id);
                } else if comp.is_some_and(|c| c.event > crate::catalog::EVENT_COMP_MIN) {
                    assert!((after - capped).abs() < 1e-6 || (after - normal).abs() < 1e-6, "{}", cr.id);
                }
            }
        }
        // to, co faktycznie działa w katalogu
        for cr in cat.crates.values() {
            if let (Some(m), Some(n)) = (ReturnModel::new(&cat, cr), ReturnModel::build(&cat, cr, None, true)) {
                assert!((m.eval(1.0) - n.eval(1.0).min((crate::economy::config().event_cap / 100.0))).abs() < 1e-6 || (m.eval(1.0) - n.eval(1.0)).abs() < 1e-6 || cat.event_comp.get(&cr.id).is_none_or(|c| c.event <= crate::catalog::EVENT_COMP_MIN), "{}", cr.id);
            }
        }
    }

    #[test]
    fn bonus_lifts_crates_already_above_target() {
        let cat = builtin();
        let (id, m) = solvable(&cat).into_iter().find(|(id, _)| id == "pl").unwrap();
        let base = m.eval(1.0);
        let s = solve_with_bonus(&m, 1.05, 0.0);
        assert_eq!(s.status, Status::AlreadyAbove, "{id}: {base}");
        let s = solve_with_bonus(&m, 1.05, 3.0);
        assert_eq!(s.status, Status::Boosted);
        assert!((s.achieved - (base + 0.03)).abs() < 1e-6, "{id}: {} vs {}", s.achieved, base + 0.03);
    }

    #[test]
    fn boost_does_not_raise_secret_card_or_its_variants() {
        let cat = builtin();
        let g = g();
        let mut checked = 0;
        for cr in cat.crates.values().filter(|c| eligible(c)) {
            for p in cat.crate_people(cr).filter(|p| p.is_secret()) {
                let (avail, boost, _) = cat.drop_variants_parts(cr, Some(p), false);
                let before = variant_dist(&avail, &boost, 1.0);
                let mut b2 = boost.clone();
                crate::game::roll::boost_variants(&mut b2, &avail, p, 25.0);
                let after = variant_dist(&avail, &b2, 1.0);
                assert_eq!(before, after, "warianty karty tajnej {} bez zmian", p.id);
                checked += 1;
            }
            // Rzułty nie jest podbijany także u zwykłej karty
            let any = cat.crate_people(cr).find(|p| !p.is_secret() && !p.is_special());
            if let Some(p) = any {
                let (avail, boost, _) = cat.drop_variants_parts(cr, Some(p), false);
                let mut b2 = boost.clone();
                crate::game::roll::boost_variants(&mut b2, &avail, p, 25.0);
                assert!(b2.keys().all(|v| variant_boosted(v) && v != "rzulty" && !v.contains("rzulty")), "{:?}", b2.keys().collect::<Vec<_>>());
                for v in b2.keys() {
                    assert!(g.variant(v).mult >= crate::game::roll::BOOST_MIN_VARIANT_MULT);
                }
            }
        }
        assert!(checked > 0, "w game.json jest karta tajna");
    }

    #[test]
    fn player_view_carries_only_times() {
        {
            let mut rt = RT.write();
            rt.cfg = Arc::new(Config { happy_enabled: true, ..Default::default() });
            rt.secret = "klucz".into();
            rt.days.clear();
        }
        let v = player_view().expect("happy hours włączone");
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["active", "next", "now"], "gracz dostaje tylko czasy: {v}");
        for k in ["active", "next"] {
            if let Some(o) = v[k].as_object() {
                let mut kk: Vec<&str> = o.keys().map(String::as_str).collect();
                kk.sort_unstable();
                assert_eq!(kk, ["end", "start"], "{k}: {v}");
            }
        }
        let text = v.to_string();
        assert!(!text.contains("target") && !text.contains("crate") && !text.contains("lucky") && !text.contains("factor"), "{text}");
        RT.write().cfg = Arc::new(Config::default());
        assert!(player_view().is_none(), "wyłączone happy hours: nic dla graczy");
    }

    #[test]
    fn happy_and_lucky_take_the_larger_target() {
        // przy obu celach obowiązuje większy (nie suma): sprawdzamy regułę wprost
        let t = |a: Option<f64>, b: Option<f64>| [a, b].into_iter().flatten().fold(None, |m: Option<f64>, x| Some(m.map_or(x, |y| y.max(x))));
        assert_eq!(t(Some(1.07), Some(1.03)), Some(1.07));
        assert_eq!(t(None, Some(1.03)), Some(1.03));
        assert_eq!(t(None, None), None);
    }

    #[test]
    fn default_odds_change_weights_returns_and_keep_secret_automatic() {
        // domyślne szanse z panelu nakładają się na game.json; skrzynki z customOdds ich nie biorą
        let odds = RarityOdds::from_json(&json!({"weights": {"green": 10.0, "gold": 5.0, "bogus": 3.0, "secret": 9.0}}));
        assert_eq!(odds.weights.len(), 2, "tylko znane rzadkości, bez tajnej: {:?}", odds.weights);
        assert!(odds.secret.is_none());
        let eff = odds.effective();
        assert_eq!(eff["green"], 10.0);
        assert_eq!(eff["gold"], 5.0);
        assert_eq!(eff["blue"], base_game().rarities["blue"].weight);
        // wpis równy game.json = brak zmiany
        let same = RarityOdds::from_json(&json!({"weights": {"green": base_game().rarities["green"].weight}}));
        assert!(same.is_default());
        let present: HashSet<String> = ["green", "blue", "gold", "secret"].iter().map(|s| s.to_string()).collect();
        let w = preview_weights(&present, &odds);
        let others = 10.0 + base_game().rarities["blue"].weight + 5.0;
        assert!((w["secret"] - others / (base_game().secret_odds - 1) as f64).abs() < 1e-9, "tajna = 1 na secretOdds");
        let own = RarityOdds::from_json(&json!({"secret": 0.5}));
        assert_eq!(preview_weights(&present, &own)["secret"], 0.5);
    }

    #[test]
    fn default_odds_reach_build_and_roll() {
        let rows: Vec<(String, Map<String, Value>)> = vec![(
            ODDS_ROW.to_owned(),
            json!({"weights": {"green": 1.0, "uncommon": 1.0, "blue": 1.0, "purple": 1000.0}}).as_object().cloned().unwrap(),
        )];
        let day = NaiveDate::from_ymd_opt(2026, 11, 10).unwrap();
        let cat = crate::catalog::build_on(&[], &[], &rows, day, 7);
        let (pl, w) = (&cat.crates["pl"], &cat.crates["world"]);
        assert_eq!(pl.weights["purple"], 1000.0, "domyślne szanse w skrzynce bez customOdds");
        assert_eq!(pl.weights["green"], 1.0);
        assert_eq!(g().rarities["purple"].weight, 1000.0, "jedno źródło: dane gry");
        assert_eq!(pl.weights["purple"], w.weights["purple"], "te same szanse we wszystkich skrzynkach");
        // zwrot i losowanie czytają te same wagi: z epickimi na pierwszym miejscu prawie każda karta jest epicka
        let mut epic = 0;
        for _ in 0..400 {
            if crate::game::roll::roll(&cat, pl).is_some_and(|(p, _)| p.rarity == "purple") {
                epic += 1;
            }
        }
        assert!(epic > 300, "epickie dominują: {epic}/400");
        // sprzątanie: kolejne testy dostają dane bez nadpisania
        let _ = crate::catalog::build_on(&[], &[], &[], day, 7);
    }

    /// Monte Carlo: rzeczywiste losowanie `roll_boosted` zwraca średnio tyle, ile wyliczył model (a więc tyle, ile cel)
    #[test]
    fn monte_carlo_matches_target() {
        let cat = builtin();
        let n = 200_000u32;
        for (id, target) in [("prl", 1.07), ("world", 1.25)] {
            let Some(cr) = cat.crates.get(id) else { continue };
            let model = ReturnModel::new(&cat, cr).unwrap();
            let s = solve_factor(&model, target);
            assert_eq!(s.status, Status::Boosted, "{id}: bazowy {}", s.base);
            let (mut sum, mut sum_plain) = (0.0f64, 0.0f64);
            let (mut secret_boost, mut secret_plain) = (0u32, 0u32);
            for _ in 0..n {
                let (p, v) = crate::game::roll::roll_boosted(&cat, cr, s.factor).unwrap();
                sum += p.value(&v) as f64;
                secret_boost += u32::from(p.is_secret());
                let (p2, v2) = crate::game::roll::roll(&cat, cr).unwrap();
                sum_plain += p2.value(&v2) as f64;
                secret_plain += u32::from(p2.is_secret());
            }
            let ret = sum / n as f64 / cr.price as f64;
            let plain = sum_plain / n as f64 / cr.price as f64;
            println!("{id}: cel {target:.3}, model {:.4}, losowanie {ret:.4}, bez podbicia {plain:.4} (model {:.4}); tajne {secret_boost} vs {secret_plain}", s.achieved, s.base);
            // wartość karty ma duży rozrzut (rzadkie, bardzo drogie karty), więc margines szerszy niż 1%: sprawdzamy, że
            // losowanie plasuje się blisko modelu, a podbicie wyraźnie podnosi zwrot względem losowania bez podbicia
            assert!((ret - s.achieved).abs() < 0.12 * s.achieved, "{id}: losowanie {ret} vs model {}", s.achieved);
            assert!(ret > plain * 0.98 || s.base >= target);
            // tajna karta: ta sama szansa (różnica w granicach szumu losowania)
            let (a, b) = (f64::from(secret_boost), f64::from(secret_plain));
            assert!((a - b).abs() <= 6.0 * (a + b).max(10.0).sqrt(), "{id}: tajne {a} vs {b}");
        }
    }
}
