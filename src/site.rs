//! A separate WebView2 profile for the official site. No app IPC or credentials
//! are installed in this view. Only a fixed set of playback controls is exposed.
use super::{App, AppEvent, reply, soundcloud};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
use windows::core::Interface;
use winit::{
    dpi::LogicalSize,
    event_loop::ActiveEventLoop,
    window::{Theme, Window},
};
use wry::WebViewExtWindows;
use wry::{NewWindowResponse, WebView, WebViewBuilder, WebViewBuilderExtWindows};

const SIGN_IN: &str = "https://soundcloud.com/signin";
const CLOSED: &str = "Окно SoundCloud закрыто.";
const FAILED: &str = "Не удалось открыть веб-плеер SoundCloud.";
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Open,
    Close,
    Prepare {
        ticket: u32,
        url: Option<String>,
    },
    Start {
        #[serde(default)]
        muted: bool,
        url: String,
        ticket: u32,
    },
    Control {
        ticket: u32,
        op: Control,
        value: Option<f64>,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Status,
    Play,
    Pause,
    Toggle,
    Seek,
    Volume,
}

pub struct Player {
    view: WebView,
    pub window: Window,
    target: Option<(u32, String)>,
}

fn site_origin(input: &str) -> bool {
    input.starts_with("https://")
        && soundcloud::public_link(input).is_some_and(|url| {
            matches!(
                url.host_str(),
                Some(
                    "soundcloud.com"
                        | "www.soundcloud.com"
                        | "secure.soundcloud.com"
                        | "accounts.soundcloud.com"
                )
            )
        })
}

fn track(input: &str) -> Option<Url> {
    soundcloud::browser_link(input).and_then(soundcloud::track_link)
}

impl Player {
    fn mute(&self, muted: bool) -> Result<(), &'static str> {
        let audio = self
            .view
            .webview()
            .cast::<ICoreWebView2_8>()
            .map_err(|_| FAILED)?;
        // This is the player instance on the WebView2 UI thread.
        unsafe { audio.SetIsMuted(muted) }.map_err(|_| FAILED)
    }

    fn new(
        app: &mut App,
        events: &ActiveEventLoop,
        url: &str,
        visible: bool,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let window = events.create_window(
            Window::default_attributes()
                .with_title("SoundCloud · Aftertone")
                .with_inner_size(LogicalSize::new(1080., 740.))
                .with_min_inner_size(LogicalSize::new(640., 490.))
                .with_theme(Some(Theme::Dark))
                .with_window_icon(Some(winit::window::Icon::from_rgba(
                    include_bytes!("../ui/icon.rgba").to_vec(),
                    48,
                    48,
                )?))
                .with_visible(false),
        )?;
        let view = WebViewBuilder::new_with_web_context(&mut app.site_context)
            .with_theme(wry::Theme::Dark)
            .with_background_color((20, 20, 20, 255))
            .with_autoplay(true)
            .with_navigation_handler(|url| site_origin(&url))
            .with_new_window_req_handler(|url, _| {
                let provider = Url::parse(&url).is_ok_and(|u| {
                    u.scheme() == "https"
                        && matches!(
                            u.host_str(),
                            Some("accounts.google.com" | "appleid.apple.com" | "www.facebook.com")
                        )
                });
                if provider || site_origin(&url) || url == "about:blank" {
                    NewWindowResponse::Allow
                } else {
                    NewWindowResponse::Deny
                }
            })
            .with_url(url)
            .build(&window)?;
        if visible {
            window.set_visible(true);
        }
        Ok(Self {
            window,
            view,
            target: None,
        })
    }
}

