use super::{AppEvent, EventLoopProxy};
use tray_icon::{
    MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem},
};
use winit::{
    dpi::{LogicalSize, PhysicalSize},
    window::{Window, WindowLevel},
};
use winreg::{RegKey, enums::*};

pub fn first_instance(
    profile: &std::path::Path,
    proxy: EventLoopProxy<AppEvent>,
) -> std::io::Result<bool> {
    use std::hash::{Hash, Hasher};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0},
        System::Threading::{CreateEventW, INFINITE, SetEvent, WaitForSingleObject},
    };
    let mut hash = std::hash::DefaultHasher::new();
    profile.hash(&mut hash);
    let name: Vec<u16> = format!("Local\\Aftertone.{}\0", hash.finish())
        .encode_utf16()
        .collect();
    // One auto-reset activation event per Windows session and WebView profile.
    unsafe {
        let event = CreateEventW(std::ptr::null(), 0, 0, name.as_ptr());
        if event.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            SetEvent(event);
            CloseHandle(event);
            return Ok(false);
        }
        let raw = event as usize;
        std::thread::spawn(move || {
            let handle = raw as *mut std::ffi::c_void;
            while WaitForSingleObject(handle, INFINITE) == WAIT_OBJECT_0 {
                if proxy.send_event(AppEvent::Activate).is_err() {
                    break;
                }
            }
            CloseHandle(handle);
        });
    }
    Ok(true)
}

pub fn tray(proxy: EventLoopProxy<AppEvent>) -> Result<TrayIcon, Box<dyn std::error::Error>> {
    let menu = Menu::new();
    for (id, label) in [
        ("show", "Открыть Aftertone"),
        ("toggle", "Пуск / пауза"),
        ("previous", "Предыдущий"),
        ("next", "Следующий"),
        ("exit", "Выйти"),
    ] {
        menu.append(&MenuItem::with_id(id, label, true, None))?;
    }
    let sender = proxy.clone();
    MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |e: MenuEvent| {
        let _ = sender.send_event(match e.id.as_ref() {
            "toggle" => AppEvent::Transport("toggle"),
            "previous" => AppEvent::Transport("previous"),
            "next" => AppEvent::Transport("next"),
            "exit" => AppEvent::Exit,
            _ => AppEvent::Activate,
        });
    })));
    TrayIconEvent::set_event_handler(Some(move |e| {
        if matches!(
            e,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
        ) {
            let _ = proxy.send_event(AppEvent::Activate);
        }
    }));
    Ok(TrayIconBuilder::new()
        .with_tooltip("Aftertone")
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .with_icon(tray_icon::Icon::from_rgba(
            include_bytes!("../ui/icon.rgba").to_vec(),
            48,
            48,
        )?)
        .build()?)
}

#[derive(Default)]
pub struct Layout(Option<(PhysicalSize<u32>, bool)>);
impl Layout {
    pub fn mini(&mut self, w: &Window, enable: bool) {
        if enable && self.0.is_none() {
            self.0 = Some((w.inner_size(), w.is_maximized()));
            w.set_maximized(false);
            w.set_min_inner_size(Some(LogicalSize::new(360., 110.)));
            w.set_window_level(WindowLevel::AlwaysOnTop);
            let _ = w.request_inner_size(LogicalSize::new(396., 118.));
        } else if !enable && let Some((size, max)) = self.0.take() {
            w.set_window_level(WindowLevel::Normal);
            w.set_min_inner_size(Some(LogicalSize::new(580., 470.)));
            let _ = w.request_inner_size(size);
            if max {
                w.set_maximized(true);
            }
        }
    }
}

pub fn startup(enabled: Option<bool>) -> std::io::Result<bool> {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let path = r"Software\Microsoft\Windows\CurrentVersion\Run";
    let key = root.open_subkey_with_flags(
        path,
        if enabled.is_some() {
            KEY_READ | KEY_SET_VALUE
        } else {
            KEY_READ
        },
    )?;
    let command = format!("\"{}\"", std::env::current_exe()?.display());
    let existing = key.get_value::<String, _>("Aftertone").ok();
    match enabled {
        Some(true) => key.set_value("Aftertone", &command)?,
        Some(false) if existing.as_ref() == Some(&command) => key.delete_value("Aftertone")?,
        _ => {}
    }
    Ok(key.get_value::<String, _>("Aftertone").ok() == Some(command))
}
