//! WebRTC connections for playing together on Linux, where the web view has none: the
//! distributions build WebKitGTK without it. The page drives them through these commands
//! (`src/lib/sync/nativePeer.ts` gives it the browser's API on top), and hears back on a
//! Tauri channel: JSON for what happened, raw bytes for a message from the peer.
//!
//! Each connection has one data channel, which is all playing together uses.

use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex};

use bytes::BytesMut;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::plugin::TauriPlugin;
use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent, State, Wry};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder, RTCIceCandidate, RTCIceCandidateInit, RTCIceCandidateType, RTCIceConnectionState, RTCIceGatheringState, RTCIceServer,
    RTCPeerConnectionIceEvent, RTCPeerConnectionState, RTCSessionDescription,
};

use crate::{lock, overlay};

/// How much can be on its way to a peer. Past it, `send` waits, and the page sees its
/// `bufferedAmount` grow.
const SEND_WINDOW: usize = 256 * 1024;
/// How much the page can be behind on reading. Past it, the peer is made to wait.
const UNREAD_LIMIT: usize = 1024 * 1024;
/// The header with the connection's id on a `send`, whose body is the message.
const ID_HEADER: &str = "rtc-connection";

#[derive(Debug, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
enum Event {
    Candidate(String),
    GatheringState(String),
    IceState(String),
    ConnectionState(String),
    /// The peer opened the data channel.
    DataChannel(String),
    ChannelOpen,
    ChannelClosed,
}

/// This computer's addresses on the way to the internet, with no port picked yet. A web view
/// also leaves out the other networks; the connection check counts on there being one.
fn own_addresses() -> Vec<SocketAddr> {
    // Connecting a UDP socket sends nothing: it only looks up the way.
    let toward = |any: &str, internet: &str| {
        let socket = UdpSocket::bind(any)?;
        socket.connect(internet)?;
        socket.local_addr().map(|own| SocketAddr::new(own.ip(), 0))
    };
    [toward("0.0.0.0:0", "1.1.1.1:9"), toward("[::]:0", "[2606:4700:4700::1111]:9")].into_iter().flatten().collect()
}

/// The page's side of a connection.
struct Page {
    events: Channel<InvokeResponseBody>,
    channel: Mutex<Option<Arc<dyn DataChannel>>>,
    /// Bytes the page can still be sent before it has read what it got.
    unread: Semaphore,
}

impl Page {
    fn new(events: Channel<InvokeResponseBody>) -> Self {
        Self { events, channel: Mutex::default(), unread: Semaphore::new(UNREAD_LIMIT) }
    }

    /// Nobody listens once the page is gone, and its connections close then.
    fn tell(&self, event: &Event) {
        if let Ok(json) = serde_json::to_string(event) {
            let _ = self.events.send(InvokeResponseBody::Json(json));
        }
    }

    /// Takes the connection's data channel and passes on what arrives. False if there is one.
    fn attach(self: &Arc<Self>, channel: Arc<dyn DataChannel>) -> bool {
        let mut current = lock(&self.channel);
        if current.is_some() {
            return false;
        }
        *current = Some(channel.clone());
        tokio::spawn(self.clone().read(channel));
        true
    }

    async fn read(self: Arc<Self>, channel: Arc<dyn DataChannel>) {
        while let Some(event) = channel.poll().await {
            match event {
                DataChannelEvent::OnOpen => self.tell(&Event::ChannelOpen),
                // Copies of the app only send bytes.
                DataChannelEvent::OnMessage(message) if !message.is_string => {
                    // Not reading on leaves the next messages with the peer.
                    let size = message.data.len().min(UNREAD_LIMIT) as u32;
                    let Ok(room) = self.unread.acquire_many(size).await else { break };
                    room.forget();
                    let _ = self.events.send(InvokeResponseBody::Raw(message.data.to_vec()));
                }
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
        self.tell(&Event::ChannelClosed);
    }
}

/// Passes on what happens to a connection.
struct Handler(Arc<Page>);

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(init) = event.candidate.to_json() {
            self.0.tell(&Event::Candidate(init.candidate));
        }
    }

    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        self.0.tell(&Event::GatheringState(state.to_string()));
    }

    async fn on_ice_connection_state_change(&self, state: RTCIceConnectionState) {
        self.0.tell(&Event::IceState(state.to_string()));
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        self.0.tell(&Event::ConnectionState(state.to_string()));
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let label = channel.label().await.unwrap_or_default();
        self.0.tell(&Event::DataChannel(label));
        if !self.0.attach(channel.clone()) {
            let _ = channel.close().await;
        }
    }
}

