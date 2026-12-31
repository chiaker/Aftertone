use reqwest::blocking::Client;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    time::Duration,
};

const API: &str = "https://api.github.com/repos/chiaker/Aftertone/releases/latest";
const LIMIT: u64 = 96 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

fn version(input: &str) -> Option<[u32; 3]> {
    let v = input.strip_prefix('v').unwrap_or(input);
    let mut parts = v.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let part = parts.next()?;
        *n = part.parse().ok()?;
        if part != n.to_string() {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}
fn client() -> Result<Client> {
    Client::builder()
        .user_agent("Aftertone")
        .https_only(true)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "Не удалось подключиться к GitHub")
}
fn release(client: &Client) -> Result<Value> {
    let data: Value = client
        .get(API)
        .timeout(Duration::from_secs(12))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|_| "Не удалось проверить обновления")?;
    if data["draft"] != false
        || data["prerelease"] != false
        || version(data["tag_name"].as_str().unwrap_or_default()).is_none()
    {
        return Err("Не удалось определить стабильную версию");
    }
    Ok(data)
}
pub fn latest() -> Result<Value> {
    Ok(release(&client()?)?["tag_name"].take())
}

fn installer<'a>(release: &'a Value, tag: &str, local: &str) -> Result<(String, &'a str, u64)> {
    let bad = "Версия изменилась. Проверь обновления ещё раз";
    let next = version(tag).ok_or(bad)?;
    let installed = version(local.split('-').next().unwrap_or_default()).ok_or(bad)?;
    if release["tag_name"] != tag || next < installed || (next == installed && !local.contains('-'))
    {
        return Err(bad);
    }
    let name = format!("Aftertone-{}-Setup-x64.msi", tag.trim_start_matches('v'));
    let missing = "Для этой версии нет установщика с контрольной суммой. Открой релизы на GitHub";
    let asset = release["assets"]
        .as_array()
        .and_then(|assets| assets.iter().find(|f| f["name"] == name))
        .ok_or(missing)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or(missing)?;
    let size = asset["size"]
        .as_u64()
        .filter(|n| (1..=LIMIT).contains(n))
        .ok_or(missing)?;
    Ok((name, digest, size))
}

fn verified(data: &[u8], size: u64, digest: &str) -> bool {
    data.len() as u64 == size
        && Sha256::digest(data)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
            .eq_ignore_ascii_case(digest)
}

pub fn install(tag: &str) -> Result<()> {
    let client = client()?;
    let release = release(&client)?;
    let (name, digest, size) = installer(&release, tag, env!("CARGO_PKG_VERSION"))?;
    let url = format!("https://github.com/chiaker/Aftertone/releases/download/{tag}/{name}");
    let failed = "Не удалось загрузить обновление";
    let response = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| failed)?;
    let mut data = Vec::new();
    response
        .take(size + 1)
        .read_to_end(&mut data)
        .map_err(|_| failed)?;
    if !verified(&data, size, digest) {
        return Err("Контрольная сумма установщика не совпала. Установка отменена");
    }
    let dir = std::env::temp_dir().join(format!(
        "Aftertone-{:016x}",
        getrandom::u64().map_err(|_| failed)?
    ));
    std::fs::create_dir(&dir).map_err(|_| failed)?;
    let path = dir.join(name);
    let mut file = std::fs::File::create_new(&path).map_err(|_| failed)?;
    file.write_all(&data).map_err(|_| failed)?;
    drop(file);
    let system = std::env::var_os("SystemRoot").ok_or(failed)?;
    std::process::Command::new(std::path::PathBuf::from(system).join("System32/msiexec.exe"))
        .arg("/i")
        .arg(path)
        .arg("/norestart")
        .spawn()
        .map_err(|_| "Не удалось открыть установщик Windows")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_expected_release_and_file() {
        let mut r = serde_json::json!({"tag_name":"v1.0.1","assets":[{"name":"Aftertone-1.0.1-Setup-x64.msi","size":3,"digest":"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}]});
        let (_, hash, size) = installer(&r, "v1.0.1", "1.0.0").unwrap();
        assert!(verified(b"abc", size, hash));
        assert!(!verified(b"abd", size, hash));
        assert!(installer(&r, "v1.0.1", "1.0.1").is_err());
        assert!(installer(&r, "v1.0.1", "1.0.2").is_err());
        assert!(installer(&r, "v1.0.2", "1.0.0").is_err());
        assert!(installer(&r, "v1.0.1", "1.0.1-rc.1").is_ok());
        r["assets"][0]["digest"] = Value::Null;
        assert!(installer(&r, "v1.0.1", "1.0.0").is_err());
        assert_eq!(version("v1.0.0/extra"), None);
    }
}
