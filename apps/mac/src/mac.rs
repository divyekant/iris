//! The macOS part of the app: the window, the menu bar icon and the notices
//! (`docs/specs/2026-11-17-mac-app.md`, shape A).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Instant;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{ns_string, NSBundle, NSDictionary, NSError, NSString, NSUserDefaults};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationContent, UNNotificationPresentationOptions, UNNotificationRequest,
    UNNotificationResponse, UNNotificationSettings, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{
    ActivationPolicy, AppHandle, LogicalPosition, Manager, RunEvent, TitleBarStyle, Url,
    WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use crate::engine;

const MAIN: &str = "main";
const TRAY: &str = "iris";
/// The bundle ID of the app (`tauri.conf.json`).
const ID: &str = "io.github.divyekant.iris.app";
/// The address of the "Start Iris" button of the local page. The app stops
/// the navigation and starts the engine: the page needs no Tauri command.
const START: &str = "start.iris.invalid";

const TRAY_ICON: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_DOT: &[u8] = include_bytes!("../icons/tray-dot.png");

/// Runs before each page: the client adds room for the window buttons in
/// its top bar (`client/src/ui/App.svelte`).
const INIT: &str = r#"document.documentElement.dataset.shell = "mac";"#;

struct Shell {
    home: PathBuf,
    /// The data folder of the app setting `data`, if it is set (issue #541).
    data: Option<PathBuf>,
    /// The engine socket.
    socket: PathBuf,
    /// The route to open after the next page load.
    route: Mutex<Option<String>>,
    /// The origin of the engine of the last sign-in address, for example
    /// `http://127.0.0.1:4800`. Only this origin loads in the window.
    origin: Mutex<Option<String>>,
    /// True while the window shows a loaded page of the engine.
    loaded: AtomicBool,
    /// The menu item with the count of notices.
    count: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// The last count that the menu bar shows. `u64::MAX` before the first.
    open: AtomicU64,
}

pub fn run() {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let data = data_setting();
    let socket = engine::socket(&home, data.as_deref());
    let app = tauri::Builder::default()
        .manage(Shell {
            home,
            data,
            socket,
            route: Mutex::new(None),
            origin: Mutex::new(None),
            loaded: AtomicBool::new(false),
            count: Mutex::new(None),
            open: AtomicU64::new(u64::MAX),
        })
        .setup(|app| {
            // Before the launch ends: a click on an earlier notice can start
            // the app, and macOS then gives the click at the end of the launch.
            let native = take_clicks(app.handle());
            let open = MenuItem::with_id(app, "open", "Open Iris", true, None::<&str>)?;
            let count = MenuItem::with_id(app, "notices", "No notices", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Iris", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open, &count, &sep, &quit])?;
            *app.state::<Shell>().count.lock().unwrap() = Some(count);
            TrayIconBuilder::with_id(TRAY)
                .icon(Image::from_bytes(TRAY_ICON)?)
                .icon_as_template(true)
                .tooltip("Iris")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "open" => show(app, None),
                    "notices" => show(app, Some("#/brief".into())),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        show(tray.app_handle(), None);
                    }
                })
                .build(app)?;
            show(app.handle(), None);
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("notices".into())
                .spawn(move || notices(handle, native))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the Iris app could not start");
    app.run(|app, event| match event {
        // The window closed: stay in the menu bar. "Quit Iris" gives a code.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        // The web view ended with the window: leave the Dock too.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } if label == MAIN => {
            let _ = app.set_activation_policy(ActivationPolicy::Accessory);
        }
        RunEvent::Reopen { .. } => show(app, None),
        _ => {}
    });
}

