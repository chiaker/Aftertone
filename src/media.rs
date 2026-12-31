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
