//! ScamBox - serwer gry (Rust: axum + tokio + sqlx/PostgreSQL). Przeglądarka (web/, static/) bez zmian.
//!
//!   cargo run --release                 gra na http://127.0.0.1:5000
//!   cargo run --release -- --lan        dostęp z innych komputerów w sieci
//!   cargo run --release -- --test       osobna baza (TEST_DATABASE_URL), port 5001
//!   cargo run --release -- export-catalog
//!   cargo run --release -- fetch-images [--force]

mod arena;
mod achievements;
mod assets;
mod backup;
mod borders;
mod horses;
mod auth;
mod catalog;
mod chess;
mod config;
mod data;
mod db;
mod domain;
mod economy;
mod error;
mod events;
mod cosmetics;
mod exp;
mod export;
mod game;
mod gotrue;
mod ids;
mod images;
mod lenient;
mod mail_templates;
mod mailer;
mod aim_sim;
mod det;
mod live;
mod snake_sim;
mod snake3d_sim;
mod run_sim;
mod pinball_sim;
mod invaders_sim;
mod aimpulse_sim;
mod routes;
mod startup;
mod state;
mod stickers;
mod text;
mod tokens;
mod variants;
mod versions;
mod web;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use arc_swap::ArcSwap;
use axum::extract::{MatchedPath, Request};
use axum::middleware::{self, Next};
use axum::response::Response;
use clap::Parser;
use tower_http::compression::{CompressionLayer, CompressionLevel};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::trace::TraceLayer;

use crate::config::{Cli, Command, Config};
use crate::images::{Images, Kind};
use crate::state::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    let cli = Cli::parse();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
            if cli.dev {
                "scambox=debug,tower_http=debug".into()
            } else {
                "scambox=info".into()
            }
        }))
        .init();
    let cfg = Config::load(&cli)?;
    match cli.command.clone().unwrap_or(Command::Serve) {
        Command::Serve => serve(cfg).await,
        Command::ExportCatalog => {
            let pool = db::connect(&cfg).await?;
            let (crates, cards, imgs) = export::export_catalog(&pool, &cfg).await?;
            println!(
                "Wyeksportowano: {crates} skrzynek, {cards} kart, {imgs} własnych zdjęć -> seed/catalog_export.json, seed/custom_images/"
            );
            Ok(())
        }
        Command::FetchImages { force } => {
            let pool = db::connect(&cfg).await?;
            db::init_schema(&pool).await?;
            let cat = catalog::load(&mut *pool.acquire().await?).await?;
            let images = Arc::new(Images::new(&cfg.data_dir));
            let people: Vec<_> = cat.people.values().map(|p| (p.id.clone(), p.wiki.clone())).collect();
            let res = images.fetch(&people, force).await;
            let missing: Vec<&String> = res.iter().filter(|(_, ok)| !**ok).map(|(p, _)| p).collect();
            println!(
                "Główne: {}/{}{}",
                res.len() - missing.len(),
                res.len(),
                if missing.is_empty() {
                    String::new()
                } else {
                    format!(" | brak: {}", missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "))
                }
            );
            let n = images.fetch_alt(&people, force).await;
            let have = people.iter().filter(|(p, _)| images.find(p, &Kind::Alt).is_some()).count();
            println!("Alternatywne: {have}/{} (nowe: {n})", people.len());
            Ok(())
        }
    }
}