struct Connection {
    peer: Box<dyn PeerConnection>,
    page: Arc<Page>,
}

impl Connection {
    async fn open(stun_servers: Vec<String>, events: Channel<InvokeResponseBody>) -> Result<Self, String> {
        let page = Arc::new(Page::new(events));
        let configuration = RTCConfigurationBuilder::new().with_ice_servers(vec![RTCIceServer { urls: stun_servers, ..Default::default() }]).build();
        let peer = PeerConnectionBuilder::new()
            .with_configuration(configuration)
            .with_handler(Arc::new(Handler(page.clone())))
            .with_udp_addrs(own_addresses())
            .with_data_channel_send_buffer_limit(SEND_WINDOW)
            .build()
            .await
            .map_err(|e| e.to_string())?;
        Ok(Self { peer: Box::new(peer), page })
    }

    fn channel(&self) -> Result<Arc<dyn DataChannel>, String> {
        lock(&self.page.channel).clone().ok_or_else(|| "there is no data channel".into())
    }

    async fn create_data_channel(&self, label: &str) -> Result<(), String> {
        let channel = self.peer.create_data_channel(label, None).await.map_err(|e| e.to_string())?;
        if self.page.attach(channel) {
            Ok(())
        } else {
            Err("a connection has one data channel".into())
        }
    }

    /// Sets `description`, or without one, the offer or answer that comes next. Returns
    /// what was set.
    async fn set_local_description(&self, description: Option<RTCSessionDescription>) -> Result<RTCSessionDescription, String> {
        let description = match description {
            Some(description) => description,
            None if self.peer.pending_remote_description().await.is_some() => self.peer.create_answer(None).await.map_err(|e| e.to_string())?,
            None => self.peer.create_offer(None).await.map_err(|e| e.to_string())?,
        };
        self.peer.set_local_description(description.clone()).await.map_err(|e| e.to_string())?;
        Ok(description)
    }

    /// Done once there's room for more.
    async fn send(&self, message: BytesMut) -> Result<(), String> {
        let channel = self.channel()?;
        channel.send(message).await.map_err(|e| e.to_string())?;
        channel.writable().await.map_err(|e| e.to_string())
    }

    /// The browser's statistics, as far as they say how the peer is reached.
    async fn stats(&self) -> Vec<Value> {
        let Some(sctp) = self.peer.sctp().await else { return Vec::new() };
        let Ok(Some(pair)) = sctp.transport().ice_transport().get_selected_candidate_pair().await else { return Vec::new() };
        vec![
            json!({ "type": "candidate-pair", "id": "pair", "localCandidateId": "local", "remoteCandidateId": "remote", "state": "succeeded", "nominated": true }),
            json!({ "type": "local-candidate", "id": "local", "candidateType": candidate_type(pair.local()) }),
            json!({ "type": "remote-candidate", "id": "remote", "candidateType": candidate_type(pair.remote()) }),
        ]
    }

    async fn close(&self) {
        self.page.unread.close();
        let _ = self.peer.close().await;
        // The channel holds on to the connection, which holds on to the page's side.
        lock(&self.page.channel).take();
    }
}

/// What kind of address a candidate is. A peer's own address can be found by hearing from it
/// before it's looked up, and the library then keeps it as the address of a router.
fn candidate_type(candidate: &RTCIceCandidate) -> RTCIceCandidateType {
    let is_local = match candidate.address.parse() {
        Ok(IpAddr::V4(ip)) => ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_unique_local() || ip.is_unicast_link_local(),
        Err(_) => false,
    };
    if is_local {
        RTCIceCandidateType::Host
    } else {
        candidate.typ
    }
}

/// The page's open connections.
#[derive(Default)]
struct Connections(Mutex<Open>);

#[derive(Default)]
struct Open {
    last_id: u32,
    /// Which page the connections are for: counts the times it loaded.
    page: u32,
    by_id: HashMap<u32, Arc<Connection>>,
}

impl Connections {
    fn get(&self, id: u32) -> Result<Arc<Connection>, String> {
        lock(&self.0).by_id.get(&id).cloned().ok_or_else(|| "the connection is closed".into())
    }

    fn page(&self) -> u32 {
        lock(&self.0).page
    }

    /// Keeps a connection made for `page`, or gives it back if that page is gone.
    fn add(&self, page: u32, connection: Connection) -> Result<u32, Connection> {
        let mut open = lock(&self.0);
        if open.page != page {
            return Err(connection);
        }
        open.last_id += 1;
        let id = open.last_id;
        open.by_id.insert(id, Arc::new(connection));
        Ok(id)
    }

