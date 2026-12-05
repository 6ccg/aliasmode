//! Browser chooser preferences are native app data, independent of the sidecar's port.
use crate::credentials::{authorize, CredentialOrigin};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager, State, WebviewWindow};

const MAX_ITEMS: usize = 200;
const MAX_PATH_BYTES: usize = 4096;

#[derive(Default, Deserialize, Serialize)]
pub struct RoutingPreferences {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    order: Vec<String>,
    #[serde(default)]
    added: Vec<String>,
    #[serde(default)]
    profiles: Vec<String>,
}

fn default_version() -> u32 {
    1
}

#[derive(Deserialize)]
pub struct RoutingPreferencesPatch {
    order: Option<Vec<String>>,
    added: Option<Vec<String>>,
    profiles: Option<Vec<String>>,
}

static SAVE_LOCK: Mutex<()> = Mutex::new(());

fn valid_browser_path(value: &str) -> bool {
    let path = Path::new(value);
    !value.is_empty()
        && value.len() <= MAX_PATH_BYTES
        && !value.chars().any(char::is_control)
        && path.is_absolute()
        && path.extension().is_some_and(|ext| {
            ext.eq_ignore_ascii_case(if cfg!(windows) { "exe" } else { "app" })
        })
        && !path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
}

fn sanitize_paths(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    items
        .into_iter()
        .filter(|item| valid_browser_path(item) && seen.insert(item.clone()))
        .take(MAX_ITEMS)
        .collect()
}

fn sanitize_ids(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    items
        .into_iter()
        .filter(|id| !id.is_empty() && id.len() <= 128 && seen.insert(id.clone()))
        .take(MAX_ITEMS)
        .collect()
}

fn read_preferences(path: &Path) -> RoutingPreferences {
    let Some(saved) = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RoutingPreferences>(&bytes).ok())
    else {
        return RoutingPreferences {
            version: 1,
            ..Default::default()
        };
    };
    RoutingPreferences {
        version: 1,
        order: sanitize_paths(saved.order),
        added: sanitize_paths(saved.added),
        profiles: sanitize_ids(saved.profiles),
    }
}

fn update_preferences(
    path: &Path,
    patch: RoutingPreferencesPatch,
) -> Result<RoutingPreferences, String> {
    let _lock = SAVE_LOCK
        .lock()
        .map_err(|_| "Browser preferences unavailable")?;
    let mut saved = read_preferences(path);
    if let Some(order) = patch.order {
        saved.order = sanitize_paths(order);
    }
    if let Some(added) = patch.added {
        saved.added = sanitize_paths(added);
    }
    if let Some(profiles) = patch.profiles {
        saved.profiles = sanitize_ids(profiles);
    }
    let directory = path
        .parent()
        .ok_or("Browser order location is unavailable")?;
    fs::create_dir_all(directory).map_err(|_| "Could not create browser preferences directory")?;
    let bytes = serde_json::to_vec(&saved).map_err(|_| "Could not encode browser order")?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, &bytes).map_err(|_| "Could not save browser order")?;
    if let Err(err) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("Could not replace browser order: {err}"));
    }
    Ok(saved)
}

fn preferences_path(window: &WebviewWindow) -> Result<PathBuf, String> {
    window
        .app_handle()
        .path()
        .app_data_dir()
        .map(|directory| directory.join("browser-order.json"))
        .map_err(|_| "Browser preferences location is unavailable".into())
}

#[tauri::command]
pub fn browser_preferences(
    window: WebviewWindow,
    origin: State<'_, CredentialOrigin>,
) -> Result<RoutingPreferences, String> {
    authorize(&window, &origin)?;
    if !cfg!(any(target_os = "macos", windows)) {
        return Err("Browser routing is available on macOS and Windows".into());
    }
    Ok(read_preferences(&preferences_path(&window)?))
}

#[tauri::command]
pub fn save_routing_preferences(
    window: WebviewWindow,
    origin: State<'_, CredentialOrigin>,
    patch: RoutingPreferencesPatch,
) -> Result<RoutingPreferences, String> {
    authorize(&window, &origin)?;
    if !cfg!(any(target_os = "macos", windows)) {
        return Err("Browser routing is available on macOS and Windows".into());
    }
    let saved = update_preferences(&preferences_path(&window)?, patch)?;
    let _ = window.app_handle().emit("browser-preferences-changed", ());
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app_path(name: &str) -> String {
        std::env::temp_dir()
            .join(format!(
                "{name}.{}",
                if cfg!(windows) { "exe" } else { "app" }
            ))
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn merges_preferences_recovers_from_corrupt_files_and_filters_invalid_paths() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("browser-order.json");
        assert!(read_preferences(&path).order.is_empty());

        fs::write(&path, b"{not valid json").unwrap();
        update_preferences(
            &path,
            RoutingPreferencesPatch {
                order: Some(vec![app_path("B"), "relative.exe".into(), app_path("A"), app_path("B")]),
                added: Some(vec![app_path("B")]),
                profiles: Some(vec!["p2".into(), "p1".into(), "p2".into()]),
            },
        )
        .unwrap();

        update_preferences(
            &path,
            RoutingPreferencesPatch {
                order: Some(vec![app_path("A"), app_path("B")]),
                added: None,
                profiles: None,
            },
        )
        .unwrap();

        let saved = read_preferences(&path);
        assert_eq!(saved.order, vec![app_path("A"), app_path("B")]);
        assert_eq!(saved.added, vec![app_path("B")]);
        assert_eq!(saved.profiles, vec!["p2", "p1"]);
    }
}
