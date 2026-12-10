//! The desktop window (Tauri v2 + WebView2). The hub server runs in this process; the window loads it over
//! 127.0.0.1, exactly like a browser would, so the UI in media/ needs no Tauri-specific code except the
//! window buttons in shell.js.
use crate::Args;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use t3studio::server::hub::BoxFut;
use t3studio::server::{start_hub, HubHandle, Hooks, Options};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

const SHELL: &str = if cfg!(target_os = "macos") { "mac" } else if cfg!(windows) { "win" } else { "linux" };

fn hooks(app: AppHandle) -> Hooks {
    let a1 = app.clone();
    let a2 = app.clone();
    let a3 = app;
    Hooks {
        pick_open: Some(Box::new(move || -> BoxFut<Option<PathBuf>> {
            let app = a1.clone();
            Box::pin(async move {
                let (tx, rx) = tokio::sync::oneshot::channel();
                let mut d = app.dialog().file().set_title("테마 파일 열기").add_filter("T3 테마", &["css"]);
                if let Some(w) = app.get_webview_window("main") {
                    d = d.set_parent(&w);
                }
                d.pick_file(move |f| {
                    let _ = tx.send(f.and_then(|f| f.into_path().ok()));
                });
                rx.await.ok().flatten()
            })
        })),
        reveal: Some(Box::new(move |f: PathBuf| -> BoxFut<Result<(), String>> {
            let app = a2.clone();
            Box::pin(async move { app.opener().reveal_item_in_dir(&f).map_err(|e| e.to_string()) })
        })),
        trash: Some(Box::new(|f: PathBuf| -> BoxFut<Result<(), String>> {
            Box::pin(async move {
                tokio::task::spawn_blocking(move || trash::delete(&f).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
            })
        })),
        open_path: Some(Box::new(move |d: PathBuf| -> BoxFut<Result<(), String>> {
            let app = a3.clone();
            Box::pin(async move { app.opener().open_path(d.to_string_lossy(), None::<&str>).map_err(|e| e.to_string()) })
        })),
    }
}

/// WebView2 settings Electron had by default: no pinch zoom, no browser context menu, no status bar,
/// every permission request refused; `app-region: drag` in CSS moves the window (and double-click maximizes).
#[cfg(windows)]
fn tune_webview(w: &tauri::WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::Interface;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        if let Ok(s) = core.Settings() {
            let _ = s.SetIsZoomControlEnabled(false);
            let _ = s.SetIsStatusBarEnabled(false);
            let _ = s.SetAreDefaultContextMenusEnabled(false);
            if let Ok(s5) = s.cast::<ICoreWebView2Settings5>() {
                let _ = s5.SetIsPinchZoomEnabled(false);
            }
            if let Ok(s9) = s.cast::<ICoreWebView2Settings9>() {
                let _ = s9.SetIsNonClientRegionSupportEnabled(true);
            }
        }
        let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg(not(windows))]
fn tune_webview(_w: &tauri::WebviewWindow) {}

fn open_files_in_tabs(app: &AppHandle, files: &[PathBuf]) {
    let Some(w) = app.get_webview_window("main") else { return };
    if w.is_minimized().unwrap_or(false) {
        let _ = w.unminimize();
    }
    let _ = w.set_focus();
    for f in files {
        let arg = serde_json::to_string(&f.to_string_lossy()).unwrap_or_default();
        let _ = w.eval(format!("window.__shell && window.__shell.openFile({})", arg));
    }
}

pub fn run(a: Args) {
    // one window: opening another .t3theme.css (Explorer, command line) adds a tab to the running app
    // (not with custom folders: that's a separate test/dev session)
    let single = a.themes_dir.is_none() && a.work_dir.is_none();
    let hub_slot: Arc<Mutex<Option<HubHandle>>> = Arc::new(Mutex::new(None));
    let slot = hub_slot.clone();

    let mut builder = tauri::Builder::default();
    if single {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = crate::theme_files(&argv.into_iter().skip(1).collect::<Vec<_>>(), std::path::Path::new(&cwd));
            open_files_in_tabs(app, &files);
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_snap_layout::init().button_id("win-max").build())
        .setup(move |app| {
            let handle = app.handle().clone();
            let started = tauri::async_runtime::block_on(start_hub(Options {
                themes_dir: a.themes_dir,
                work_dir: a.work_dir,
                state_file: a.state_file,
                cli: a.cli,
                port: a.port,
                shell: Some(SHELL.into()),
                open_on_start: a.files,
                hooks: hooks(handle.clone()),
                log: Arc::new(|l: &str| println!("{}", l)),
            }));
            let hub = match started {
                Ok(h) => h,
                Err(e) => {
                    handle.dialog().message(format!("시작하지 못했어요.\n{}", e)).title("T3 Theme Studio").kind(MessageDialogKind::Error).blocking_show();
                    std::process::exit(1);
                }
            };
            println!("\nT3 Theme Studio\n  테마 폴더: {}\n  내 테마 폴더: {}\n", hub.themes_dir.display(), hub.work_dir.display());
            let origin = format!("http://127.0.0.1:{}", hub.port);
            let url: tauri::Url = hub.url.parse().expect("hub url");
            *slot.lock().unwrap() = Some(hub);

            let nav_app = handle.clone();
            let nav_origin = origin.clone();
            let new_app = handle.clone();
            let no_focus = a.no_focus;
            let mut wb = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("T3 Theme Studio")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 600.0)
                .decorations(false)
                .background_color(tauri::window::Color(0x18, 0x18, 0x18, 0xff))
                .devtools(true)
                // HTML drag-and-drop (the designer's asset drop) instead of Tauri's own file-drop events
                .disable_drag_drop_handler()
                // stay on the local designer; https links go to the system browser, anything else nowhere
                .on_navigation(move |u| {
                    let o = format!("{}://{}", u.scheme(), u.authority());
                    if o == nav_origin || u.scheme() == "about" || u.scheme() == "data" {
                        return true;
                    }
                    if u.scheme() == "https" {
                        let _ = nav_app.opener().open_url(u.as_str(), None::<&str>);
                    }
                    false
                })
                .on_new_window(move |u, _| {
                    if u.scheme() == "https" {
                        let _ = new_app.opener().open_url(u.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                });
            wb = if no_focus { wb.focused(false).visible(true).skip_taskbar(true).position(-3000.0, 0.0) } else { wb.visible(false) };
            let w = wb
                .on_page_load(move |w, p| {
                    if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) && !no_focus && !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                })
                .build()?;
            tune_webview(&w);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("tauri");
    app.run(move |_app, e| {
        if let tauri::RunEvent::Exit = e {
            if let Some(h) = hub_slot.lock().unwrap().take() {
                h.close();
            }
        }
    });
}
