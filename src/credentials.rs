use std::{io, ptr, slice};
use windows_sys::Win32::{
    Foundation::{ERROR_CANCELLED, ERROR_NOT_FOUND, HWND},
    Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CREDUI_FLAGS_ALWAYS_SHOW_UI,
        CREDUI_FLAGS_DO_NOT_PERSIST, CREDUI_FLAGS_GENERIC_CREDENTIALS, CREDUI_INFOW,
        CREDUI_MAX_USERNAME_LENGTH, CredDeleteW, CredFree, CredReadW, CredUIPromptForCredentialsW,
        CredWriteW,
    },
};
use zeroize::{Zeroize, Zeroizing};

const TARGET: &str = "Aftertone/SoundCloud API";
const MAX_SECRET: usize = 256;

pub struct ApiKeys {
    pub id: String,
    pub secret: Zeroizing<String>,
}

impl ApiKeys {
    fn new(id: &str, secret: &str) -> Option<Self> {
        let id = id.trim();
        let secret = secret.trim();
        if id.is_empty()
            || id.contains(':')
            || id.chars().any(char::is_control)
            || secret.is_empty()
            || secret.chars().any(char::is_control)
            || id.encode_utf16().count() > CREDUI_MAX_USERNAME_LENGTH as usize
            || secret.encode_utf16().count() > MAX_SECRET
        {
            return None;
        }
        Some(Self {
            id: id.into(),
            secret: Zeroizing::new(secret.into()),
        })
    }

    pub fn from_environment() -> Option<Self> {
        let id = std::env::var("SOUNDCLOUD_CLIENT_ID").ok()?;
        let secret = Zeroizing::new(std::env::var("SOUNDCLOUD_CLIENT_SECRET").ok()?);
        Self::new(&id, &secret)
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub struct CredentialStore(Vec<u16>);

impl Default for CredentialStore {
    fn default() -> Self {
        Self(wide(TARGET))
    }
}

struct NativeCredential(*mut CREDENTIALW);

impl Drop for NativeCredential {
    fn drop(&mut self) {
        // CredReadW allocates a single buffer for the credential and its fields.
        unsafe {
            let credential = &*self.0;
            if !credential.CredentialBlob.is_null() {
                slice::from_raw_parts_mut(
                    credential.CredentialBlob,
                    credential.CredentialBlobSize as usize,
                )
                .zeroize();
            }
            CredFree(self.0.cast());
        }
    }
}

impl CredentialStore {
    pub fn session() -> Self {
        Self(wide("Aftertone/SoundCloud OAuth"))
    }

    pub fn read(&self) -> io::Result<Option<ApiKeys>> {
        let mut pointer = ptr::null_mut();
        // The target buffer is NUL-terminated and the out pointer is initialized.
        if unsafe { CredReadW(self.0.as_ptr(), CRED_TYPE_GENERIC, 0, &mut pointer) } == 0 {
            return not_found(io::Error::last_os_error()).map(|()| None);
        }
        let allocation = NativeCredential(pointer);
        // A successful CredReadW returns valid field pointers until CredFree.
        let keys = unsafe {
            let credential = &*allocation.0;
            if credential.UserName.is_null() || credential.CredentialBlob.is_null() {
                return Err(invalid_keys());
            }
            let id_length = (0..=CREDUI_MAX_USERNAME_LENGTH as usize)
                .find(|&index| *credential.UserName.add(index) == 0)
                .ok_or_else(invalid_keys)?;
            let id = String::from_utf16(slice::from_raw_parts(credential.UserName, id_length))
                .map_err(|_| invalid_keys())?;
            let secret = std::str::from_utf8(slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            ))
            .map_err(|_| invalid_keys())?;
            ApiKeys {
                id,
                secret: Zeroizing::new(secret.to_owned()),
            }
        };
        Ok(Some(keys))
    }

    pub fn write(&mut self, keys: &ApiKeys) -> io::Result<()> {
        if keys.secret.len() > 2560 {
            return Err(invalid_keys());
        }
        let mut id = wide(&keys.id);
        let mut blob = Zeroizing::new(keys.secret.as_bytes().to_vec());
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: self.0.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: id.as_mut_ptr(),
            ..Default::default()
        };
        // CredWriteW synchronously copies the fields out of these live buffers.
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn delete(&self) -> io::Result<()> {
        // The target buffer identifies only this application's generic credential.
        if unsafe { CredDeleteW(self.0.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            return not_found(io::Error::last_os_error());
        }
        Ok(())
    }
}

fn not_found(error: io::Error) -> io::Result<()> {
    if error.raw_os_error() == Some(ERROR_NOT_FOUND as i32) {
        Ok(())
    } else {
        Err(error)
    }
}

fn invalid_keys() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid SoundCloud API credentials",
    )
}

pub fn prompt(owner: HWND) -> Result<Option<ApiKeys>, &'static str> {
    let caption = wide("Aftertone · SoundCloud API");
    let message =
        wide("В поле «Имя пользователя» введи Client ID, в поле «Пароль» — Client Secret.");
    let target = wide(TARGET);
    let dialog = CREDUI_INFOW {
        cbSize: std::mem::size_of::<CREDUI_INFOW>() as u32,
        hwndParent: owner,
        pszMessageText: message.as_ptr(),
        pszCaptionText: caption.as_ptr(),
        hbmBanner: ptr::null_mut(),
    };
    let mut id = [0; CREDUI_MAX_USERNAME_LENGTH as usize + 1];
    let mut secret = Zeroizing::new([0; MAX_SECRET + 1]);
    let mut save = 0;
    // The modal dialog fills the supplied UTF-16 buffers before returning.
    let result = unsafe {
        CredUIPromptForCredentialsW(
            &dialog,
            target.as_ptr(),
            ptr::null(),
            0,
            id.as_mut_ptr(),
            id.len() as u32,
            secret.as_mut_ptr(),
            secret.len() as u32,
            &mut save,
            CREDUI_FLAGS_DO_NOT_PERSIST
                | CREDUI_FLAGS_ALWAYS_SHOW_UI
                | CREDUI_FLAGS_GENERIC_CREDENTIALS,
        )
    };
    match result {
        0 => {
            let id = String::from_utf16_lossy(
                &id[..id.iter().position(|&unit| unit == 0).unwrap_or(id.len())],
            );
            let secret_length = secret
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(secret.len());
            let secret = Zeroizing::new(String::from_utf16_lossy(&secret[..secret_length]));
            ApiKeys::new(&id, &secret)
                .map(Some)
                .ok_or("Проверь, что оба ключа заполнены корректно.")
        }
        ERROR_CANCELLED => Ok(None),
        _ => Err("Не удалось открыть окно ввода ключей Windows."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_replaces_and_removes_keys() -> io::Result<()> {
        let mut store = CredentialStore(wide(&format!("{TARGET}/test/{}", std::process::id())));
        struct Cleanup<'a>(&'a mut CredentialStore);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                let _ = self.0.delete();
            }
        }
        let store = Cleanup(&mut store);
        let keys = ApiKeys::new("fixture-id", "fixture-secret").unwrap();
        store.0.write(&keys)?;
        let read = store.0.read()?.expect("saved keys");
        assert!(read.id == keys.id && *read.secret == *keys.secret);
        let replacement = ApiKeys::new("replacement-id", "replacement-secret").unwrap();
        store.0.write(&replacement)?;
        let read = store.0.read()?.expect("updated keys");
        assert!(read.id == replacement.id && *read.secret == *replacement.secret);
        store.0.delete()?;
        assert!(store.0.read()?.is_none());
        Ok(())
    }
}
