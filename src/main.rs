#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod credentials;
mod desktop;
mod media;
mod readers;
mod site;
mod soundcloud;
mod updates;

use credentials::{ApiKeys, CredentialStore};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{borrow::Cow, path::PathBuf, sync::mpsc, thread};
use winit::{
    application::ApplicationHandler,
    dpi::LogicalSize,
    event::WindowEvent,
    event_loop::{ActiveEventLoop, EventLoop, EventLoopProxy},
    platform::windows::WindowAttributesExtWindows,
    raw_window_handle::{HasWindowHandle, RawWindowHandle},
    window::{Icon, Theme, Window, WindowId},
};
use wry::{
    NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows,
    http::{Request, Response},
};

const APP_URL: &str = "aftertone://localhost/";
const CSP: &str = concat!(
    "default-src 'none'; script-src 'self' https://w.soundcloud.com; ",
    "media-src blob: https://*.sndcdn.com https://sndcdn.com https://*.soundcloud.cloud; connect-src https://*.sndcdn.com https://sndcdn.com https://*.soundcloud.cloud; ",
    "font-src 'self'; style-src 'self'; img-src 'self' data: https://*.sndcdn.com; ",
    "frame-src https://w.soundcloud.com; base-uri 'none'; form-action 'none'; ",
    "frame-ancestors 'none'; object-src 'none'"
);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum AccountAction {
    PlaylistRead {
        urn: String,
    },
    PlaylistSave {
        urn: Option<String>,
        title: String,
        tracks: Vec<String>,
        original: Option<Vec<String>>,
        original_title: Option<String>,
        public: bool,
    },

    Artists {
        query: String,
    },
    ArtistReleases {
        urn: String,
        cursor: Option<String>,
    },
    ArtistTracks {
        urn: String,
        cursor: Option<String>,
    },
    Related {
        urn: String,
    },
    Playback {
        #[serde(default)]
        web: bool,
        url: String,
        urn: Option<String>,
    },
    Login,
    PollLogin,
    CancelLogin,
    Profile,
    Logout,
    Collection {
        kind: String,
        cursor: Option<String>,
    },
    Like {
        url: String,
        urn: Option<String>,
        liked: bool,
    },
}
#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
enum Command {
    #[serde(skip)]
    RetryRead {
        id: u32,
        epoch: u32,
        task: Box<Command>,
    },
    WindowMode {
        id: u32,
        mode: String,
        enabled: bool,
    },
    Updates {
        id: u32,
        open: bool,
        install: Option<String>,
    },
    Fullscreen {
        id: u32,
        enabled: bool,
    },
    Media {
        id: u32,
        title: String,
        artist: String,
        artwork: Option<String>,
        #[serde(default)]
        notify: bool,
        playing: bool,
        next: bool,
        previous: bool,
    },
    Site {
        id: u32,
        #[serde(flatten)]
        action: site::Action,
    },
    Account {
        id: u32,
        #[serde(flatten)]
        action: AccountAction,
    },
    Ready {
        id: u32,
    },
    Search {
        #[serde(default)]
        web: bool,
        id: u32,
        query: String,
    },
    Resolve {
        id: u32,
        url: String,
    },
    Open {
        id: u32,
        url: String,
    },
    ConfigureCredentials {
        id: u32,
    },
    RemoveCredentials {
        id: u32,
    },
    #[serde(skip)]
    SaveCredentials {
        id: u32,
        keys: ApiKeys,
    },
    #[serde(skip)]
    DeleteCredentials {
        id: u32,
    },
}

