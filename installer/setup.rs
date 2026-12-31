#![windows_subsystem = "windows"]
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
};

const PACKAGE: &[u8] = include_bytes!(concat!(
    "../dist/Aftertone-",
    env!("CARGO_PKG_VERSION"),
    "-Setup-x64.msi"
));

fn extract(path: &Path) -> io::Result<()> {
    let mut file = fs::File::create_new(path)?;
    file.write_all(PACKAGE)?;
    file.sync_all()
}

fn run() -> io::Result<i32> {
    let mut args = env::args_os().skip(1);
    if let Some(action) = args.next() {
        if action == "--extract"
            && let Some(file) = args.next()
            && args.next().is_none()
        {
            extract(Path::new(&file))?;
            return Ok(0);
        }
        return Ok(87);
    }
    let system = PathBuf::from(env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?);
    let id = getrandom::u64().map_err(|_| io::ErrorKind::Other)?;
    let dir = env::temp_dir().join(format!("Aftertone-{id:016x}"));
    fs::create_dir(&dir)?;
    let path = dir.join(concat!(
        "Aftertone-",
        env!("CARGO_PKG_VERSION"),
        "-Setup-x64.msi"
    ));
    let result = extract(&path).and_then(|_| {
        Command::new(system.join("System32/msiexec.exe"))
            .current_dir(&dir)
            .arg("/i")
            .arg(&path)
            .arg("/norestart")
            .status()
    });
    let _ = fs::remove_file(&path);
    let _ = fs::remove_dir(&dir);
    Ok(result?.code().unwrap_or(1))
}

fn main() {
    let code = run().unwrap_or(1);
    if !matches!(code, 0 | 1602 | 1641 | 3010) && env::args_os().len() == 1 {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW};
        let msg:Vec<_>=format!("Не удалось установить Aftertone. Код {code}. Закройте приложение и попробуйте запустить пакет MSI.\0").encode_utf16().collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                msg.as_ptr(),
                windows_sys::w!("Aftertone"),
                MB_ICONERROR,
            );
        }
    }
    std::process::exit(code);
}
