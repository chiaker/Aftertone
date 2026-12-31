use super::{AppEvent, EventLoopProxy};
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        MediaPlaybackStatus as Status, MediaPlaybackType, SystemMediaTransportControls as Controls,
        SystemMediaTransportControlsButton as Key,
        SystemMediaTransportControlsButtonPressedEventArgs as Args,
    },
    Win32::{Foundation::HWND, System::WinRT::ISystemMediaTransportControlsInterop},
    core::{HSTRING, Result, factory},
};

pub struct Session {
    controls: Controls,
    token: i64,
}

impl Session {
    pub fn new(hwnd: *mut std::ffi::c_void, proxy: EventLoopProxy<AppEvent>) -> Result<Self> {
        let interop = factory::<Controls, ISystemMediaTransportControlsInterop>()?;
        // The main winit window owns this HWND and outlives the session.
        let controls: Controls = unsafe { interop.GetForWindow(HWND(hwnd))? };
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        let token =
            controls.ButtonPressed(&TypedEventHandler::<Controls, Args>::new(move |_, args| {
                let action = match args.ok()?.Button()? {
                    Key::Play => "play",
                    Key::Pause => "pause",
                    Key::Next => "next",
                    Key::Previous => "previous",
                    _ => return Ok(()),
                };
                let _ = proxy.send_event(AppEvent::Transport(action));
                Ok(())
            }))?;
        Ok(Self { controls, token })
    }
    pub fn update(
        &self,
        title: &str,
        artist: &str,
        artwork: Option<&str>,
        playing: bool,
        next: bool,
        previous: bool,
    ) -> Result<()> {
        let c = &self.controls;
        c.SetIsEnabled(true)?;
        c.SetIsNextEnabled(next)?;
        c.SetIsPreviousEnabled(previous)?;
        let display = c.DisplayUpdater()?;
        display.SetType(MediaPlaybackType::Music)?;
        let music = display.MusicProperties()?;
        music.SetTitle(&HSTRING::from(title))?;
        music.SetArtist(&HSTRING::from(artist))?;
        use windows::{Foundation::Uri, Storage::Streams::RandomAccessStreamReference};
        let cover = artwork
            .and_then(|s| url::Url::parse(s).ok())
            .filter(|url| {
                url.scheme() == "https"
                    && url
                        .host_str()
                        .is_some_and(|host| host.ends_with(".sndcdn.com"))
            })
            .and_then(|url| Uri::CreateUri(&HSTRING::from(url.as_str())).ok())
            .and_then(|uri| RandomAccessStreamReference::CreateFromUri(&uri).ok());
        let _ = display.SetThumbnail(cover.as_ref());
        display.Update()?;
        c.SetPlaybackStatus(if playing {
            Status::Playing
        } else {
            Status::Paused
        })
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.controls.RemoveButtonPressed(self.token);
        let _ = self.controls.SetIsEnabled(false);
    }
}

fn toast_text(input: &str) -> String {
    input
        .chars()
        .filter(|ch| !ch.is_control() && !matches!(*ch, '\u{fffe}' | '\u{ffff}'))
        .take(180)
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn notify(title: &str, artist: &str) -> Result<()> {
    use windows::{
        Data::Xml::Dom::XmlDocument,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(format!(r#"<toast duration="short"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual><audio silent="true"/></toast>"#,toast_text(title),toast_text(artist))))?;
    let notification = ToastNotification::CreateToastNotification(&xml)?;
    notification.SetTag(&HSTRING::from("now-playing"))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("chiaker.Aftertone"))?
        .Show(&notification)
}

#[test]
fn notification_metadata_is_plain_text() {
    assert_eq!(toast_text("A&B <C>\0"), "A&amp;B &lt;C&gt;");
}
