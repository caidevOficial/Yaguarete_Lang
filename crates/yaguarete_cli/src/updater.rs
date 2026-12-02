//! Verificación de nuevas versiones de YAGUARETÉ contra GitHub Releases.
//! Port del módulo `pseudocode/updater.py`: comparte formato de caché (`version_cache.json`).

use serde_json::{json, Value};
use std::path::PathBuf;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const GITHUB_REPO: &str = "caidevOficial/Yaguarete_Lang";
const CACHE_TTL_SECS: f64 = 43200.0;

#[derive(Clone, Debug)]
pub struct ReleaseInfo {
    pub latest_version: String,
    pub html_url: String,
    pub installer_url: String,
}

#[derive(Debug)]
pub enum VersionStatus {
    UpdateAvailable(ReleaseInfo),
    UpToDate,
    NetworkError,
}

/// Parsea 'v2.0.1' / '2.0.1' / '2.0.1-beta' a una tupla comparable.
pub fn parse_version(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split('.')
        .map(|piece| {
            let digits: String = piece.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse().unwrap_or(0)
        })
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (mut a, mut b) = (parse_version(latest), parse_version(current));
    let n = a.len().max(b.len());
    a.resize(n, 0);
    b.resize(n, 0);
    a > b
}

struct CachedEntry {
    info: ReleaseInfo,
    last_checked: f64,
    etag: Option<String>,
    raw: Value,
}

fn network_disabled() -> bool {
    ["YAGUARETE_NO_UPDATE_CHECK", "YAGUARETE_ECO_OFFLINE"]
        .iter()
        .any(|k| std::env::var(k).ok().as_deref() == Some("1"))
}

fn cache_file_path() -> Option<PathBuf> {
    let dir = match std::env::var_os("LOCALAPPDATA") {
        Some(p) => PathBuf::from(p).join("Yaguarete"),
        None => PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?)
            .join(".yaguarete"),
    };
    Some(dir.join("version_cache.json"))
}