enum AppEvent {
    Activate,
    Exit,
    Desktop(Command),
    Transport(&'static str),
    Site(u32, site::Action),
    Reply(Value),
    ConfigureCredentials(u32),
    RemoveCredentials(u32),
}

fn app_origin(input: &str) -> bool {
    url::Url::parse(input).is_ok_and(|url| {
        (url.scheme() == "https" && url.host_str() == Some("aftertone.localhost")
            || url.scheme() == "aftertone" && url.host_str() == Some("localhost"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
    })
}

fn assets(request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let asset: Option<(&str, &[u8])> = match request.uri().path() {
        "/" => Some((
            "text/html; charset=utf-8",
            include_bytes!("../ui/index.html"),
        )),
        "/Onest.ttf" => Some(("font/ttf", include_bytes!("../ui/Onest.ttf"))),
        "/Inter.ttf" => Some(("font/ttf", include_bytes!("../ui/Inter.ttf"))),
        "/style.css" => Some(("text/css; charset=utf-8", include_bytes!("../ui/style.css"))),
        "/hls.js" => Some(("text/javascript", include_bytes!("../ui/hls.js"))),
        "/desktop.js" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../ui/desktop.js"),
        )),
        "/features.js" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../ui/features.js"),
        )),
        #[cfg(feature = "desktop-tests")]
        "/app.js" if std::env::var_os("AFTERTONE_TEST_PROFILE").is_some() => Some((
            "text/javascript; charset=utf-8",
            concat!(
                include_str!("../ui/app.js"),
                "\n;",
                include_str!("../tests/desktop.js")
            )
            .as_bytes(),
        )),
        "/app.js" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../ui/app.js"),
        )),
        _ => None,
    };
    let response = Response::builder()
        .header("Content-Security-Policy", CSP)
        .header("X-Content-Type-Options", "nosniff");
    match (request.method().as_str(), asset) {
        ("GET", Some((mime, bytes))) => response
            .header("Content-Type", mime)
            .body(Cow::Borrowed(bytes)),
        _ => response.status(404).body(Cow::Borrowed(&[][..])),
    }
    .expect("static response")
}

fn reply(id: u32, result: Result<Value, &str>) -> Value {
    match result {
        Ok(data) => json!({ "id": id, "data": data }),
        Err(error) => json!({ "id": id, "error": error }),
    }
}

fn search_status(uses_api: bool, stored: bool) -> Value {
    json!({ "usesApi": uses_api, "stored": stored })
}

