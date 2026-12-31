use super::{ApiKeys, NETWORK_ERROR, SoundCloud, TOKEN_URL, browser_link, track_link};
use crate::credentials::CredentialStore;
use base64::prelude::*;
use reqwest::{Method, StatusCode, blocking::Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use url::Url;
use zeroize::Zeroizing;

pub const REDIRECT: &str = "http://127.0.0.1:49173/callback";
const NO_STREAM: &str = "SoundCloud не предоставил полный поток через API.";
const STREAM_DENIED: &str = "SoundCloud отклонил запрос потока (403).";
const API: &str = "https://api.soundcloud.com";
const RELOGIN: &str = "Сессия истекла. Войди в SoundCloud ещё раз.";
const INVALID: &str = "Неожиданный ответ SoundCloud.";
const SAVE_ERROR: &str = "Windows не удалось сохранить сеанс. Повтори вход.";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    #[serde(default)]
    cache: Option<String>,
    access_token: String,
    refresh_token: String,
    expires: u64,
}

pub(super) struct Pending {
    listener: TcpListener,
    state: String,
    verifier: String,
    started: Instant,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(super) fn restore(keys: Option<&ApiKeys>) -> Option<Session> {
    let keys = keys?;
    let entry = CredentialStore::session().read().ok()??;
    if entry.id != keys.id {
        return None;
    }
    serde_json::from_str(&entry.secret).ok()
}

fn nonce() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Не удалось начать вход.")?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(bytes))
}

fn callback(line: &str, state: &str) -> Option<Result<String>> {
    let path = line.strip_prefix("GET ")?.split_whitespace().next()?;
    let query = path.strip_prefix("/callback?")?;
    let params: std::collections::HashMap<_, _> =
        url::form_urlencoded::parse(query.as_bytes()).collect();
    if params.get("state")? != state {
        return None;
    }
    Some(
        params
            .get("code")
            .filter(|code| !code.is_empty())
            .map(|code| code.to_string())
            .ok_or("SoundCloud не подтвердил вход."),
    )
}