fn ensure_cache_path() -> Option<PathBuf> {
    let path = cache_file_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok()?;
    }
    Some(path)
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn info_from_value(v: &Value) -> Option<ReleaseInfo> {
    let latest = v.get("latest_version")?.as_str()?.to_string();
    if latest.is_empty() {
        return None;
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Some(ReleaseInfo {
        latest_version: latest,
        html_url: {
            let u = s("html_url");
            if u.is_empty() {
                format!("https://github.com/{GITHUB_REPO}/releases/latest")
            } else {
                u
            }
        },
        installer_url: s("installer_url"),
    })
}

fn read_cache_entry() -> Option<CachedEntry> {
    let text = std::fs::read_to_string(cache_file_path()?).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let info = info_from_value(&v)?;
    let last_checked = v.get("last_checked").and_then(Value::as_f64).unwrap_or(0.0);
    let etag = v
        .get("etag")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    Some(CachedEntry {
        info,
        last_checked,
        etag,
        raw: v,
    })
}

fn read_cache() -> Option<ReleaseInfo> {
    let entry = read_cache_entry()?;
    if entry.last_checked > 0.0 && now_secs() - entry.last_checked < CACHE_TTL_SECS {
        Some(entry.info)
    } else {
        None
    }
}

fn touch_cache_value(mut v: Value) {
    if let Some(path) = ensure_cache_path() {
        if let Some(obj) = v.as_object_mut() {
            obj.insert("last_checked".to_string(), json!(now_secs()));
            if let Ok(serialized) = serde_json::to_string_pretty(&v) {
                let _ = std::fs::write(path, serialized);
            }
        }
    }
}

fn write_cache(info: &ReleaseInfo, etag: Option<&str>) {
    if let Some(path) = ensure_cache_path() {
        let mut v = json!({
            "latest_version": info.latest_version,
            "tag_name": format!("v{}", info.latest_version),
            "html_url": info.html_url,
            "installer_url": info.installer_url,
            "last_checked": now_secs(),
        });
        if let (Some(e), Some(obj)) = (etag.filter(|s| !s.is_empty()), v.as_object_mut()) {
            obj.insert("etag".to_string(), json!(e));
        }
        let _ = std::fs::write(path, serde_json::to_string_pretty(&v).unwrap_or_default());
    }
}

pub fn fetch_latest_release(timeout: Duration) -> Option<ReleaseInfo> {
    if network_disabled() {
        return None;
    }

    let prev_cache = read_cache_entry();
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let mut req = ureq::get(&url)
        .set("User-Agent", "Yaguarete-Lang-Updater")
        .set("Accept", "application/vnd.github.v3+json")
        .timeout(timeout);

    if let Ok(token) = std::env::var("GITHUB_TOKEN").or_else(|_| std::env::var("GH_TOKEN")) {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            req = req.set("Authorization", &format!("Bearer {}", trimmed));
        }
    }

    if let Some(etag) = prev_cache.as_ref().and_then(|c| c.etag.as_deref()) {
        req = req.set("If-None-Match", etag);
    }

    let resp = req.call().ok()?;
    if resp.status() == 304 {
        let prev = prev_cache?;
        touch_cache_value(prev.raw);
        return Some(prev.info);
    }
    if resp.status() != 200 {
        return None;
    }

    let etag = resp
        .header("ETag")
        .or_else(|| resp.header("etag"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let body = resp.into_string().ok()?;
    let payload: Value = serde_json::from_str(&body).ok()?;
    let tag = payload.get("tag_name")?.as_str()?;
    let installer_url = payload
        .get("assets")
        .and_then(Value::as_array)
        .and_then(|assets| {
            assets.iter().find(|a| {
                a.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.eq_ignore_ascii_case("instalador_yaguarete.exe"))
            })
        })
        .and_then(|a| a.get("browser_download_url")?.as_str())
        .unwrap_or("")
        .to_string();
    let info = ReleaseInfo {
        latest_version: tag.trim_start_matches(['v', 'V']).to_string(),
        html_url: payload
            .get("html_url")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| format!("https://github.com/{GITHUB_REPO}/releases/latest")),
        installer_url,
    };
    write_cache(&info, etag.as_deref());
    Some(info)
}

pub fn check_version_status(current: &str, force_online: bool, timeout: Duration) -> VersionStatus {
    if network_disabled() {
        if !force_online {
            if let Some(c) = read_cache() {
                return if is_newer(&c.latest_version, current) {
                    VersionStatus::UpdateAvailable(c)
                } else {
                    VersionStatus::UpToDate
                };
            }
        }
        return VersionStatus::NetworkError;
    }

    let info = if force_online {
        fetch_latest_release(timeout)
    } else {
        match read_cache() {
            // Caché fresca (< 12h): usar directamente sin conexión de red ni reescritura en disco,
            // incluso cuando latest_version == current (ya actualizado).
            Some(c) => Some(c),
            None => fetch_latest_release(timeout),
        }
    };
    match info {
        None => VersionStatus::NetworkError,
        Some(i) if is_newer(&i.latest_version, current) => VersionStatus::UpdateAvailable(i),
        Some(_) => VersionStatus::UpToDate,
    }
}

pub fn print_update_notice(info: &ReleaseInfo, current: &str) {
    eprintln!(
        "\n\x1b[33m[AVISO] Hay una nueva versión de YAGUARETÉ disponible: \x1b[1m{current}\x1b[0m\x1b[33m -> \x1b[1;32m{}\x1b[0m",
        info.latest_version
    );
    eprintln!("\x1b[33mPara actualizar automáticamente, ejecuta: \x1b[1;37myaguarete update\x1b[0m");
    eprintln!("\x1b[90mO visita: {}\x1b[0m\n", info.html_url);
}

fn background_check_disabled() -> bool {
    network_disabled()
        || std::env::var("YAGUARETE_HIDE_BANNER").ok().as_deref() == Some("1")
        || std::env::var("CI").ok().as_deref() == Some("true")
        || std::env::var_os("GITHUB_ACTIONS").is_some()
}

