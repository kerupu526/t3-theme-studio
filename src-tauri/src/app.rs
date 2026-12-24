//! The desktop window (Tauri v2 + WebView2). The hub server runs in this process; the window loads it over
//! 127.0.0.1, exactly like a browser would, so the UI in media/ needs no Tauri-specific code except the
//! window buttons in shell.js.
use crate::Args;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use t3studio::server::hub::BoxFut;
use t3studio::server::{start_hub, HubHandle, Hooks, Options};
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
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

static PANELS: AtomicUsize = AtomicUsize::new(0);

/// A designer tab (code, problems) popped out into a window of its own. It's the page's own `window.open`,
/// so the new webview shares the main one's WebView2 environment (and its BroadcastChannel), and gets a
/// normal title bar.
fn panel_window(app: &AppHandle, origin: &str, url: &tauri::Url, features: NewWindowFeatures, no_focus: bool) -> Option<WebviewWindow> {
    let label = format!("panel-{}", PANELS.fetch_add(1, Ordering::Relaxed));
    let nav_app = app.clone();
    let nav_origin = origin.to_string();
    let new_app = app.clone();
    // where to put it comes in the URL (?at=x,y, screen CSS px), not as window.open's left/top: WebView2 hands
    // those over unsigned, and a negative one (a monitor left of the main one) overflows in tao
    let at = url.query_pairs().find(|(k, _)| k == "at").and_then(|(_, v)| {
        let (x, y) = v.split_once(",")?;
        Some(tauri::LogicalPosition::new(x.parse::<f64>().ok()?, y.parse::<f64>().ok()?))
    });
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().ok()?))
        .window_features(features)
        .title("T3 Theme Studio")
        .min_inner_size(360.0, 240.0)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x2c, 0x2c, 0x2c, 0xff))
        .devtools(true)
        .disable_drag_drop_handler()
        .on_document_title_changed(|w, t| {
            let _ = w.set_title(&t);
        })
        .on_navigation(move |u| {
            let o = format!("{}://{}", u.scheme(), u.authority());
            if o == nav_origin || u.scheme() == "about" {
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
    // built hidden and unfocused, placed, then shown. This runs inside WebView2's NewWindowRequested: a window
    // that takes focus while it's being made comes up empty (its webview never attaches), so focus comes later
    b = b.visible(false).focused(false);
    if no_focus {
        b = b.skip_taskbar(true);
    }
    let w = b.build().ok()?;
    if no_focus {
        let _ = w.set_position(tauri::LogicalPosition::new(-3000.0, 100.0));
    } else if let Some(p) = at {
        let _ = w.set_position(p);
    }
    let _ = w.show();
    if !no_focus {
        let wf = w.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let _ = wf.set_focus();
        });
    }
    tune_webview(&w);
    // The editor destroys the window only after saving. A timeout cannot distinguish
    // a slow write from a failed one. Before initialization there are no edits.
    let w2 = w.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = w2.eval("if (window.__t3panelClose) window.__t3panelClose(); else window.__TAURI__.window.getCurrentWindow().destroy()");
        }
    });
    Some(w)
}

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
    #[cfg(windows)]
    {
        builder = builder.plugin(tauri_plugin_snap_layout::init().button_id("win-max").build());
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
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
                    handle.dialog().message(format!("시작하지 못했습니다.\n{}", e)).title("T3 Theme Studio").kind(MessageDialogKind::Error).blocking_show();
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
            let new_origin = origin.clone();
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
                .on_new_window(move |u, features| {
                    let o = format!("{}://{}", u.scheme(), u.authority());
                    // a designer tab popped out into its own window (window.open from the designer)
                    if o == new_origin && u.query_pairs().any(|(k, _)| k == "panel") {
                        if let Some(w) = panel_window(&new_app, &new_origin, &u, features, no_focus) {
                            return NewWindowResponse::Create { window: w };
                        }
                        return NewWindowResponse::Deny;
                    }
                    if u.scheme() == "https" {
                        let _ = new_app.opener().open_url(u.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                });
            // macOS keeps its traffic lights over the tab strip (shell.css leaves room for them); elsewhere the
            // page draws its own window buttons
            #[cfg(target_os = "macos")]
            {
                wb = wb.decorations(true).title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            }
            // tests: off screen and never focused. The builder's position isn't applied here, so the window starts
            // hidden, is moved, then shown without activation (tao keeps "don't focus" for later shows)
            wb = if no_focus { wb.focused(false).visible(false).skip_taskbar(true) } else { wb.visible(false) };
            let w = wb
                .on_page_load(move |w, p| {
                    if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) && !no_focus && !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                })
                .build()?;
            if no_focus {
                let _ = w.set_position(tauri::LogicalPosition::new(-3000.0, 0.0));
                let _ = w.show();
            }
            tune_webview(&w);
            // The page saves every tab and then destroys the window (closeApp in shell.js).
            // panel windows belong to the main one: they go when it goes
            let close_app = handle.clone();
            let w2 = w.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = w2.eval("if (window.__t3shellClose) window.__t3shellClose(); else window.__TAURI__.window.getCurrentWindow().destroy()");
                }
                if let tauri::WindowEvent::Destroyed = e {
                    for (label, pw) in close_app.webview_windows() {
                        if label != "main" {
                            let _ = pw.destroy();
                        }
                    }
                }
            });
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