pub fn handle(
    app: &mut App,
    events: &ActiveEventLoop,
    id: u32,
    action: Action,
) -> Result<Option<Value>, &'static str> {
    match action {
        Action::Close => {
            app.standby.take();
            app.site.take();
        }
        Action::Open => {
            if let Some(player) = &app.site {
                player.window.set_visible(true);
                player.window.set_minimized(false);
                player.window.focus_window();
            } else {
                app.site = Some(Player::new(app, events, SIGN_IN, true).map_err(|_| FAILED)?);
            }
        }
        Action::Prepare { ticket, url } => {
            if app
                .site
                .as_ref()
                .and_then(|p| p.target.as_ref())
                .map(|t| t.0)
                != Some(ticket)
            {
                return Ok(Some(Value::Null));
            }
            // One passive page only. Control commands always go to app.site.
            let Some(link) = url
                .as_deref()
                .and_then(track)
                .filter(|u| !u.path().contains("/sets/"))
            else {
                app.standby.take();
                return Ok(Some(Value::Null));
            };
            let mut next = if let Some(player) = app.standby.take() {
                player.view.load_url(link.as_str()).map_err(|_| FAILED)?;
                player
            } else {
                Player::new(app, events, link.as_str(), false).map_err(|_| FAILED)?
            };
            next.mute(true)?;
            next.target = Some((ticket, link.path().to_owned()));
            app.standby = Some(next);
        }
        Action::Start { url, ticket, muted } => {
            let link = track(&url).ok_or("Нужна ссылка на трек SoundCloud.")?;
            if let Some(old) = app.site.as_ref() {
                old.mute(true)?;
            }
            let prepared = app.standby.take().filter(|p| {
                p.target
                    .as_ref()
                    .is_some_and(|(_, path)| path == link.path())
            });
            let warm = prepared.is_some();
            if let Some(next) = prepared {
                let show = app.site.as_ref().is_some_and(|p| {
                    p.window.is_visible() == Some(true) && p.window.is_minimized() != Some(true)
                });
                app.site = Some(next);
                if show {
                    app.site.as_ref().unwrap().window.set_visible(true);
                }
            } else if let Some(player) = &mut app.site {
                player.target = None;
                player.view.load_url(link.as_str()).map_err(|_| FAILED)?;
            } else {
                app.site =
                    Some(Player::new(app, events, link.as_str(), false).map_err(|_| FAILED)?);
            }
            // A cold navigation can still be playing the previous document.
            // Keep it muted until the new page reports that it is ready.
            app.site.as_ref().unwrap().mute(muted || !warm)?;
            app.site.as_mut().unwrap().target = Some((ticket, link.path().to_owned()));
        }
        Action::Control { ticket, op, value } => {
            let player = app.site.as_ref().ok_or(CLOSED)?;
            let (_, path) = player
                .target
                .as_ref()
                .filter(|(t, _)| *t == ticket)
                .ok_or(CLOSED)?;
            if matches!(op, Control::Volume) {
                let silent = value == Some(0.);
                player.mute(silent)?;
                if silent {
                    return Ok(Some(json!({"ok":true})));
                }
            }
            let params = json!({"ticket":ticket,"op":op,"path":path,"value":value});
            let script = format!("({})({params})", include_str!("../ui/site-controls.js"));
            let proxy = app.proxy.clone();
            player
                .view
                .evaluate_script_with_callback(&script, move |output| {
                    let state = serde_json::from_str::<Value>(&output)
                        .ok()
                        .filter(|v| v.is_object())
                        .unwrap_or(Value::Null);
                    let _ = proxy.send_event(AppEvent::Reply(reply(id, Ok(state))));
                })
                .map_err(|_| FAILED)?;
            return Ok(None);
        }
    }
    Ok(Some(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_navigation() {
        assert!(site_origin(SIGN_IN));
        assert!(!site_origin("https://soundcloud.com.example.org/signin"));
        assert!(!site_origin("http://soundcloud.com/a/b"));
        assert!(track("https://soundcloud.com/settings/profile").is_none());
        assert_eq!(
            track("https://soundcloud.com/a/b?si=123").unwrap().as_str(),
            "https://soundcloud.com/a/b"
        );
    }
}