/// Open the window, or bring it to the front. With a route, show that view.
fn show(app: &AppHandle, route: Option<String>) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let shell = app.state::<Shell>();
        match route {
            Some(r) if shell.loaded.load(Ordering::Relaxed) => {
                let _ = w.eval(format!("location.hash = {}", serde_json::Value::from(r)));
            }
            // The page load handler opens the route.
            Some(r) => *shell.route.lock().unwrap() = Some(r),
            None => {}
        }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let shell = app.state::<Shell>();
    shell.loaded.store(false, Ordering::Relaxed);
    *shell.route.lock().unwrap() = route;
    let _ = app.set_activation_policy(ActivationPolicy::Regular);
    let handle = app.clone();
    let built = WebviewWindowBuilder::new(app, MAIN, address(&shell))
        .title("Iris")
        .inner_size(1100.0, 760.0)
        .min_inner_size(420.0, 480.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        // y 34: the centre of the buttons meets the centre of the view text.
        .traffic_light_position(LogicalPosition::new(20.0, 34.0))
        .initialization_script(INIT)
        .on_navigation(move |url| navigate(&handle, url))
        .on_page_load(|w, p| {
            let engine = is_engine(&w.state::<Shell>(), p.url());
            let loaded = p.event() == PageLoadEvent::Finished && engine;
            w.state::<Shell>().loaded.store(loaded, Ordering::Relaxed);
            if loaded {
                let route = w.state::<Shell>().route.lock().unwrap().take();
                if let Some(r) = route {
                    let _ = w.eval(format!("location.hash = {}", serde_json::Value::from(r)));
                }
            }
        })
        .build();
    if let Ok(w) = built {
        let _ = w.set_focus();
    }
}

/// The page of the window: a new sign-in address of the engine, or the local
/// page when no engine answers.
fn address(shell: &Shell) -> WebviewUrl {
    let sign_in = engine::request(&shell.socket, "sign-in", serde_json::json!({}));
    let url = sign_in
        .ok()
        .and_then(|r| {
            r["url"]
                .as_str()
                .and_then(engine::checked_url)
                .map(str::to_owned)
        })
        .and_then(|u| Url::parse(&u).ok());
    // No origin while the window shows a local page.
    *shell.origin.lock().unwrap() = url.as_ref().map(|u| u.origin().ascii_serialization());
    match url {
        Some(u) => WebviewUrl::External(u),
        None if engine::program(&shell.home, |p| p.exists()).is_some() => {
            WebviewUrl::App("index.html".into())
        }
        None => WebviewUrl::App("missing.html".into()),
    }
}

/// True when `url` has the exact origin of the engine of the last sign-in.
fn is_engine(shell: &Shell, url: &Url) -> bool {
    shell.origin.lock().unwrap().as_deref() == Some(url.origin().ascii_serialization().as_str())
}

/// Allow the engine and the local pages in the window. "Start Iris" starts
/// the engine. Each other address, also another loopback port, opens in the
/// default browser.
fn navigate(app: &AppHandle, url: &Url) -> bool {
    if url.host_str() == Some(START) {
        // Only the button of the local page, never a link of the engine page.
        let from = app.get_webview_window(MAIN).and_then(|w| w.url().ok());
        if engine::start_allowed(from.as_ref().map_or("", |u| u.scheme()), url.as_str()) {
            start(app.clone());
        }
        return false;
    }
    let shell = app.state::<Shell>();
    if url.scheme() == "tauri" {
        return true;
    }
    if is_engine(&shell, url) {
        // The view of the old page at a new sign-in (issue #603).
        let view = url.query_pairs().find(|(k, _)| k == engine::VIEW_PARAM);
        if let Some(r) = view.and_then(|(_, v)| engine::kept_view(&v)) {
            *shell.route.lock().unwrap() = Some(r);
        }
        return true;
    }
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .status();
    }
    false
}

/// "Start Iris": `iris service install` (safe to repeat), then load the
/// client again.
fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let shell = app.state::<Shell>();
        if let Some(iris) = engine::program(&shell.home, |p| p.exists()) {
            let _ = engine::install(&iris, shell.data.as_deref()).status();
        }
        // The engine needs a moment to bind its socket.
        for _ in 0..20 {
            // Only the notice thread may call `app.notices`: a call with no
            // `after` starts the app, and its `last` must reach the cursor.
            if engine::listening(&shell.socket) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        let h = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = h.get_webview_window(MAIN) {
                if let WebviewUrl::External(u) = address(&h.state::<Shell>()) {
                    leave_local(&w, u);
                }
            }
        });
    });
}

