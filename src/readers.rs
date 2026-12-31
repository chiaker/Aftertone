use super::{AccountAction, AppEvent, Command, EventLoopProxy, reply, soundcloud::SoundCloud};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicU32, Ordering},
    mpsc,
};

struct Work {
    id: u32,
    epoch: u32,
    task: Command,
    client: SoundCloud,
}

pub struct Readers {
    workers: Vec<mpsc::SyncSender<Work>>,
    next: usize,
    epoch: Arc<AtomicU32>,
    query: Arc<AtomicU32>,
}

impl Readers {
    pub fn new(
        proxy: EventLoopProxy<AppEvent>,
        retry: std::sync::Weak<mpsc::Sender<Command>>,
    ) -> Self {
        let mut readers = Self {
            workers: vec![],
            next: 0,
            epoch: Arc::default(),
            query: Arc::default(),
        };
        for _ in 0..4 {
            let (tx, rx) = mpsc::sync_channel::<Work>(6);
            let (proxy, retry, epoch, query) = (
                proxy.clone(),
                retry.clone(),
                readers.epoch.clone(),
                readers.query.clone(),
            );
            std::thread::spawn(move || {
                for Work {
                    id,
                    epoch: g,
                    task,
                    mut client,
                } in rx
                {
                    let stale = || {
                        g != epoch.load(Ordering::Acquire)
                            || matches!(task, Command::Search { .. })
                                && id != query.load(Ordering::Acquire)
                    };
                    let mut result = if stale() {
                        Err("Запрос отменён")
                    } else {
                        read(&mut client, &task)
                    };
                    if stale() {
                        result = Err("Запрос отменён");
                    } else if client.unauthorized
                        && let Some(sender) = retry.upgrade()
                    {
                        let _ = sender.send(Command::RetryRead {
                            id,
                            epoch: g,
                            task: Box::new(task),
                        });
                        continue;
                    }
                    let _ = proxy.send_event(AppEvent::Reply(reply(id, result)));
                }
            });
            readers.workers.push(tx);
        }
        readers
    }
    pub fn accepts(cmd: &Command) -> bool {
        matches!(
            cmd,
            Command::Search { .. }
                | Command::Account {
                    action: AccountAction::Profile
                        | AccountAction::Collection { .. }
                        | AccountAction::Artists { .. }
                        | AccountAction::ArtistReleases { .. }
                        | AccountAction::ArtistTracks { .. }
                        | AccountAction::Related { .. },
                    ..
                }
        )
    }
    pub fn invalidate(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
    }
    pub fn valid(&self, g: u32) -> bool {
        g == self.epoch.load(Ordering::Acquire)
    }
    pub fn submit(
        &mut self,
        sc: &mut SoundCloud,
        task: Command,
    ) -> Result<(), (u32, &'static str)> {
        let id = match task {
            Command::Search { id, .. } | Command::Account { id, .. } => id,
            _ => unreachable!(),
        };
        let index = if matches!(task, Command::Search { .. }) {
            self.query.store(id, Ordering::Release);
            0
        } else {
            self.next = self.next % 3 + 1;
            self.next
        };
        let client = sc.reader().map_err(|e| (id, e))?;
        self.workers[index]
            .try_send(Work {
                id,
                epoch: self.epoch.load(Ordering::Acquire),
                task,
                client,
            })
            .map_err(|_| {
                (
                    id,
                    "Слишком много запросов. Повтори через несколько секунд.",
                )
            })
    }
}
pub fn read(sc: &mut SoundCloud, task: &Command) -> Result<Value, &'static str> {
    match task {
        Command::Search { query, web, .. } => sc
            .search(query, *web)
            .map(|tracks| json!({"tracks":tracks})),
        Command::Account { action, .. } => match action {
            AccountAction::Profile => sc.profile(),
            AccountAction::Collection { kind, cursor } => sc.collection(kind, cursor.as_deref()),
            AccountAction::Artists { query } => sc.artists(query),
            AccountAction::ArtistReleases { urn, cursor } => {
                sc.artist_page(urn, cursor.as_deref(), true)
            }
            AccountAction::ArtistTracks { urn, cursor } => {
                sc.artist_page(urn, cursor.as_deref(), false)
            }
            AccountAction::Related { urn } => sc.related(urn),
            _ => unreachable!(),
        },
        _ => unreachable!(),
    }
}
