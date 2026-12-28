use std::sync::{Arc, Mutex};
use tauri::{ipc::Channel, State};
use zudo_pcb_desktop::Project;

#[derive(Default)]
struct Projects {
    serial: u32,
    current: Option<Arc<Project>>,
}

type Host = Mutex<Projects>;

fn project(state: &Host, id: u32) -> Result<Arc<Project>, &'static str> {
    let host = state.lock().map_err(|_| "Unavailable")?;
    host.current
        .clone()
        .filter(|_| host.serial == id)
        .ok_or("Project closed")
}

#[tauri::command]
async fn pick_project(
    state: State<'_, Host>,
    changed: Channel<()>,
) -> Result<Option<u32>, &'static str> {
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Choose folder containing drawing.json")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    register(&state, folder.path(), changed).map(Some)
}

fn register(
    state: &Host,
    path: &std::path::Path,
    changed: Channel<()>,
) -> Result<u32, &'static str> {
    let next = Project::open(path, move || {
        let _ = changed.send(());
    })?;
    let mut host = state.lock().map_err(|_| "Unavailable")?;
    host.serial = host
        .serial
        .checked_add(1)
        .ok_or("Restart to open more projects")?;
    host.current = Some(Arc::new(next));
    Ok(host.serial)
}

#[tauri::command]
async fn read_project(state: State<'_, Host>, id: u32) -> Result<(u64, String), &'static str> {
    project(&state, id)?.read()
}

#[tauri::command]
fn generation(state: State<'_, Host>, id: u32) -> Result<u64, &'static str> {
    Ok(project(&state, id)?.generation())
}

#[tauri::command]
fn close_project(state: State<'_, Host>, id: u32) {
    close(&state, id);
}

fn close(state: &Host, id: u32) {
    if let Ok(mut host) = state.lock() {
        if host.serial == id {
            host.current = None;
        }
    }
}

fn main() {
    tauri::Builder::default()
        .manage(Host::default())
        .invoke_handler(tauri::generate_handler![
            pick_project,
            read_project,
            generation,
            close_project
        ])
        .run(tauri::generate_context!())
        .expect("desktop runtime failed");
}

#[test]
fn channel_invalidates_and_a_late_close_cannot_revoke_a_new_project() {
    use std::{fs, sync::mpsc, time::Duration};
    let state = Host::default();
    let one = tempfile::tempdir().unwrap();
    let two = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let channel = Channel::new(move |body| {
        assert!(matches!(body, tauri::ipc::InvokeResponseBody::Json(ref text) if text == "null"));
        let _ = tx.send(());
        Ok(())
    });
    let id = register(&state, &one.path().canonicalize().unwrap(), channel).unwrap();
    fs::write(one.path().join("drawing.json"), "{}").unwrap();
    rx.recv_timeout(Duration::from_secs(5)).unwrap();
    fs::write(two.path().join("drawing.json"), "second").unwrap();
    let other = register(
        &state,
        &two.path().canonicalize().unwrap(),
        Channel::new(|_| Ok(())),
    )
    .unwrap();
    assert!(project(&state, id).is_err());
    close(&state, id);
    assert_eq!(project(&state, other).unwrap().read().unwrap().1, "second");
    close(&state, other);
    assert!(project(&state, other).is_err());
}