impl SoundCloud {
    pub fn cache_id(&self) -> Option<String> {
        self.session.as_ref().map(|session| {
            if let Some(cache) = &session.cache {
                return cache.clone();
            }
            BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(format!(
                "aftertone-local-library:{}",
                session.refresh_token
            )))
        })
    }
    pub fn connected(&self) -> bool {
        self.session.is_some()
    }

    pub fn begin_login(&mut self) -> Result<Value> {
        let keys = self
            .credentials
            .as_ref()
            .ok_or("Сначала добавь ключи Artist Pro.")?;
        self.pending = None;
        let listener = TcpListener::bind("127.0.0.1:49173")
            .map_err(|_| "Порт 49173 занят. Закрой второй экземпляр Aftertone и повтори вход.")?;
        listener.set_nonblocking(true).map_err(|_| NETWORK_ERROR)?;
        let verifier = nonce()?;
        let state = nonce()?;
        let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut url = Url::parse("https://secure.soundcloud.com/authorize").unwrap();
        url.query_pairs_mut().extend_pairs([
            ("client_id", keys.id.as_str()),
            ("redirect_uri", REDIRECT),
            ("response_type", "code"),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("state", state.as_str()),
        ]);
        open::that_detached(url.as_str()).map_err(|_| "Не удалось открыть браузер.")?;
        self.pending = Some(Pending {
            listener,
            state,
            verifier,
            started: Instant::now(),
        });
        Ok(Value::Null)
    }

    pub fn cancel_login(&mut self) -> Result<Value> {
        self.pending = None;
        Ok(Value::Null)
    }

    pub fn poll_login(&mut self) -> Result<Value> {
        let pending = self.pending.take().ok_or("Вход отменён.")?;
        if pending.started.elapsed() > Duration::from_secs(300) {
            return Err("Время ожидания истекло. Повтори вход.");
        }
        match pending.listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(false).map_err(|_| NETWORK_ERROR)?;
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .map_err(|_| NETWORK_ERROR)?;
                let mut line = String::new();
                let mut reader = BufReader::new((&stream).take(16384));
                if reader.read_line(&mut line).is_ok() {
                    if let Some(result) = callback(&line, &pending.state) {
                        let outcome = result.and_then(|code| {
                            self.exchange(&[
                                ("grant_type", "authorization_code"),
                                ("code", &code),
                                ("redirect_uri", REDIRECT),
                                ("code_verifier", &pending.verifier),
                            ])
                        });
                        let text = if outcome.is_ok() {
                            "Вход выполнен. Вернись в Aftertone."
                        } else {
                            "Вход не выполнен. Подробности в Aftertone."
                        };
                        let _ = write!(
                            stream,
                            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{text}"
                        );
                        outcome?;
                        return Ok(json!(true));
                    }
                    let _ =
                        stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(_) => return Err(NETWORK_ERROR),
        }
        self.pending = Some(pending);
        Ok(json!(false))
    }

    fn exchange(&mut self, fields: &[(&str, &str)]) -> Result<()> {
        let keys = self.credentials.as_ref().ok_or(RELOGIN)?;
        let body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", &keys.id)
            .append_pair("client_secret", &keys.secret)
            .extend_pairs(fields.iter().copied())
            .finish();
        let response = self
            .client
            .post(TOKEN_URL)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Accept", "application/json")
            .body(body)
            .send()
            .map_err(|_| NETWORK_ERROR)?;
        if !response.status().is_success() {
            if response.status() == StatusCode::TOO_MANY_REQUESTS {
                return Err("Лимит входов SoundCloud. Повтори позже.");
            }
            if response.status().is_server_error() {
                return Err(NETWORK_ERROR);
            }
            if fields.contains(&("grant_type", "refresh_token")) {
                return Err(RELOGIN);
            }
            return Err("Проверь Client ID, Client Secret и Redirect URI в настройках SoundCloud.");
        }
        #[derive(Deserialize)]
        struct Grant {
            access_token: String,
            refresh_token: String,
            expires_in: u64,
        }
        let grant: Grant = response.json().map_err(|_| INVALID)?;
        let session = Session {
            cache: if fields.contains(&("grant_type", "refresh_token")) {
                self.cache_id()
            } else {
                Some(nonce()?)
            },
            access_token: grant.access_token,
            refresh_token: grant.refresh_token,
            expires: now() + grant.expires_in.min(86400),
        };
        let entry = ApiKeys {
            id: keys.id.clone(),
            secret: Zeroizing::new(serde_json::to_string(&session).map_err(|_| SAVE_ERROR)?),
        };
        CredentialStore::session()
            .write(&entry)
            .map_err(|_| SAVE_ERROR)?;
        self.session = Some(session);
        self.token = None;
        Ok(())
    }

    pub(super) fn user_token(&mut self, force: bool) -> Result<&str> {
        let session = self.session.as_ref().ok_or(RELOGIN)?;
        if force || session.expires <= now() + 45 {
            let refresh = Zeroizing::new(session.refresh_token.clone());
            self.exchange(&[("grant_type", "refresh_token"), ("refresh_token", &refresh)])?;
        }
        Ok(&self.session.as_ref().ok_or(RELOGIN)?.access_token)
    }

    fn api(&mut self, method: Method, url: Url) -> Result<Response> {
        self.api_json(method, url, None)
    }
    fn api_json(&mut self, method: Method, url: Url, payload: Option<&Value>) -> Result<Response> {
        let client = self.client.clone();
        for retry in [false, true] {
            if retry {
                self.token = None;
                if self.connected() {
                    self.user_token(true)?;
                }
            }
            let token = self.token()?;
            let mut request = client.request(method.clone(), url.clone());
            if let Some(data) = payload {
                request = request.json(data);
            }
            let response = request
                .header("Accept", "application/json")
                .header("Authorization", format!("OAuth {token}"))
                .send()
                .map_err(|_| NETWORK_ERROR)?;
            match response.status() {
                StatusCode::UNAUTHORIZED if self.credentials.is_none() => {
                    self.unauthorized = true;
                    return Err(RELOGIN);
                }
                StatusCode::UNAUTHORIZED => continue,
                StatusCode::TOO_MANY_REQUESTS => {
                    return Err("Лимит запросов SoundCloud. Повтори позже.");
                }
                StatusCode::NOT_FOUND => {
                    return Err("Запись не найдена или больше недоступна через API.");
                }
                StatusCode::FORBIDDEN if url.path().contains("/streams") => {
                    return Err(STREAM_DENIED);
                }
                StatusCode::FORBIDDEN => {
                    return Err("SoundCloud ограничил доступ к этому разделу.");
                }
                status if status.is_success() || status.is_redirection() => {
                    return Ok(response);
                }
                _ => return Err("SoundCloud не выполнил запрос. Повтори позже."),
            }
        }
        Err(RELOGIN)
    }

    pub fn logout(&mut self) -> Result<Value> {
        self.pending = None;
        let revoked = self.connected()
            && self
                .api(
                    Method::POST,
                    Url::parse(&format!("{API}/disconnect")).unwrap(),
                )
                .is_ok_and(|r| r.status().is_success());
        CredentialStore::session()
            .delete()
            .map_err(|_| "Не удалось удалить сеанс Windows.")?;
        self.session = None;
        Ok(json!({"revoked":revoked}))
    }

    pub fn profile(&mut self) -> Result<Value> {
        let data: Value = self
            .api(Method::GET, Url::parse(&format!("{API}/me")).unwrap())?
            .json()
            .map_err(|_| INVALID)?;
        Ok(json!({"name":data["username"].as_str().ok_or(INVALID)?,"avatar":data["avatar_url"]}))
    }

    pub fn collection(&mut self, kind: &str, cursor: Option<&str>) -> Result<Value> {
        let path = match kind {
            "likes" => "/me/likes/tracks",
            "playlists" => "/me/playlists",
            "saved" => "/me/likes/playlists",
            "stations" => "/me/likes/system-playlists",
            "feed" => "/me/feed/tracks",
            "recent" => "/me/recently-played/tracks",
            _ => return Err(INVALID),
        };
        let mut url = Url::parse(&format!("{API}{path}")).unwrap();
        if let Some(query) = cursor {
            url.set_query(Some(query));
        } else if kind != "recent" {
            url.query_pairs_mut().append_pair("limit", "100");
            if kind != "feed" {
                url.query_pairs_mut()
                    .append_pair("linked_partitioning", "true");
            }
            if kind == "playlists" {
                url.query_pairs_mut().append_pair("show_tracks", "false");
            }
        }
        let data: Value = self.api(Method::GET, url)?.json().map_err(|_| INVALID)?;
        collection_page(&data, path)
    }

    pub fn artists(&mut self, query: &str) -> Result<Value> {
        let mut url = Url::parse(&format!("{API}/users")).unwrap();
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("limit", "20")
            .append_pair("linked_partitioning", "true");
        let data: Value = self.api(Method::GET, url)?.json().map_err(|_| INVALID)?;
        artist_results(&data)
    }

    pub fn artist_page(
        &mut self,
        urn: &str,
        cursor: Option<&str>,
        releases: bool,
    ) -> Result<Value> {
        const LIMIT: usize = 100;
        let urn = user_urn(urn).ok_or(INVALID)?;
        let section = if releases { "playlists" } else { "tracks" };
        let path = format!("/users/{urn}/{section}");
        let mut url = Url::parse(&format!("{API}{path}")).unwrap();
        if let Some(query) = cursor {
            url.set_query(Some(query));
        } else {
            url.query_pairs_mut()
                .append_pair("limit", &LIMIT.to_string())
                .append_pair("linked_partitioning", "true");
            if releases {
                url.query_pairs_mut().append_pair("show_tracks", "false");
            } else {
                url.query_pairs_mut()
                    .append_pair("access", "playable,preview,blocked");
            }
        }
        let data: Value = self.api(Method::GET, url)?.json().map_err(|_| INVALID)?;
        let mut page = collection_page(&data, &path)?;
        // A next_href can also point past the end. Count raw rows before
        // collection_page removes unusable URLs.
        let rows = data
            .as_array()
            .or_else(|| data["collection"].as_array())
            .ok_or(INVALID)?;
        page["shortPage"] = json!(rows.len() < LIMIT);
        Ok(page)
    }

    pub fn related(&mut self, urn: &str) -> Result<Value> {
        let id = track_id(urn).ok_or(INVALID)?;
        let path = format!("/tracks/soundcloud:tracks:{id}/related");
        let mut url = Url::parse(&format!("{API}{path}")).unwrap();
        url.query_pairs_mut()
            .append_pair("access", "playable")
            .append_pair("limit", "20");
        let data: Value = self.api(Method::GET, url)?.json().map_err(|_| INVALID)?;
        collection_page(&data, &path)
    }

    pub fn playback(&mut self, link: &str, urn: Option<&str>, web: bool) -> Result<Value> {
        match self.playback_source(link, urn, web) {
            Err(reason @ (STREAM_DENIED | NO_STREAM)) => {
                Ok(json!({"denied":true,"message":reason}))
            }
            result => result,
        }
    }

    fn playback_source(&mut self, link: &str, urn: Option<&str>, web: bool) -> Result<Value> {
        let mut path = match urn.and_then(resource_path) {
            Some(path) => path,
            None => {
                let link = browser_link(link).and_then(track_link).ok_or(INVALID)?;
                let mut url = Url::parse(&format!("{API}/resolve")).unwrap();
                url.query_pairs_mut().append_pair("url", link.as_str());
                let response = self.api(Method::GET, url)?;
                let target = location(&response)?;
                let (kind, id) = target
                    .path()
                    .trim_matches('/')
                    .split_once('/')
                    .ok_or(INVALID)?;
                let id = id.replace("%3A", ":").replace("%3a", ":");
                let path = resource_path(&id).ok_or(INVALID)?;
                if kind == "playlists" && track_id(&id).is_some() {
                    format!("/playlists/soundcloud:playlists:{id}")
                } else {
                    path
                }
            }
        };
        let is_track = path.starts_with("/tracks/");
        let resolved = path.strip_prefix("/tracks/").map(str::to_owned);
        let mut metadata = Value::Null;
        if is_track && urn.is_none() {
            if let Ok(response) =
                self.api(Method::GET, Url::parse(&format!("{API}{path}")).unwrap())
            {
                if let Ok(data) = response.json::<Value>() {
                    let page = collection_page(&json!([data]), &path)?;
                    metadata = page["tracks"][0].clone();
                }
            }
        }
        if is_track {
            path.push_str("/streams");
        } else if path.starts_with("/playlists/") {
            path.push_str("/tracks");
        }
        let mut url = Url::parse(&format!("{API}{path}")).unwrap();
        if !is_track {
            url.query_pairs_mut().append_pair(
                "access",
                if web {
                    "playable,preview,blocked"
                } else {
                    "playable"
                },
            );
        }
        let response = self.api(Method::GET, url)?;
        let data: Value = response.json().map_err(|_| INVALID)?;
        if !is_track {
            let items = data.get("tracks").unwrap_or(&data);
            return collection_page(items, &path);
        }
        let mut failure = NO_STREAM;
        let mut rejected = None;
        for key in ["hls_aac_160_url", "hls_aac_96_url", "hls_mp3_128_url"] {
            let Some(source) = data[key].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            match self.stream_url(source) {
                Ok(stream) if cdn(&stream) => {
                    return Ok(
                        json!({"stream":stream.as_str(),"urn":resolved,"metadata":metadata}),
                    );
                }
                Ok(stream) => rejected = stream.domain().map(str::to_owned),
                Err(message) => failure = message,
            }
        }
        if let Some(host) = rejected {
            return Ok(json!({"unsupportedHost":host}));
        }
        Err(failure)
    }

    fn stream_url(&mut self, source: &str) -> Result<Url> {
        let mut url = Url::parse(API).unwrap().join(source).map_err(|_| INVALID)?;
        for _ in 0..4 {
            if url.origin().ascii_serialization() != API {
                return Ok(url);
            }
            if !url.path().starts_with("/tracks/")
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err(INVALID);
            }
            let response = self.api(Method::GET, url)?;
            url = location(&response)?;
        }
        Ok(url)
    }

    pub fn read_playlist(&mut self, urn: &str) -> Result<Value> {
        if !self.connected() {
            return Err(RELOGIN);
        }
        let mut url = playlist_url(urn)?;
        url.query_pairs_mut().append_pair("show_tracks", "true");
        let data: Value = self.api(Method::GET, url)?.json().map_err(|_| INVALID)?;
        let tracks = data["tracks"].as_array().ok_or(INVALID)?;
        let page = collection_page(&data["tracks"], "/playlist/tracks")?;
        if data["track_count"]
            .as_u64()
            .is_some_and(|n| n != tracks.len() as u64)
            || page["tracks"].as_array().ok_or(INVALID)?.len() != tracks.len()
            || page["tracks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["urn"].as_str().and_then(track_id).is_none())
        {
            return Err(
                "Не все треки доступны. Редактирование отключено, чтобы сохранить весь плейлист.",
            );
        }
        Ok(
            json!({"title":data["title"],"tracks":page["tracks"],"public":data["sharing"]=="public"}),
        )
    }
    pub fn save_playlist(
        &mut self,
        urn: Option<&str>,
        title: &str,
        tracks: &[String],
        original: Option<&[String]>,
        original_title: Option<&str>,
        public: bool,
    ) -> Result<Value> {
        if !self.connected() {
            return Err(RELOGIN);
        }
        let mut payload = playlist_body(title, tracks)?;
        let (method, url) = if let Some(key) = urn {
            let live = self.read_playlist(key)?;
            let ids: Vec<_> = live["tracks"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .map(|t| t["urn"].as_str().unwrap_or("").to_owned())
                .collect();
            if Some(ids.as_slice()) != original || live["title"].as_str() != original_title {
                return Err("Плейлист изменился на SoundCloud. Открой его заново.");
            }
            (Method::PUT, playlist_url(key)?)
        } else {
            payload["playlist"]["sharing"] = json!(if public { "public" } else { "private" });
            (
                Method::POST,
                Url::parse(&format!("{API}/playlists")).unwrap(),
            )
        };
        let res = self.api_json(method, url, Some(&payload))?;
        if !res.status().is_success() {
            return Err(INVALID);
        }
        let result = res.json::<Value>().unwrap_or(Value::Null);
        let id = result["urn"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| urn.map(str::to_owned))
            .or_else(|| {
                result["id"]
                    .as_u64()
                    .map(|n| format!("soundcloud:playlists:{n}"))
            });
        Ok(json!({"urn":id}))
    }
    pub fn like(&mut self, url: &str, urn: Option<String>, liked: bool) -> Result<Value> {
        if !self.connected() {
            return Err(RELOGIN);
        }
        let link = browser_link(url)
            .and_then(track_link)
            .ok_or("Выбери отдельный трек.")?;
        let id = match urn.as_deref().and_then(track_id) {
            Some(id) => id.to_owned(),
            None => {
                let mut resolve = Url::parse(&format!("{API}/resolve")).unwrap();
                resolve.query_pairs_mut().append_pair("url", link.as_str());
                let response = self.api(Method::GET, resolve)?;
                let target = response
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| Url::parse(s).ok())
                    .ok_or(INVALID)?;
                target
                    .path()
                    .strip_prefix("/tracks/")
                    .and_then(track_id)
                    .ok_or("Лайки доступны для отдельных треков.")?
                    .to_owned()
            }
        };
        let action = if liked { Method::POST } else { Method::DELETE };
        let response = self.api(
            action,
            Url::parse(&format!("{API}/likes/tracks/soundcloud:tracks:{id}")).unwrap(),
        )?;
        if !response.status().is_success() {
            return Err(INVALID);
        }
        Ok(json!(liked))
    }
}