/// The notice thread: ask the engine each [`engine::POLL`], give each new
/// notice to the delivery thread, and keep the menu bar dot current.
fn notices(app: AppHandle, native: bool) {
    let queue = engine::delivery(move || {
        let center = native.then(UNUserNotificationCenter::currentNotificationCenter);
        move |n| notify(n, center.as_deref())
    });
    let socket = app.state::<Shell>().socket.clone();
    let mut poll = engine::Poll::default();
    loop {
        let started = Instant::now();
        let page = engine::request(&socket, "app.notices", poll.args())
            .ok()
            .and_then(|r| poll.read(&r));
        if let Some(page) = page {
            // A new start of the engine, or an engine that answers while the
            // window shows "Iris is not running": sign the window in.
            let signed_in = app.state::<Shell>().origin.lock().unwrap().is_some();
            if engine::sign_in_needed(page.restarted, signed_in) {
                sign_in_again(&app);
            }
            menu_bar(&app, page.open);
            for n in page.notices {
                let _ = queue.send(n);
            }
            if page.more {
                continue;
            }
        }
        std::thread::sleep(engine::next_poll(started.elapsed()));
    }
}

/// The engine started again with a new web secret: load a new sign-in
/// address in the open window (issue #547). An engine page keeps its view:
/// it loads the address itself, with its hash in the query, after each
/// earlier script of the window, also the hash change of a notice click
/// (`engine::keep_view_script`, issue #603). `navigate` takes the view, and
/// the page load handler applies it. A local page has no view to keep.
fn sign_in_again(app: &AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = h.get_webview_window(MAIN) {
            let shell = h.state::<Shell>();
            let engine_page = w.url().is_ok_and(|u| is_engine(&shell, &u));
            if let WebviewUrl::External(u) = address(&shell) {
                let kept = engine_page && w.eval(engine::keep_view_script(u.as_str())).is_ok();
                if !kept {
                    leave_local(&w, u);
                }
            }
        }
    });
}

/// Load the engine page `to` in place of the local page. `location.replace`
/// keeps the local page out of the back list, so WebKit can end its web
/// content process (issue #598).
fn leave_local(w: &tauri::WebviewWindow, to: Url) {
    let js = serde_json::Value::from(to.as_str());
    if w.eval(format!("location.replace({js})")).is_err() {
        let _ = w.navigate(to);
    }
}

/// The dot on the menu bar icon and the count in the menu.
fn menu_bar(app: &AppHandle, open: u64) {
    let shell = app.state::<Shell>();
    if shell.open.swap(open, Ordering::Relaxed) == open {
        return;
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let icon = if open == 0 { TRAY_ICON } else { TRAY_DOT };
        let _ = Image::from_bytes(icon).map(|i| tray.set_icon(Some(i)));
        let _ = tray.set_icon_as_template(true);
    }
    let text = match open {
        0 => "No notices".to_string(),
        1 => "1 notice".to_string(),
        n => format!("{n} notices"),
    };
    // A named guard: a temporary in the tail would outlive `shell`.
    let count = shell.count.lock().unwrap();
    if let Some(item) = count.as_ref() {
        let _ = item.set_text(text);
    }
}

/// The data folder of the app setting `data` (issue #541). A Mac app gets no
/// environment of a shell, so the setting is in the preferences of the app:
/// `defaults write io.github.divyekant.iris.app data <folder>`.
fn data_setting() -> Option<PathBuf> {
    let v = NSUserDefaults::standardUserDefaults().stringForKey(ns_string!("data"))?;
    Some(PathBuf::from(v.to_string())).filter(|p| p.is_absolute())
}