async fn serve(cfg: Config) -> anyhow::Result<()> {
    // druga kopia gry na zajętym porcie się nie uruchomi
    let listener = match tokio::net::TcpListener::bind(cfg.addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("\n  !!! Gra już działa (port {} jest zajęty) - prawdopodobnie w innym oknie: {e}", cfg.addr.port());
            eprintln!("  Zamknij tamto okno (Ctrl+C) i uruchom grę jeszcze raz.\n");
            std::process::exit(1);
        }
    };
    if let Some(addr) = cfg.metrics_addr {
        match metrics_exporter_prometheus::PrometheusBuilder::new().with_http_listener(addr).install() {
            Ok(()) => tracing::info!("metryki Prometheus: http://{addr}/metrics"),
            Err(e) => tracing::warn!("metryki wyłączone ({addr}): {e}"),
        }
    }

    let pool = db::connect(&cfg).await?;
    let cat = startup::init_db(&pool, &cfg).await?;
    routes::poker::restore(&pool).await?; // stoły pokera były w pamięci - przyniesione karty wracają do graczy
    let images = Arc::new(Images::new(&cfg.data_dir));
    let st = AppState {
        db: pool,
        cfg: Arc::new(cfg.clone()),
        catalog: Arc::new(ArcSwap::from_pointee(cat)),
        images: images.clone(),
        arena: Arc::default(),
        login: Arc::default(),
        cookie_key: auth::cookie_key(&cfg.secret_key),
        online: Default::default(),
        backups: Arc::new(backup::Backups::new(&cfg).await),
    };
    state::set_global_catalog(st.catalog.clone());
    if cfg.owner_ids.is_empty() {
        tracing::warn!("brak OWNER_IDS: nikt nie pobierze kopii bazy z panelu (automatyczne kopie i tak się robią)");
    }
    // happy hours i lucky skrzynka: ustawienia i okna dnia do pamięci procesu, potem co kilkanaście sekund uzupełnianie dni
    {
        let mut c = st.db.acquire().await?;
        economy::init(&mut c, &cfg.secret_key).await?;
        // katalog był budowany przed wczytaniem ustawień ekonomii: wyrównanie zwrotu eventu liczy się z zapisanych ustawień
        let (now, def) = (economy::config(), economy::Config::default());
        if (now.event_enabled, now.event_floor, now.event_cap) != (def.event_enabled, def.event_floor, def.event_cap) {
            st.refresh_catalog().await?;
        }
        economy::ensure(&mut c, &st.cat()).await?;
    }
    let eco = st.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        loop {
            tick.tick().await;
            let res = async {
                let mut c = eco.db.acquire().await?;
                economy::ensure(&mut c, &eco.cat()).await
            }
            .await;
            if let Err(e) = res {
                tracing::warn!("ekonomia (okna happy hour): {e:#}");
            }
        }
    });
    // automatyczne kopie bazy (BACKUP_EVERY_HOURS)
    tokio::spawn(st.backups.clone().run_schedule());

    // zdjęcia kart - w tle: najpierw stare pliki (jpg/png/gif/bmp) -> WebP, potem brakujące z Wikipedii
    let people: Vec<_> = st.cat().people.values().map(|p| (p.id.clone(), p.wiki.clone())).collect();
    tokio::spawn(async move {
        let dir = images.cache_dir.clone();
        match tokio::task::spawn_blocking(move || images::migrate_to_webp(&dir)).await {
            Ok((done, skipped, failed)) if done + skipped + failed > 0 => {
                tracing::info!("[zdjęcia] migracja do WebP: zamieniono {done}, pominięto {skipped} (animowane GIF-y), błędów {failed}")
            }
            Ok(_) => {}
            Err(e) => tracing::warn!("[zdjęcia] migracja do WebP przerwana: {e}"),
        }
        images.prefetch_all(people).await
    });
    // porzucone walki i wyzwania w Arenie
    let arena = st.arena.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            arena.inner.lock().await.cleanup();
        }
    });
    // poker: czas tury i kolejne rozdania
    tokio::spawn(routes::poker::run_ticker(st.clone()));
    // nowy dzień: katalog od nowa - rotacja skrzynek i sezony w sklepie
    let daily = st.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(20));
        let mut day = chrono::Local::now().date_naive();
        loop {
            tick.tick().await;
            let now = chrono::Local::now().date_naive();
            if now != day {
                match daily.refresh_catalog().await {
                    Ok(()) => day = now,
                    Err(e) => tracing::warn!("katalog na nowy dzień: {e:#}"),
                }
            }
        }
    });

    let app = routes::router(st.clone())
        .route("/static/{*path}", axum::routing::get(assets::serve_static))
        .route("/app/{*path}", axum::routing::get(assets::serve_web))
        // osiągnięcia (X-Ach) i X-Bibi po udanym zapytaniu
        .layer(middleware::from_fn_with_state(st, achievements::layer))
        .layer(middleware::from_fn(web::cache_headers))
        .layer(CompressionLayer::new().quality(CompressionLevel::Precise(5)).compress_when(web::gzip_predicate()))
        .layer(RequestBodyLimitLayer::new(20 * 1024 * 1024))
        .layer(axum::extract::DefaultBodyLimit::max(20 * 1024 * 1024))
        .layer(middleware::from_fn(track_metrics))
        .layer(TraceLayer::new_for_http());

    if cfg.lan {
        println!("\n  Znajomi w tej samej sieci wchodzą na:  http://{}:{}\n", lan_address(), cfg.addr.port());
    }
    if cfg.operator_name.is_none() || cfg.contact_email.is_none() {
        tracing::warn!("brak OPERATOR_NAME lub CONTACT_EMAIL: regulamin i polityka prywatnosci pokaza znacznik do uzupelnienia");
    }
    println!("\n  Gra działa na:  http://127.0.0.1:{}   (baza: {})\n", cfg.addr.port(), cfg.describe_db());
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

/// Liczba i czas zapytań (metryki Prometheus)
async fn track_metrics(req: Request, next: Next) -> Response {
    let start = Instant::now();
    let path = req.extensions().get::<MatchedPath>().map(|p| p.as_str().to_owned()).unwrap_or_else(|| "other".into());
    let method = req.method().to_string();
    let resp = next.run(req).await;
    let labels = [("method", method), ("path", path), ("status", resp.status().as_u16().to_string())];
    metrics::counter!("scambox_http_requests_total", &labels).increment(1);
    metrics::histogram!("scambox_http_request_duration_seconds", &labels).record(start.elapsed().as_secs_f64());
    resp
}

fn lan_address() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| {
            s.connect("10.255.255.255:1")?;
            s.local_addr()
        })
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "?".into())
}
