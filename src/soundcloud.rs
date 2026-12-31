use crate::credentials::ApiKeys;
use reqwest::{StatusCode, blocking::Client, header::LOCATION, redirect::Policy};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use url::Url;
mod account;
pub use account::REDIRECT;

const SEARCH_ORIGIN: &str = "https://soundcloud.com/search/sounds";
const TRACKS_URL: &str = "https://api.soundcloud.com/tracks";
const TOKEN_URL: &str = "https://secure.soundcloud.com/oauth/token";
const SHORT_HOSTS: &[&str] = &["on.soundcloud.com", "snd.sc", "soundcloud.app.goo.gl"];
const SITE_HOSTS: &[&str] = &["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"];
const NETWORK_ERROR: &str = "Не удалось связаться с SoundCloud. Проверь подключение.";

#[derive(Clone, Debug, Serialize)]
pub struct Track {
    bpm: Option<serde_json::Value>,
    genre: Option<String>,
    #[serde(alias = "tag_list")]
    tags: Option<String>,
    urn: Option<String>,
    url: String,
    title: String,
    artist: String,
    #[serde(rename = "artistUrn")]
    artist_urn: Option<String>,
    artwork: Option<String>,
    duration: u64,
}

#[derive(Deserialize)]
struct CatalogTrack {
    bpm: Option<serde_json::Value>,
    genre: Option<String>,
    #[serde(alias = "tag_list")]
    tags: Option<String>,
    urn: Option<String>,
    permalink_url: String,
    title: String,
    #[serde(default)]
    user: Option<CatalogUser>,
    artwork_url: Option<String>,
    duration: Option<u64>,
}

#[derive(Deserialize)]
struct CatalogUser {
    urn: Option<String>,
    username: String,
}

#[derive(Deserialize)]
struct CatalogPage {
    collection: Vec<CatalogTrack>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
}

struct AccessToken {
    value: String,
    expires: Instant,
}

pub struct SoundCloud {
    pub(crate) unauthorized: bool,
    pending: Option<account::Pending>,
    session: Option<account::Session>,
    client: Client,
    credentials: Option<ApiKeys>,
    token: Option<AccessToken>,
}

pub fn public_link(input: &str) -> Option<Url> {
    let input = input.trim();
    if input.len() > 2_048 {
        return None;
    }
    let url = Url::parse(input)
        .or_else(|_| Url::parse(&format!("https://{input}")))
        .ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    Some(url)
}

pub fn browser_link(input: &str) -> Option<Url> {
    let url = public_link(input)?;
    let host = url.host_str()?;
    (SITE_HOSTS.contains(&host) || SHORT_HOSTS.contains(&host)).then_some(url)
}

pub(crate) fn track_link(mut url: Url) -> Option<Url> {
    if !SITE_HOSTS.contains(&url.host_str()?) {
        return None;
    }
    let segments: Vec<_> = url.path_segments()?.collect();
    let segments = segments.strip_suffix(&[""]).unwrap_or(&segments);
    let invalid = |segment: &str| segment.is_empty() || segment.contains('%');
    let reserved = [
        "discover",
        "search",
        "stream",
        "charts",
        "you",
        "settings",
        "upload",
        "terms-of-use",
        "pages",
        "stations",
        "feed",
        "messages",
    ];
    let profile_sections = [
        "tracks",
        "albums",
        "sets",
        "likes",
        "reposts",
        "popular-tracks",
    ];
    match segments {
        [artist, title]
            if !invalid(artist)
                && !invalid(title)
                && !reserved.contains(artist)
                && !profile_sections.contains(title) => {}
        [artist, "sets", title]
            if !invalid(artist) && !invalid(title) && !reserved.contains(artist) => {}
        _ => return None,
    }
    let path = url.path().trim_end_matches('/').to_owned();
    url.set_host(Some("soundcloud.com")).ok()?;
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Some(url)
}

pub fn search_link(query: &str) -> Url {
    let mut url = Url::parse(SEARCH_ORIGIN).expect("constant search address");
    url.query_pairs_mut().append_pair("q", query);
    url
}

fn placeholder(url: &Url) -> Track {
    let mut path = url.path().split('/').filter(|part| !part.is_empty());
    let artist = path.next().unwrap_or("SoundCloud").replace('-', " ");
    let title = path.next_back().unwrap_or("SoundCloud").replace('-', " ");
    Track {
        bpm: None,
        genre: None,
        tags: None,
        urn: None,
        url: url.to_string(),
        title,
        artist,
        artist_urn: None,
        artwork: None,
        duration: 0,
    }
}

impl SoundCloud {
    pub fn new(credentials: Option<ApiKeys>) -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .user_agent(concat!("Aftertone/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(9))
            .redirect(Policy::none())
            .build()?;
        Ok(Self {
            unauthorized: false,
            pending: None,
            session: account::restore(credentials.as_ref()),
            client,
            credentials,
            token: None,
        })
    }

    pub fn resolve(&self, input: &str) -> Result<Track, &'static str> {
        let mut url = browser_link(input).ok_or("Нужна HTTPS-ссылка с SoundCloud.")?;
        for _ in 0..5 {
            if let Some(url) = track_link(url.clone()) {
                return Ok(placeholder(&url));
            }
            if !SHORT_HOSTS.contains(&url.host_str().unwrap_or_default()) {
                return Err("Вставь ссылку на отдельный трек или плейлист.");
            }
            let response = self
                .client
                .head(url.clone())
                .send()
                .map_err(|_| NETWORK_ERROR)?;
            let destination = response
                .headers()
                .get(LOCATION)
                .and_then(|location| location.to_str().ok())
                .and_then(|location| url.join(location).ok())
                .filter(|_| response.status().is_redirection())
                .and_then(|location| browser_link(location.as_str()));
            url = destination
                .ok_or("Короткая ссылка недоступна. Вставь полную ссылку SoundCloud.")?;
        }
        Err("Короткая ссылка недоступна. Вставь полную ссылку SoundCloud.")
    }