define_class!(
    // SAFETY: NSObject has no subclass rules, and the class has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "IrisNoticeClicks"]
    #[ivars = AppHandle]
    struct Clicks;

    unsafe impl NSObjectProtocol for Clicks {}

    unsafe impl UNUserNotificationCenterDelegate for Clicks {
        /// A click on a notice opens its route in the window.
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let route = route(&response.notification().request().content());
            let app = self.ivars().clone();
            let h = app.clone();
            let _ = app.run_on_main_thread(move || show(&h, route));
            done.call(());
        }

        /// Show a notice also while the window of Iris is in front.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _center: &UNUserNotificationCenter,
            _notice: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((
                UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,
            ));
        }
    }
);

/// Take the click of each notice, and ask for the permission to show notices.
/// One delegate gets each click, so no thread waits for one (issue #590).
/// False when the program does not run from its app bundle: the notice center
/// then stops the process.
fn take_clicks(app: &AppHandle) -> bool {
    let id = NSBundle::mainBundle().bundleIdentifier();
    if id.is_none_or(|id| id.to_string() != ID) {
        return false;
    }
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let clicks = Clicks::alloc().set_ivars(app.clone());
    // SAFETY: `init` of NSObject.
    let clicks: Retained<Clicks> = unsafe { msg_send![super(clicks), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*clicks)));
    // The center holds its delegate weakly: keep it until the app ends.
    std::mem::forget(clicks);
    // The answer does not matter here: `turned_off` reads the setting.
    let asked = RcBlock::new(|_granted: Bool, _error: *mut NSError| {});
    center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &asked);
    true
}

/// Give one notice to macOS.
fn add(center: &UNUserNotificationCenter, n: &engine::Notice) -> engine::Added {
    let id = NSString::from_str(&n.id);
    let request =
        UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content(n), None);
    let (tx, rx) = mpsc::channel();
    let done = RcBlock::new(move |e: *mut NSError| {
        let _ = tx.send(e.is_null());
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
    engine::added(&rx, engine::SHOW_WAIT)
}

/// True when the person turned the notices of Iris off.
fn turned_off(center: &UNUserNotificationCenter) -> bool {
    let (tx, rx) = mpsc::channel();
    let read = RcBlock::new(move |s: std::ptr::NonNull<UNNotificationSettings>| {
        // SAFETY: the center gives a valid object for the call.
        let status = unsafe { s.as_ref() }.authorizationStatus();
        let _ = tx.send(status == UNAuthorizationStatus::Denied);
    });
    center.getNotificationSettingsWithCompletionHandler(&read);
    rx.recv_timeout(engine::SHOW_WAIT).unwrap_or(false)
}

/// The words of a notice, with its route in `userInfo`.
fn content(n: &engine::Notice) -> Retained<UNMutableNotificationContent> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&n.title));
    content.setBody(&NSString::from_str(&n.body));
    let info = NSDictionary::from_slices(&[ns_string!("route")], &[&*NSString::from_str(&n.route)]);
    // SAFETY: a dictionary of strings is a property list.
    unsafe { content.setUserInfo(info.cast_unchecked()) };
    content
}

/// The route that [`content`] wrote.
fn route(content: &UNNotificationContent) -> Option<String> {
    let route = content.userInfo().objectForKey(ns_string!("route"))?;
    Some(route.downcast::<NSString>().ok()?.to_string())
}

/// Show one notice through the notice center, and a click opens its route.
/// If the center refuses the app, the fixed `osascript` of the engine shows
/// the notice, with no click action.
fn notify(n: engine::Notice, center: Option<&UNUserNotificationCenter>) {
    engine::deliver(
        &n,
        |n| center.map_or(engine::Added::No, |c| add(c, n)),
        || center.is_some_and(turned_off),
        |script| {
            let _ = engine::run(script, engine::SHOW_WAIT);
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_finds_the_route_of_the_notice() {
        let n = engine::Notice {
            id: "n-1".into(),
            title: "T".into(),
            body: "B".into(),
            route: "#/mail/m-1".into(),
        };
        let c = content(&n);
        assert_eq!(route(&c), Some(n.route));
        assert_eq!(
            (c.title().to_string(), c.body().to_string()),
            (n.title, n.body)
        );
        assert_eq!(route(&UNMutableNotificationContent::new()), None);
    }
}