fn location(response: &Response) -> Result<Url> {
    response
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| response.url().join(s).ok())
        .ok_or(INVALID)
}

fn cdn(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some_and(|host| {
            host.ends_with(".sndcdn.com")
                || host.ends_with(".soundcloud.cloud")
                || host == "sndcdn.com"
        })
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
}

fn playlist_url(urn: &str) -> Result<Url> {
    let id = urn
        .strip_prefix("soundcloud:playlists:")
        .and_then(track_id)
        .ok_or(INVALID)?;
    Url::parse(&format!("{API}/playlists/soundcloud:playlists:{id}")).map_err(|_| INVALID)
}
fn playlist_body(title: &str, tracks: &[String]) -> Result<Value> {
    if title.trim().is_empty() || title.chars().count() > 100 || tracks.len() > 500 {
        return Err("Проверь название и количество треков (до 500).");
    }
    let mut ids = Vec::new();
    for urn in tracks {
        let id = track_id(urn)
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or(INVALID)?;
        ids.push(json!({"id":id}));
    }
    Ok(json!({"playlist":{"title":title.trim(),"tracks":ids}}))
}
fn resource_path(urn: &str) -> Option<String> {
    if let Some(id) = track_id(urn) {
        return Some(format!("/tracks/soundcloud:tracks:{id}"));
    }
    for kind in ["playlists", "system-playlists"] {
        if let Some(id) = urn.strip_prefix(&format!("soundcloud:{kind}:")) {
            if !id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b':' | b'_'))
            {
                return Some(format!("/{kind}/{urn}"));
            }
        }
    }
    None
}