fn background(proxy: EventLoopProxy<AppEvent>) -> std::sync::Arc<mpsc::Sender<Command>> {
    let (sender, receiver) = mpsc::channel();
    let sender = std::sync::Arc::new(sender);
    let mut readers = readers::Readers::new(proxy.clone(), std::sync::Arc::downgrade(&sender));
    thread::spawn(move || {
        let mut store = CredentialStore::default();
        let isolated = std::env::var_os("AFTERTONE_TEST_PROFILE").is_some();
        let saved_keys = if isolated {
            None
        } else {
            store.read().ok().flatten()
        };
        let mut stored = saved_keys.is_some();
        let keys = if isolated {
            None
        } else {
            saved_keys.or_else(ApiKeys::from_environment)
        };
        let mut uses_api = keys.is_some();
        let mut service = soundcloud::SoundCloud::new(keys);
        for command in receiver {
            if matches!(
                command,
                Command::Account {
                    action: AccountAction::Logout | AccountAction::Login,
                    ..
                } | Command::DeleteCredentials { .. }
                    | Command::SaveCredentials { .. }
            ) {
                readers.invalidate();
            }
            if uses_api
                && readers::Readers::accepts(&command)
                && let Ok(sc) = &mut service
            {
                if let Err((id, e)) = readers.submit(sc, command) {
                    let _ = proxy.send_event(AppEvent::Reply(reply(id, Err(e))));
                }
                continue;
            }
            let (id, result) = match command {
                Command::SaveCredentials { id, .. }
                | Command::DeleteCredentials { id }
                | Command::Account { id, .. }
                    if isolated =>
                {
                    (id, Err("Тестовый профиль"))
                }
                Command::RetryRead { id, epoch, task } => (
                    id,
                    if readers.valid(epoch) {
                        service
                            .as_mut()
                            .map_err(|_| "Сервис недоступен")
                            .and_then(|sc| readers::read(sc, &task))
                    } else {
                        Err("Запрос отменён")
                    },
                ),
                Command::Ready { id } => {
                    let mut data = search_status(uses_api, stored);
                    data["version"] = json!(env!("CARGO_PKG_VERSION"));
                    data["startup"] = json!(desktop::startup(None).unwrap_or(false));
                    data["cacheId"] = json!(service.as_ref().ok().and_then(|s| s.cache_id()));
                    data["connected"] = json!(service.as_ref().is_ok_and(|s| s.connected()));
                    data["redirect"] = json!(soundcloud::REDIRECT);
                    (id, Ok(data))
                }
                Command::Account { id, action } => (
                    id,
                    service
                        .as_mut()
                        .map_err(|_| "Сетевой модуль недоступен.")
                        .and_then(|sc| match action {
                            AccountAction::PlaylistRead { urn } => sc.read_playlist(&urn),
                            AccountAction::PlaylistSave {
                                urn,
                                title,
                                tracks,
                                original,
                                original_title,
                                public,
                            } => sc.save_playlist(
                                urn.as_deref(),
                                &title,
                                &tracks,
                                original.as_deref(),
                                original_title.as_deref(),
                                public,
                            ),
                            AccountAction::Artists { query } => sc.artists(&query),
                            AccountAction::ArtistReleases { urn, cursor } => {
                                sc.artist_page(&urn, cursor.as_deref(), true)
                            }
                            AccountAction::ArtistTracks { urn, cursor } => {
                                sc.artist_page(&urn, cursor.as_deref(), false)
                            }
                            AccountAction::Related { urn } => sc.related(&urn),
                            AccountAction::Playback { url, urn, web } => {
                                sc.playback(&url, urn.as_deref(), web)
                            }
                            AccountAction::Login => sc.begin_login(),
                            AccountAction::PollLogin => sc.poll_login(),
                            AccountAction::CancelLogin => sc.cancel_login(),
                            AccountAction::Profile => sc.profile(),
                            AccountAction::Logout => sc.logout(),
                            AccountAction::Collection { kind, cursor } => {
                                sc.collection(&kind, cursor.as_deref())
                            }
                            AccountAction::Like { url, urn, liked } => sc.like(&url, urn, liked),
                        }),
                ),
                Command::SaveCredentials { id, .. } | Command::DeleteCredentials { id }
                    if service.as_ref().is_ok_and(|s| s.connected()) =>
                {
                    (id, Err("Сначала выйди из SoundCloud."))
                }
                Command::Search { id, query, .. } if !uses_api => (
                    id,
                    Ok(json!({ "browser": soundcloud::search_link(&query).as_str() })),
                ),
                Command::Search { id, query, web } => (
                    id,
                    service
                        .as_mut()
                        .map_err(|_| "Сетевой модуль недоступен.")
                        .and_then(|service| service.search(&query, web))
                        .map(|tracks| json!({ "tracks": tracks })),
                ),
                Command::Resolve { id, url } => (
                    id,
                    service
                        .as_ref()
                        .map_err(|_| "Сетевой модуль недоступен.")
                        .and_then(|service| service.resolve(&url))
                        .map(|track| json!(track)),
                ),
                Command::Open { id, url } => (
                    id,
                    soundcloud::browser_link(&url)
                        .ok_or("Ссылка SoundCloud недоступна.")
                        .and_then(|url| {
                            open::that_detached(url.as_str())
                                .map_err(|_| "Не удалось открыть браузер.")
                        })
                        .map(|_| Value::Null),
                ),
                Command::SaveCredentials { id, keys } => (
                    id,
                    store
                        .write(&keys)
                        .map_err(|_| "Windows не смогла сохранить ключи SoundCloud.")
                        .map(|()| {
                            if let Ok(service) = &mut service {
                                service.set_credentials(Some(keys));
                            }
                            stored = true;
                            uses_api = true;
                            search_status(uses_api, stored)
                        }),
                ),
                Command::DeleteCredentials { id } => (
                    id,
                    store
                        .delete()
                        .map_err(|_| "Windows не смогла удалить ключи SoundCloud.")
                        .map(|()| {
                            let keys = ApiKeys::from_environment();
                            stored = false;
                            uses_api = keys.is_some();
                            if let Ok(service) = &mut service {
                                service.set_credentials(keys);
                            }
                            search_status(uses_api, stored)
                        }),
                ),
                Command::Updates { id, open, install } => {
                    let proxy = proxy.clone();
                    thread::spawn(move || {
                        let result = if open {
                            open::that_detached(
                                "https://github.com/chiaker/Aftertone/releases/latest",
                            )
                            .map(|_| Value::Null)
                            .map_err(|_| "Не удалось открыть GitHub")
                        } else {
                            if let Some(tag) = install {
                                if isolated {
                                    Err("Установка отключена в тестовом профиле")
                                } else {
                                    updates::install(&tag).map(|()| {
                                        let _ = proxy.send_event(AppEvent::Exit);
                                        Value::Null
                                    })
                                }
                            } else {
                                updates::latest()
                            }
                        };
                        let _ = proxy.send_event(AppEvent::Reply(reply(id, result)));
                    });
                    continue;
                }
                Command::WindowMode { .. }
                | Command::Fullscreen { .. }
                | Command::Media { .. }
                | Command::Site { .. }
                | Command::ConfigureCredentials { .. }
                | Command::RemoveCredentials { .. } => {
                    continue;
                }
            };
            if proxy
                .send_event(AppEvent::Reply(reply(id, result)))
                .is_err()
            {
                break;
            }
        }
    });
    sender
}