    pub fn set_credentials(&mut self, credentials: Option<ApiKeys>) {
        self.pending = None;
        self.session = account::restore(credentials.as_ref());
        self.credentials = credentials;
        self.token = None;
    }

    fn token(&mut self) -> Result<&str, &'static str> {
        if self.session.is_some() {
            return self.user_token(false);
        }
        let token_is_valid = self
            .token
            .as_ref()
            .is_some_and(|token| token.expires > Instant::now());
        if !token_is_valid {
            let keys = self.credentials.as_ref().ok_or("Ключи API не настроены.")?;
            let response = self
                .client
                .post(TOKEN_URL)
                .basic_auth(&keys.id, Some(keys.secret.as_str()))
                .header("Accept", "application/json")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body("grant_type=client_credentials")
                .send()
                .map_err(|_| NETWORK_ERROR)?;
            if !response.status().is_success() {
                return Err("SoundCloud не принял ключи API или ограничил выдачу токенов.");
            }
            let grant: TokenResponse = response
                .json()
                .map_err(|_| "SoundCloud вернул неожиданный ответ.")?;
            let lifetime = Duration::from_secs(grant.expires_in.saturating_sub(30).min(86_400));
            self.token = Some(AccessToken {
                value: grant.access_token,
                expires: Instant::now() + lifetime,
            });
        }
        Ok(&self.token.as_ref().expect("token obtained").value)
    }

    // Read workers receive a short-lived access token only. Refresh stays on the owner thread.
    pub fn reader(&mut self) -> Result<Self, &'static str> {
        let value = self.token()?.to_owned();
        Ok(Self {
            client: self.client.clone(),
            unauthorized: false,
            pending: None,
            session: None,
            credentials: None,
            token: Some(AccessToken {
                value,
                expires: Instant::now() + Duration::from_secs(60),
            }),
        })
    }
    pub fn search(&mut self, query: &str, web: bool) -> Result<Vec<Track>, &'static str> {
        let client = self.client.clone();
        let mut url = Url::parse(TRACKS_URL).expect("constant tracks address");
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair(
                "access",
                if web {
                    "playable,preview,blocked"
                } else {
                    "playable"
                },
            )
            .append_pair("limit", "60")
            .append_pair("linked_partitioning", "true");
        let request = client.get(url).header("Accept", "application/json");
        let send = |token: &str| {
            request
                .try_clone()
                .expect("search request has no body")
                .header("Authorization", format!("OAuth {token}"))
                .send()
                .map_err(|_| NETWORK_ERROR)
        };
        let mut response = send(self.token()?)?;
        if response.status() == StatusCode::UNAUTHORIZED {
            if self.credentials.is_none() {
                self.unauthorized = true;
                return Err("Требуется повторный вход");
            }
            self.token = None;
            if self.session.is_some() {
                self.user_token(true)?;
            }
            response = send(self.token()?)?;
        }
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err("SoundCloud временно ограничил поиск.");
        }
        let page: CatalogPage = response
            .error_for_status()
            .map_err(|_| "Поиск SoundCloud временно недоступен.")?
            .json()
            .map_err(|_| "SoundCloud вернул неожиданный ответ.")?;
        Ok(page
            .collection
            .into_iter()
            .filter_map(|track| {
                let url = track_link(public_link(&track.permalink_url)?)?;
                Some(Track {
                    bpm: track.bpm,
                    genre: track.genre,
                    tags: track.tags,
                    urn: track.urn,
                    url: url.to_string(),
                    title: track.title,
                    artist_urn: track.user.as_ref().and_then(|u| u.urn.clone()),
                    artist: track.user.map(|user| user.username).unwrap_or_default(),
                    artwork: track.artwork_url,
                    duration: track.duration.unwrap_or_default(),
                })
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_public_tracks_and_sets() {
        let url =
            browser_link("m.soundcloud.com/some-artist/some-track/?si=tracking#sample").unwrap();
        assert_eq!(
            track_link(url).unwrap().as_str(),
            "https://soundcloud.com/some-artist/some-track"
        );
        let url = browser_link("https://soundcloud.com/some-artist/sets/some-list").unwrap();
        assert!(track_link(url).is_some());
    }

    #[test]
    fn refuses_lookalikes_and_non_track_pages() {
        assert!(
            browser_link("https://soundcloud.com@not-soundcloud.example/artist/track").is_none()
        );
        assert!(browser_link("https://soundcloud.com.example/artist/track").is_none());
        assert!(browser_link("http://soundcloud.com/artist/track").is_none());
        for url in [
            "https://soundcloud.com/artist",
            "https://soundcloud.com/search/sounds",
        ] {
            assert!(track_link(browser_link(url).unwrap()).is_none());
        }
    }

    #[test]
    fn encodes_browser_search_as_a_query_parameter() {
        let url = search_link("эмбиент & q=другой");
        assert_eq!(
            url.query_pairs().collect::<Vec<_>>(),
            vec![("q".into(), "эмбиент & q=другой".into())]
        );
    }
}