    /// Lets go of everything the page opened, as it's gone. What's returned closes it.
    fn close_all(&self) -> impl Future<Output = ()> + use<> {
        let connections = {
            let mut open = lock(&self.0);
            open.page += 1;
            std::mem::take(&mut open.by_id)
        };
        async move {
            let mut closing = JoinSet::new();
            for connection in connections.into_values() {
                closing.spawn(async move { connection.close().await });
            }
            closing.join_all().await;
        }
    }
}

#[tauri::command]
async fn open(connections: State<'_, Connections>, stun_servers: Vec<String>, events: Channel<InvokeResponseBody>) -> Result<u32, String> {
    let page = connections.page();
    let connection = Connection::open(stun_servers, events).await?;
    match connections.add(page, connection) {
        Ok(id) => Ok(id),
        Err(connection) => {
            connection.close().await;
            Err("the page is gone".into())
        }
    }
}

#[tauri::command]
async fn create_data_channel(connections: State<'_, Connections>, id: u32, label: String) -> Result<(), String> {
    connections.get(id)?.create_data_channel(&label).await
}

#[tauri::command]
async fn create_offer(connections: State<'_, Connections>, id: u32) -> Result<RTCSessionDescription, String> {
    connections.get(id)?.peer.create_offer(None).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_local_description(connections: State<'_, Connections>, id: u32, description: Option<RTCSessionDescription>) -> Result<RTCSessionDescription, String> {
    connections.get(id)?.set_local_description(description).await
}

#[tauri::command]
async fn set_remote_description(connections: State<'_, Connections>, id: u32, description: RTCSessionDescription) -> Result<(), String> {
    connections.get(id)?.peer.set_remote_description(description).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn add_ice_candidate(connections: State<'_, Connections>, id: u32, candidate: String) -> Result<(), String> {
    // A connection has one section to put it in.
    let candidate = RTCIceCandidateInit { candidate, sdp_mline_index: Some(0), ..Default::default() };
    connections.get(id)?.peer.add_ice_candidate(candidate).await.map_err(|e| e.to_string())
}

/// Sends the request's body to the peer. Done once there's room for more.
#[tauri::command]
async fn send(connections: State<'_, Connections>, request: Request<'_>) -> Result<(), String> {
    let id = request.headers().get(ID_HEADER).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("no connection given")?;
    let message = match request.body() {
        InvokeBody::Raw(bytes) => BytesMut::from(bytes.as_slice()),
        // Tauri's other way to the backend, for when its custom protocol fails.
        InvokeBody::Json(bytes) => BytesMut::from(Vec::<u8>::deserialize(bytes).map_err(|e| e.to_string())?.as_slice()),
    };
    connections.get(id)?.send(message).await
}

/// The page has read `bytes` more of what the peer sent.
#[tauri::command]
fn received(connections: State<'_, Connections>, id: u32, bytes: u32) -> Result<(), String> {
    connections.get(id)?.page.unread.add_permits(bytes as usize);
    Ok(())
}

#[tauri::command]
async fn get_stats(connections: State<'_, Connections>, id: u32) -> Result<Vec<Value>, String> {
    Ok(connections.get(id)?.stats().await)
}

#[tauri::command]
async fn close(connections: State<'_, Connections>, id: u32) -> Result<(), String> {
    let connection = lock(&connections.0).by_id.remove(&id);
    if let Some(connection) = connection {
        connection.close().await;
    }
    Ok(())
}

/// The commands, which only the overlay may call (`capabilities/rtc.json`): it's the window
/// that plays together.
pub fn init() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("rtc")
        .setup(|app, _| {
            app.manage(Connections::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![open, create_data_channel, create_offer, set_local_description, set_remote_description, add_ice_candidate, send, received, get_stats, close])
        // Reloading leaves the page no time to close them itself.
        .on_page_load(|webview, payload| {
            if webview.label() == overlay::WINDOW_LABEL && payload.event() == PageLoadEvent::Started {
                tauri::async_runtime::spawn(webview.state::<Connections>().close_all());
            }
        })
        .on_event(|app, event| {
            if let RunEvent::Exit = event {
                tauri::async_runtime::block_on(app.state::<Connections>().close_all());
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
    use tokio::time::timeout;

    use super::*;

    /// A connection as the page has it.
    struct Peer {
        connection: Connection,
        events: UnboundedReceiver<InvokeResponseBody>,
        candidates: Vec<String>,
    }

    impl Peer {
        async fn open() -> Self {
            let (tx, events) = unbounded_channel();
            let connection = Connection::open(vec![], Channel::new(move |body| tx.send(body).map_err(|_| tauri::Error::WebviewNotFound))).await.unwrap();
            Self { connection, events, candidates: Vec::new() }
        }

        async fn next(&mut self) -> InvokeResponseBody {
            timeout(Duration::from_secs(20), self.events.recv()).await.expect("nothing happened").expect("the connection is gone")
        }

        /// Reads on until `event`, keeping the candidates on the way.
        async fn until(&mut self, event: &str) -> Value {
            loop {
                let InvokeResponseBody::Json(json) = self.next().await else { panic!("a message before {event}") };
                let json: Value = serde_json::from_str(&json).unwrap();
                if json["type"] == event {
                    return json["value"].clone();
                }
                if json["type"] == "candidate" {
                    self.candidates.push(json["value"].as_str().unwrap().to_owned());
                }
            }
        }

        async fn until_gathered(&mut self) {
            while self.until("gatheringState").await != "complete" {}
        }

        async fn message(&mut self) -> Vec<u8> {
            loop {
                if let InvokeResponseBody::Raw(bytes) = self.next().await {
                    return bytes;
                }
            }
        }

        async fn add_candidates(&self, candidates: &[String]) {
            for candidate in candidates {
                let candidate = RTCIceCandidateInit { candidate: candidate.clone(), sdp_mline_index: Some(0), ..Default::default() };
                self.connection.peer.add_ice_candidate(candidate).await.unwrap();
            }
        }
    }

    /// Two connections with the data channel open between them.
    async fn connected() -> (Peer, Peer) {
        let (mut a, mut b) = (Peer::open().await, Peer::open().await);
        a.connection.create_data_channel("data").await.unwrap();
        let offer = a.connection.set_local_description(None).await.unwrap();
        b.connection.peer.set_remote_description(offer).await.unwrap();
        let answer = b.connection.set_local_description(None).await.unwrap();
        a.connection.peer.set_remote_description(answer).await.unwrap();
        a.until_gathered().await;
        b.until_gathered().await;
        a.add_candidates(&b.candidates).await;
        b.add_candidates(&a.candidates).await;
        a.until("channelOpen").await;
        assert_eq!(b.until("dataChannel").await, "data");
        b.until("channelOpen").await;
        (a, b)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn messages_arrive_whole_and_in_order_both_ways() {
        let (mut a, mut b) = connected().await;
        for i in 0..20u8 {
            a.connection.send(BytesMut::from(&vec![i; 16 * 1024][..])).await.unwrap();
            b.connection.send(BytesMut::from(&[i][..])).await.unwrap();
        }
        for i in 0..20u8 {
            assert!(b.message().await == vec![i; 16 * 1024]);
            assert_eq!(a.message().await, [i]);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn stats_say_how_the_peer_is_reached() {
        let (a, _b) = connected().await;
        let stats = a.connection.stats().await;
        let kind = |name: &str| &stats.iter().find(|s| s["type"] == name).unwrap()["candidateType"];
        assert_eq!(kind("local-candidate"), "host");
        assert_eq!(kind("remote-candidate"), "host");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_page_that_stops_reading_makes_the_peer_wait() {
        let (a, mut b) = connected().await;
        // More than everything in between holds.
        const MESSAGES: usize = 2048;
        let sending = tokio::spawn(async move {
            for _ in 0..MESSAGES {
                a.connection.send(BytesMut::from(&[0; 16 * 1024][..])).await.unwrap();
            }
            a
        });
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!sending.is_finished());
        for _ in 0..MESSAGES {
            let size = b.message().await.len();
            b.connection.page.unread.add_permits(size);
        }
        sending.await.unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_peer_hears_about_closing() {
        let (a, mut b) = connected().await;
        a.connection.close().await;
        assert!(a.connection.send(BytesMut::from(&b"late"[..])).await.is_err());
        timeout(Duration::from_secs(5), b.until("channelClosed")).await.unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn closing_ends_a_send_that_waits() {
        let (a, _b) = connected().await;
        let a = Arc::new(a.connection);
        let sender = a.clone();
        // Nobody reads at the other end, so this gets stuck.
        let sending = tokio::spawn(async move { while sender.send(BytesMut::from(&[0; 16 * 1024][..])).await.is_ok() {} });
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!sending.is_finished());
        a.close().await;
        timeout(Duration::from_secs(5), sending).await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn connections_go_with_their_page() {
        let connections = Connections::default();
        let page = connections.page();
        let id = connections.add(page, Peer::open().await.connection).ok().unwrap();
        assert!(connections.get(id).is_ok());
        connections.close_all().await;
        assert!(connections.get(id).is_err());
        // One the old page was still opening.
        assert!(connections.add(page, Peer::open().await.connection).is_err());
    }
}
