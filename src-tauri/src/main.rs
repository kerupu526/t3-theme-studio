// T3 Theme Studio.
//   t3-theme-studio [theme.t3theme.css ...] [--themes-dir DIR] [--work-dir DIR] [--state-file F] [--port N] [--cli PATH] [--browser] [--no-open]
// Opens the desktop window; with --browser (or a build without the `app` feature) it only runs the local
// server and opens the system browser (--no-open: just print the address — tests).
#![cfg_attr(all(not(debug_assertions), feature = "app"), windows_subsystem = "windows")]

#[cfg(feature = "app")]
mod app;

use std::path::PathBuf;
use std::sync::Arc;
use t3studio::server::{start_hub, Hooks, Options};

pub struct Args {
    pub themes_dir: Option<PathBuf>,
    pub work_dir: Option<PathBuf>,
    pub state_file: Option<PathBuf>,
    pub cli: Option<PathBuf>,
    pub port: u16,
    pub browser: bool,
    pub no_open: bool,
    /// test runs: show the window without taking focus
    pub no_focus: bool,
    pub files: Vec<PathBuf>,
}

pub fn theme_files(list: &[String], cwd: &std::path::Path) -> Vec<PathBuf> {
    list.iter()
        .filter(|a| !a.starts_with("--") && a.to_lowercase().ends_with(".t3theme.css"))
        .map(|a| t3studio::server::hub::resolve(&cwd.join(a)))
        .collect()
}

pub fn parse_args(raw: Vec<String>) -> Args {
    let mut argv = raw;
    let mut opt = |name: &str| -> Option<String> {
        let i = argv.iter().position(|a| a == name)?;
        let v = argv.get(i + 1).cloned();
        argv.drain(i..(i + 2).min(argv.len()));
        v
    };
    let themes_dir = opt("--themes-dir").map(PathBuf::from);
    let work_dir = opt("--work-dir").map(PathBuf::from);
    let state_file = opt("--state-file").map(PathBuf::from);
    let cli = opt("--cli").map(PathBuf::from);
    let port = opt("--port").and_then(|p| p.parse().ok()).unwrap_or(0);
    let mut flag = |name: &str| match argv.iter().position(|a| a == name) {
        Some(i) => {
            argv.remove(i);
            true
        }
        None => false,
    };
    let browser = flag("--browser");
    let no_open = flag("--no-open");
    let no_focus = flag("--no-focus");
    let cwd = std::env::current_dir().unwrap_or_default();
    let files = theme_files(&argv, &cwd);
    Args { themes_dir, work_dir, state_file, cli, port, browser, no_open, no_focus, files }
}

fn run_browser(a: Args) {
    #[cfg(all(windows, feature = "app"))]
    unsafe {
        // a GUI-subsystem exe: print to the terminal that started us
        let _ = windows::Win32::System::Console::AttachConsole(windows::Win32::System::Console::ATTACH_PARENT_PROCESS);
    }
    // files given on the command line open as tabs; must exist (new themes are made from the home screen)
    for f in &a.files {
        if !f.exists() {
            eprintln!("파일이 없습니다: {}", f.display());
            std::process::exit(1);
        }
    }
    let rt = tokio::runtime::Runtime::new().expect("tokio");
    rt.block_on(async move {
        let hub = start_hub(Options {
            themes_dir: a.themes_dir,
            work_dir: a.work_dir,
            state_file: a.state_file,
            cli: a.cli,
            port: a.port,
            shell: None,
            open_on_start: a.files,
            hooks: Hooks::default(),
            log: Arc::new(|l: &str| println!("{}", l)),
        })
        .await;
        let hub = match hub {
            Ok(h) => h,
            Err(e) => {
                eprintln!("{}", e);
                std::process::exit(1);
            }
        };
        println!("\nT3 Theme Studio");
        println!("  테마 폴더:    {}", hub.themes_dir.display());
        println!("  내 테마 폴더: {}", hub.work_dir.display());
        println!("  주소:         {}", hub.url);
        println!("  종료: Ctrl+C\n");
        if !a.no_open {
            open_browser(&hub.url);
        }
        let _ = tokio::signal::ctrl_c().await;
        hub.close();
    });
}

fn open_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd").args(["/C", "start", "", url]).creation_flags(0x0800_0000).spawn();
    }
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

fn main() {
    let a = parse_args(std::env::args().skip(1).collect());
    #[cfg(feature = "app")]
    if !a.browser && !a.no_open {
        app::run(a);
        return;
    }
    run_browser(a);
}