struct App {
    tray: Option<tray_icon::TrayIcon>,
    layout: desktop::Layout,
    site: Option<site::Player>,
    standby: Option<site::Player>,
    media: Option<media::Session>,
    site_context: WebContext,
    webview: Option<WebView>,
    context: WebContext,
    window: Option<Window>,
    sender: std::sync::Arc<mpsc::Sender<Command>>,
    proxy: EventLoopProxy<AppEvent>,
    failure: Option<String>,
}

impl App {
    fn open_window(
        &mut self,
        event_loop: &ActiveEventLoop,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let icon = Icon::from_rgba(include_bytes!("../ui/icon.rgba").to_vec(), 48, 48)?;
        let window = event_loop.create_window(
            Window::default_attributes()
                .with_title("Aftertone")
                .with_window_icon(Some(icon.clone()))
                .with_taskbar_icon(Some(icon))
                .with_inner_size(LogicalSize::new(1190., 790.))
                .with_min_inner_size(LogicalSize::new(580., 470.))
                .with_theme(Some(Theme::Dark))
                .with_visible(false),
        )?;
        let sender = self.sender.clone();
        let proxy = self.proxy.clone();
        let webview = WebViewBuilder::new_with_web_context(&mut self.context)
            .with_https_scheme(true)
            .with_theme(wry::Theme::Dark)
            .with_background_color((21, 21, 19, 255))
            .with_browser_accelerator_keys(false)
            .with_autoplay(true)
            .with_custom_protocol("aftertone".into(), |_, request| assets(request))
            .with_navigation_handler(|url| app_origin(&url))
            .with_new_window_req_handler(|url, _| {
                if let Some(url) = soundcloud::browser_link(&url) {
                    let _ = open::that_detached(url.as_str());
                }
                NewWindowResponse::Deny
            })
            .with_ipc_handler(move |request| {
                if !app_origin(&request.uri().to_string()) || request.body().len() > 96_000 {
                    return;
                }
                #[cfg(feature = "desktop-tests")]
                if let Some(result) = request.body().strip_prefix("desktop-test:")
                    && std::env::var_os("AFTERTONE_TEST_PROFILE").is_some()
                {
                    if let Some(profile) = std::env::var_os("LOCALAPPDATA") {
                        let _ = std::fs::write(
                            PathBuf::from(profile).join("desktop-result.txt"),
                            result,
                        );
                    }
                    return;
                }
                match serde_json::from_str(request.body()) {
                    Ok(
                        command @ (Command::WindowMode { .. }
                        | Command::Media { .. }
                        | Command::Fullscreen { .. }),
                    ) => {
                        let _ = proxy.send_event(AppEvent::Desktop(command));
                    }
                    Ok(Command::Site { id, action }) => {
                        let _ = proxy.send_event(AppEvent::Site(id, action));
                    }
                    Ok(Command::ConfigureCredentials { id }) => {
                        let _ = proxy.send_event(AppEvent::ConfigureCredentials(id));
                    }
                    Ok(Command::RemoveCredentials { id }) => {
                        let _ = proxy.send_event(AppEvent::RemoveCredentials(id));
                    }
                    Ok(command) => {
                        let _ = sender.send(command);
                    }
                    Err(_) => {}
                }
            })
            .with_url(APP_URL)
            .build(&window)?;
        window.set_visible(true);
        self.window = Some(window);
        self.webview = Some(webview);
        Ok(())
    }