/// Comprobación no bloqueante en segundo plano (estilo pip).
pub struct BackgroundCheck {
    handle: Option<JoinHandle<Option<ReleaseInfo>>>,
    cached_notice: Option<ReleaseInfo>,
    current: String,
}

impl BackgroundCheck {
    pub fn start(current: &str) -> Self {
        let cur = current.to_string();
        if background_check_disabled() {
            return Self {
                handle: None,
                cached_notice: None,
                current: cur,
            };
        }

        // Si la caché está fresca (< 12h), resolvemos al instante sin crear hilo del sistema ni abrir sockets.
        if let Some(cached) = read_cache() {
            let cached_notice = if is_newer(&cached.latest_version, &cur) {
                Some(cached)
            } else {
                None
            };
            return Self {
                handle: None,
                cached_notice,
                current: cur,
            };
        }

        let c = cur.clone();
        let handle = Some(std::thread::spawn(move || {
            match fetch_latest_release(Duration::from_secs(3)) {
                Some(i) if is_newer(&i.latest_version, &c) => Some(i),
                _ => None,
            }
        }));
        Self {
            handle,
            cached_notice: None,
            current: cur,
        }
    }

    /// Espera hasta `wait` y, si hay una versión nueva, muestra el aviso.
    pub fn finish(mut self, wait: Duration) {
        if let Some(info) = self.cached_notice.take() {
            print_update_notice(&info, &self.current);
            return;
        }
        let Some(handle) = self.handle.take() else { return };
        let deadline = std::time::Instant::now() + wait;
        while !handle.is_finished() {
            if std::time::Instant::now() >= deadline {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Ok(Some(info)) = handle.join() {
            print_update_notice(&info, &self.current);
        }
    }
}

/// `yaguarete update --check`: consulta siempre en línea. Devuelve código de salida.
pub fn run_check(current: &str) -> i32 {
    let no_color = std::env::var("NO_COLOR").is_ok() || std::env::var("YAGUARETE_NO_COLOR").is_ok();
    if no_color {
        println!("Comprobando versiones en GitHub ({current})...");
        match check_version_status(current, true, Duration::from_secs(5)) {
            VersionStatus::UpdateAvailable(i) => {
                println!(
                    "[ACTUALIZACIÓN DISPONIBLE] v{current} -> v{}\nEjecuta 'yaguarete update' o visita: {}",
                    i.latest_version, i.html_url
                );
                0
            }
            VersionStatus::UpToDate => {
                println!("[OK] YAGUARETÉ Rust Engine v{current} está al día.");
                0
            }
            VersionStatus::NetworkError => {
                eprintln!("[ERROR] No se pudo consultar GitHub Releases. Verifica tu conexión a internet.");
                1
            }
        }
    } else {
        println!("\x1b[90mComprobando versiones en GitHub ({current})...\x1b[0m");
        match check_version_status(current, true, Duration::from_secs(5)) {
            VersionStatus::UpdateAvailable(i) => {
                println!(
                    "\x1b[1;33m[ACTUALIZACIÓN DISPONIBLE]\x1b[0m \x1b[31mv{current}\x1b[0m -> \x1b[1;32mv{}\x1b[0m\n\x1b[36mEjecuta \x1b[1;37m'yaguarete update'\x1b[0m\x1b[36m o visita:\x1b[0m \x1b[4;34m{}\x1b[0m",
                    i.latest_version, i.html_url
                );
                0
            }
            VersionStatus::UpToDate => {
                println!("\x1b[1;32m[OK]\x1b[0m YAGUARETÉ Rust Engine \x1b[1;36mv{current}\x1b[0m está al día.");
                0
            }
            VersionStatus::NetworkError => {
                eprintln!("\x1b[1;31m[ERROR]\x1b[0m No se pudo consultar GitHub Releases. Verifica tu conexión a internet.");
                1
            }
        }
    }
}

/// `yaguarete update`: descarga y lanza el instalador oficial del último release.
pub fn run_update(current: &str) -> i32 {
    let no_color = std::env::var("NO_COLOR").is_ok() || std::env::var("YAGUARETE_NO_COLOR").is_ok();
    if no_color {
        println!("Versión actual instalada: v{current}\nComprobando últimas versiones en GitHub Releases...");
    } else {
        println!("\x1b[36mVersión actual instalada:\x1b[0m \x1b[1;37mv{current}\x1b[0m\n\x1b[90mComprobando últimas versiones en GitHub Releases...\x1b[0m");
    }
    let info = match check_version_status(current, true, Duration::from_secs(5)) {
        VersionStatus::NetworkError => {
            if no_color {
                eprintln!("[ERROR] No se pudo conectar con GitHub Releases. Verifica tu conexión a internet.");
            } else {
                eprintln!("\x1b[1;31m[ERROR]\x1b[0m No se pudo conectar con GitHub Releases. Verifica tu conexión a internet.");
            }
            return 1;
        }
        VersionStatus::UpToDate => {
            if no_color {
                println!("[OK] ¡Ya tienes la versión más reciente de YAGUARETÉ (v{current})!");
            } else {
                println!("\x1b[1;32m[OK]\x1b[0m ¡Ya tienes la versión más reciente de YAGUARETÉ (\x1b[1;36mv{current}\x1b[0m)!");
            }
            return 0;
        }
        VersionStatus::UpdateAvailable(i) => i,
    };
    if no_color {
        println!("[ACTUALIZACIÓN DISPONIBLE]: v{current} -> v{}", info.latest_version);
    } else {
        println!(
            "\x1b[1;33m[ACTUALIZACIÓN DISPONIBLE]:\x1b[0m \x1b[31mv{current}\x1b[0m -> \x1b[1;32mv{}\x1b[0m",
            info.latest_version
        );
    }
    if info.installer_url.is_empty() {
        if no_color {
            eprintln!(
                "[ERROR] El release v{} no incluye 'Instalador_Yaguarete.exe'. Descárgalo manualmente: {}",
                info.latest_version, info.html_url
            );
        } else {
            eprintln!(
                "\x1b[1;31m[ERROR]\x1b[0m El release \x1b[1mv{}\x1b[0m no incluye 'Instalador_Yaguarete.exe'. Descárgalo manualmente: \x1b[4;34m{}\x1b[0m",
                info.latest_version, info.html_url
            );
        }
        return 1;
    }
    let dir = std::env::temp_dir().join(format!("yaguarete_update_{}", std::process::id()));
    let path = dir.join("Instalador_Yaguarete.exe");
    if no_color {
        println!("Descargando instalador desde {} ...", info.installer_url);
    } else {
        println!("\x1b[36mDescargando instalador desde\x1b[0m \x1b[4;34m{}\x1b[0m \x1b[36m...\x1b[0m", info.installer_url);
    }
    let result = (|| -> Result<(), String> {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let resp = ureq::get(&info.installer_url)
            .set("User-Agent", "Yaguarete-Lang-Updater")
            .timeout(Duration::from_secs(300))
            .call()
            .map_err(|e| e.to_string())?;
        let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
        std::io::copy(&mut resp.into_reader(), &mut file).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(e) = result {
        if no_color {
            eprintln!("[ERROR] Falló la descarga del instalador: {e}");
        } else {
            eprintln!("\x1b[1;31m[ERROR]\x1b[0m Falló la descarga del instalador: {e}");
        }
        return 1;
    }
    match std::process::Command::new(&path).spawn() {
        Ok(_) => {
            if no_color {
                println!("[ÉXITO] Asistente de instalación iniciado. Sigue las instrucciones en pantalla.");
            } else {
                println!("\x1b[1;32m[ÉXITO]\x1b[0m Asistente de instalación iniciado. Sigue las instrucciones en pantalla.");
            }
            0
        }
        Err(e) => {
            if no_color {
                eprintln!("[ERROR] No se pudo ejecutar el instalador: {e}\nEjecútalo manualmente: {}", path.display());
            } else {
                eprintln!("\x1b[1;31m[ERROR]\x1b[0m No se pudo ejecutar el instalador: {e}\nEjecútalo manualmente: \x1b[4;34m{}\x1b[0m", path.display());
            }
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn compara_versiones() {
        assert!(is_newer("2.0.1", "2.0.0"));
        assert!(is_newer("v2.1", "2.0.9"));
        assert!(!is_newer("2.0.0", "2.0.0"));
        assert!(!is_newer("2.0", "2.0.0"));
        assert!(!is_newer("1.9.9", "2.0.0"));
    }

    #[test]
    fn green_cache_ttl_y_sin_red_cuando_actualizado() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(CACHE_TTL_SECS, 43200.0);

        let tmp = std::env::temp_dir().join(format!("yag_green_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let vars = [
            "LOCALAPPDATA",
            "YAGUARETE_NO_UPDATE_CHECK",
            "YAGUARETE_ECO_OFFLINE",
            "YAGUARETE_HIDE_BANNER",
            "CI",
            "GITHUB_ACTIONS",
        ];
        let saved: Vec<(&str, Option<std::ffi::OsString>)> =
            vars.iter().map(|&k| (k, std::env::var_os(k))).collect();

        for &k in &vars[1..] {
            std::env::remove_var(k);
        }
        std::env::set_var("LOCALAPPDATA", &tmp);

        // 1. Caché retrocompatible (sin campo etag) con 2h de antigüedad (< 12h) y misma versión
        let path = ensure_cache_path().unwrap();
        let two_hours_ago = now_secs() - 7200.0;
        let legacy_json = json!({
            "latest_version": "0.2.1",
            "tag_name": "v0.2.1",
            "html_url": "https://github.com/caidevOficial/Yaguarete_Lang/releases/latest",
            "installer_url": "",
            "last_checked": two_hours_ago
        });
        let raw_before = serde_json::to_string_pretty(&legacy_json).unwrap();
        std::fs::write(&path, &raw_before).unwrap();

        let status = check_version_status("0.2.1", false, Duration::from_millis(50));
        assert!(matches!(status, VersionStatus::UpToDate));
        let raw_after = std::fs::read_to_string(&path).unwrap();
        assert_eq!(raw_before, raw_after);

        let bg = BackgroundCheck::start("0.2.1");
        assert!(bg.handle.is_none());
        assert!(bg.cached_notice.is_none());

        let bg_new = BackgroundCheck::start("0.2.0");
        assert!(bg_new.handle.is_none());
        assert!(bg_new.cached_notice.is_some());

        // 2. Escritura con ETag y lectura posterior
        let info = ReleaseInfo {
            latest_version: "0.2.1".to_string(),
            html_url: "https://example.com".to_string(),
            installer_url: String::new(),
        };
        write_cache(&info, Some("W/\"etag-123\""));
        let entry = read_cache_entry().unwrap();
        assert_eq!(entry.etag.as_deref(), Some("W/\"etag-123\""));

        // 3. Modo YAGUARETE_ECO_OFFLINE=1 con caché expirada (> 12h) omite acceso a red
        let expired_json = json!({
            "latest_version": "0.2.1",
            "last_checked": now_secs() - 50000.0,
            "etag": "W/\"etag-123\""
        });
        std::fs::write(&path, serde_json::to_string_pretty(&expired_json).unwrap()).unwrap();
        assert!(read_cache().is_none());

        std::env::set_var("YAGUARETE_ECO_OFFLINE", "1");
        assert!(fetch_latest_release(Duration::from_millis(50)).is_none());
        assert!(matches!(
            check_version_status("0.2.1", false, Duration::from_millis(50)),
            VersionStatus::NetworkError
        ));
        let bg_eco = BackgroundCheck::start("0.2.1");
        assert!(bg_eco.handle.is_none());

        for (k, v) in saved {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