fn track_id(value: &str) -> Option<&str> {
    let id = value.strip_prefix("soundcloud:tracks:").unwrap_or(value);
    (!id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())).then_some(id)
}

fn user_urn(value: &str) -> Option<&str> {
    let id = value.strip_prefix("soundcloud:users:")?;
    (!id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())).then_some(value)
}

fn artist_results(data: &Value) -> Result<Value> {
    let items = data
        .as_array()
        .or_else(|| data["collection"].as_array())
        .ok_or(INVALID)?;
    let artists:Vec<_>=items.iter().filter_map(|item|{
        if item["track_count"].as_u64()==Some(0){return None}
        let urn=user_urn(item["urn"].as_str()?)?;
        let url=browser_link(item["permalink_url"].as_str()?)?;
        Some(json!({"urn":urn,"name":item["username"].as_str()?,"url":url.as_str(),
            "avatar":item["avatar_url"],"followers":item["followers_count"],"count":item["track_count"],"releaseCount":item["playlist_count"]}))
    }).collect();
    Ok(json!(artists))
}

fn collection_page(data: &Value, path: &str) -> Result<Value> {
    let items = data
        .as_array()
        .or_else(|| data["collection"].as_array())
        .ok_or(INVALID)?;
    let tracks:Vec<_>=items.iter().filter_map(|entry|{
        let item=entry.get("origin").unwrap_or(entry);
        let mut url=browser_link(item["permalink_url"].as_str()?)?;
        url.set_query(None);
        url.set_fragment(None);
        let set=path.ends_with("playlists") || item["kind"]=="playlist";
        let hints=item["description"].as_str().unwrap_or("").split_whitespace()
            .filter(|s|s.starts_with('#') && s.len()<55).take(16).collect::<Vec<_>>().join(" ");
        let mut track=json!({"title":item["title"].as_str()?,"artist":item["user"]["username"],"artistUrn":item["user"]["urn"],"artistAvatar":item["user"]["avatar_url"],"url":url.as_str(),
            "hints":hints,"bpm":item["bpm"],"genre":item["genre"], "tags":item["tag_list"], "likedAt":item["liked_at"],"addedAt":entry["liked_at"].as_str().or_else(||entry["added_at"].as_str()).or_else(||if path=="/me/playlists" || entry.get("origin").is_some(){entry["created_at"].as_str()}else{None}),
            "access":item["access"],"duration":item["duration"],"urn":item["urn"],"artwork":item["artwork_url"],"isSet":set});
        if set {
            let kind = item["set_type"].as_str().filter(|v|!v.is_empty()).or_else(||item["playlist_type"].as_str()).unwrap_or("");
            track["releaseType"] = if item["is_album"]==true && (kind.is_empty() || kind.eq_ignore_ascii_case("playlist")) {"album"} else {kind}.into();
            track["trackCount"]=item["track_count"].clone();
            track["released"]=item["release_date"].as_str().or_else(||item["created_at"].as_str()).into();
        }
        Some(track)
    }).collect();
    let next = data["next_href"]
        .as_str()
        .and_then(|s| Url::parse(s).ok())
        .filter(|url| url.path() == path && url.host_str() == Some("api.soundcloud.com"))
        .map(|url| {
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(url.query_pairs().filter(|(k, _)| {
                    !matches!(
                        k.as_ref(),
                        "oauth_token" | "access_token" | "client_id" | "client_secret"
                    )
                }))
                .finish()
        })
        .filter(|s| !s.is_empty());
    Ok(json!({"tracks":tracks,"next":next}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn playlist_edits_preserve_order() {
        assert!(playlist_url("soundcloud:playlists:../me").is_err());
        assert!(playlist_url("soundcloud:tracks:1").is_err());
        let body = playlist_body(
            " New ",
            &["soundcloud:tracks:23".into(), "soundcloud:tracks:5".into()],
        )
        .unwrap();
        assert_eq!(body["playlist"]["tracks"], json!([{"id":23},{"id":5}]));
        assert!(playlist_body("", &[]).is_err());
        assert!(playlist_body("Test", &["/me".into()]).is_err());
    }
    #[test]
    fn release_types_and_dates() {
        let data = json!({"collection":[{"permalink_url":"https://soundcloud.com/demo/sets/first","title":"First","set_type":"ep","track_count":5,"release_date":"2025-03-04"},{"permalink_url":"https://soundcloud.com/demo/sets/second","title":"Second","is_album":true}]});
        let page = collection_page(&data, "/users/soundcloud:users:11/playlists").unwrap();
        assert_eq!(page["tracks"][0]["releaseType"], "ep");
        assert_eq!(page["tracks"][0]["trackCount"], 5);
        assert_eq!(page["tracks"][0]["released"], "2025-03-04");
        assert_eq!(page["tracks"][1]["releaseType"], "album");
    }
    #[test]
    fn artists_and_paths() {
        assert_eq!(user_urn("soundcloud:users:11/../../me"), None);
        assert_eq!(user_urn("soundcloud:tracks:1"), None);
        let sample = json!({"collection":[{"username":"Example","urn":"soundcloud:users:11","permalink_url":"https://soundcloud.com/test","track_count":1},{"username":"Other","urn":"soundcloud:users:2","permalink_url":"https://soundcloud.com/other","track_count":0}]});
        let artists = artist_results(&sample).unwrap();
        assert_eq!(artists.as_array().unwrap().len(), 1);
        assert_eq!(artists[0]["name"], "Example");
        assert_eq!(artist_results(&sample["collection"]).unwrap(), artists);
    }
    #[test]
    fn streaming_domains() {
        for host in [
            "playback.media-streaming.soundcloud.cloud",
            "cf-hls-media.sndcdn.com",
            "sndcdn.com",
        ] {
            assert!(cdn(&Url::parse(&format!("https://{host}/list")).unwrap()));
        }
        for url in [
            "https://soundcloud.cloud.invalid/list",
            "http://playback.media-streaming.soundcloud.cloud/a",
            "https://user@a.sndcdn.com/a",
            "https://a.sndcdn.com:9999/x",
        ] {
            assert!(!cdn(&Url::parse(url).unwrap()));
        }
    }
    #[test]
    fn liked_metadata() {
        let data = json!({"collection":[{"permalink_url":"https://soundcloud.com/user/song","title":"Song","genre":"Jazz","bpm":82,"tag_list":"chill","liked_at":"2019/01/16 12:00:00 +0000"}]});
        let page = collection_page(&data, "/me/likes/tracks").unwrap();
        assert_eq!(page["tracks"][0]["likedAt"], "2019/01/16 12:00:00 +0000");
        assert_eq!(page["tracks"][0]["genre"], "Jazz");
        assert_eq!(page["tracks"][0]["bpm"], 82);
        assert_eq!(page["tracks"][0]["tags"], "chill");
    }
    #[test]
    fn playback_paths() {
        assert_eq!(
            resource_path("soundcloud:tracks:99").unwrap(),
            "/tracks/soundcloud:tracks:99"
        );
        assert!(resource_path("soundcloud:playlists:../../me").is_none());
        assert!(cdn(
            &Url::parse("https://cf-hls-media.sndcdn.com/list").unwrap()
        ));
        assert!(!cdn(
            &Url::parse("https://sndcdn.com.example.com/list").unwrap()
        ));
    }
    #[test]
    fn login_state() {
        assert_eq!(
            callback("GET /callback?code=a&state=wrong HTTP/1.1", "ok"),
            None
        );
        assert_eq!(
            callback("GET /callback?code=a%2Bb&state=ok HTTP/1.1", "ok"),
            Some(Ok("a+b".into()))
        );
        assert!(
            callback("GET /callback?error=denied&state=ok HTTP/1.1", "ok")
                .unwrap()
                .is_err()
        );
    }
    #[test]
    fn feed_and_cursor() {
        let data = json!({"collection":[{"origin":{"title":"Song","permalink_url":"https://soundcloud.com/user/song?x=3"}},{"origin":{"permalink_url":"https://invalid.example"}}],"next_href":"https://api.soundcloud.com/me/feed/tracks?cursor=a&oauth_token=b"});
        let page = collection_page(&data, "/me/feed/tracks").unwrap();
        assert_eq!(page["next"], "cursor=a");
        assert_eq!(page["tracks"].as_array().unwrap().len(), 1);
        assert_eq!(page["tracks"][0]["url"], "https://soundcloud.com/user/song");
        assert_eq!(track_id("soundcloud:tracks:44"), Some("44"));
        assert_eq!(track_id("44/5"), None);
    }
}