    fn parent_hwnd(&self) -> windows_sys::Win32::Foundation::HWND {
        if let Some(window) = &self.window
            && let Ok(handle) = window.window_handle()
            && let RawWindowHandle::Win32(raw) = handle.as_raw()
        {
            return raw.hwnd.get() as _;
        }
        std::ptr::null_mut()
    }

    fn send_reply(&self, payload: Value) {
        if let Some(webview) = &self.webview {
            let _ = webview.evaluate_script(&format!("window.aftertoneReply?.({payload})"));
        }
    }

    fn send_credential_command(&self, id: u32, command: Command) {
        if self.sender.send(command).is_err() {
            self.send_reply(reply(id, Err("Модуль поиска недоступен.")));
        }
    }
}

impl ApplicationHandler<AppEvent> for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_none()
            && let Err(error) = self.open_window(event_loop)
        {
            self.failure = Some(error.to_string());
            event_loop.exit();
        }
    }

    fn window_event(
        &mut self,
        event_loop: &ActiveEventLoop,
        window_id: WindowId,
        event: WindowEvent,
    ) {
        if matches!(event, WindowEvent::CloseRequested) {
            if let Some(player) = &self.site
                && player.window.id() == window_id
            {
                // Keep the WebView, site session and playback controls alive.
                player.window.set_visible(false);
                return;
            }
            if !self
                .window
                .as_ref()
                .is_some_and(|window| window.id() == window_id)
            {
                return;
            }
            if self.tray.is_some() {
                if let Some(window) = &self.window {
                    window.set_visible(false);
                }
                if let Some(player) = &self.site {
                    player.window.set_visible(false);
                }
                return;
            }
            self.media.take();
            self.standby.take();
            self.site.take();
            self.webview.take();
            event_loop.exit();
        }
    }

    fn user_event(&mut self, event_loop: &ActiveEventLoop, event: AppEvent) {
        match event {
            AppEvent::Activate => {
                if let Some(window) = &self.window {
                    window.set_visible(true);
                    window.set_minimized(false);
                    window.focus_window();
                }
            }
            AppEvent::Exit => {
                self.tray.take();
                event_loop.exit();
            }
            AppEvent::Transport(action) => {
                if let Some(webview) = &self.webview {
                    let _ =
                        webview.evaluate_script(&format!("window.aftertoneMedia?.('{action}')"));
                }
            }
            AppEvent::Desktop(command) => match command {
                Command::WindowMode { id, mode, enabled } => {
                    let result = match mode.as_str() {
                        "mini" => {
                            if let Some(w) = &self.window {
                                self.layout.mini(w, enabled);
                            }
                            Ok(json!(enabled))
                        }
                        "tray" => {
                            if enabled && self.tray.is_none() {
                                self.tray = desktop::tray(self.proxy.clone()).ok();
                            }
                            if !enabled {
                                self.tray.take();
                            }
                            Ok(json!(self.tray.is_some()))
                        }
                        "startup" => desktop::startup(Some(enabled))
                            .map(|on| json!(on))
                            .map_err(|_| "Не удалось изменить автозапуск"),
                        _ => Err("Неизвестный режим окна"),
                    };
                    self.send_reply(reply(id, result));
                }
                Command::Fullscreen { id, enabled } => {
                    if let Some(window) = &self.window {
                        window.set_fullscreen(
                            enabled.then_some(winit::window::Fullscreen::Borderless(None)),
                        );
                    }
                    self.send_reply(reply(id, Ok(Value::Null)));
                }
                Command::Media {
                    id,
                    title,
                    artist,
                    artwork,
                    notify,
                    playing,
                    next,
                    previous,
                } => {
                    if notify && playing && std::env::var_os("AFTERTONE_TEST_PROFILE").is_none() {
                        let _ = media::notify(&title, &artist);
                    }
                    if self.media.is_none() {
                        self.media =
                            media::Session::new(self.parent_hwnd(), self.proxy.clone()).ok();
                    }
                    let ok = self.media.as_ref().is_some_and(|session| {
                        session
                            .update(&title, &artist, artwork.as_deref(), playing, next, previous)
                            .is_ok()
                    });
                    self.send_reply(reply(id, Ok(json!(ok))));
                }
                _ => unreachable!(),
            },
            AppEvent::Site(id, action) => match site::handle(self, event_loop, id, action) {
                Ok(Some(value)) => self.send_reply(reply(id, Ok(value))),
                Ok(None) => {}
                Err(message) => self.send_reply(reply(id, Err(message))),
            },
            AppEvent::Reply(payload) => self.send_reply(payload),
            AppEvent::ConfigureCredentials(id) => match credentials::prompt(self.parent_hwnd()) {
                Ok(Some(keys)) => {
                    self.send_credential_command(id, Command::SaveCredentials { id, keys })
                }
                Ok(None) => self.send_reply(reply(id, Ok(Value::Null))),
                Err(error) => self.send_reply(reply(id, Err(error))),
            },
            AppEvent::RemoveCredentials(id) => {
                use windows_sys::Win32::UI::WindowsAndMessaging::{
                    IDYES, MB_DEFBUTTON2, MB_ICONQUESTION, MB_YESNO, MessageBoxW,
                };
                let title: Vec<_> = "Aftertone\0".encode_utf16().collect();
                let message: Vec<_> = "Удалить сохранённые ключи SoundCloud из Aftertone?\0"
                    .encode_utf16()
                    .collect();
                // The UTF-16 buffers remain alive while Windows displays the confirmation.
                let answer = unsafe {
                    MessageBoxW(
                        self.parent_hwnd(),
                        message.as_ptr(),
                        title.as_ptr(),
                        MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
                    )
                };
                if answer == IDYES {
                    self.send_credential_command(id, Command::DeleteCredentials { id });
                } else {
                    self.send_reply(reply(id, Ok(Value::Null)));
                }
            }
        }
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let event_loop = EventLoop::<AppEvent>::with_user_event().build()?;
    let proxy = event_loop.create_proxy();

    let data_dir = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or("LOCALAPPDATA не задана")?
        .join("Aftertone")
        .join("WebView2");
    if !desktop::first_instance(&data_dir, proxy.clone())? {
        return Ok(());
    }
    let sender = background(proxy.clone());
    let mut app = App {
        tray: None,
        layout: desktop::Layout::default(),
        site: None,
        standby: None,
        media: None,
        site_context: WebContext::new(Some(data_dir.with_file_name("SoundCloudWeb"))),
        webview: None,
        context: WebContext::new(Some(data_dir)),
        window: None,
        sender,
        proxy,
        failure: None,
    };
    event_loop.run_app(&mut app)?;
    app.failure.map_or(Ok(()), |error| Err(error.into()))
}

fn main() {
    if let Err(error) = run() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW};
        let title: Vec<_> = "Aftertone\0".encode_utf16().collect();
        let message: Vec<_> = format!(
            "Не удалось запустить Aftertone. Проверь, установлен ли Microsoft Edge WebView2 Runtime.\n\n{error}\0"
        ).encode_utf16().collect();
        // The UTF-16 buffers remain alive until the dialog closes.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                message.as_ptr(),
                title.as_ptr(),
                MB_ICONERROR,
            );
        }
    }
}
