#[cfg(not(target_os = "linux"))]
compile_error!("The Pageway SSH gateway currently targets Linux only.");

mod web_tls;

use std::net::{IpAddr, SocketAddr};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, ensure};
use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    host: IpAddr,
    port: u16,
    detection_ms: f64,
}

impl Endpoint {
    fn address(&self) -> Result<SocketAddr> {
        ensure!(
            self.host.is_loopback() && self.port != 0,
            "SSH endpoint must be a local loopback listener"
        );
        Ok(SocketAddr::new(self.host, self.port))
    }
}

struct Options {
    listen: SocketAddr,
    endpoint: PathBuf,
    static_dir: PathBuf,
    cert_dir: PathBuf,
}

fn parse_args() -> Result<Options> {
    let mut options = Options {
        listen: std::env::var("PAGEWAY_LISTEN")
            .unwrap_or_else(|_| "0.0.0.0:7173".to_owned())
            .parse()?,
        endpoint: "/run/pageway-ssh-endpoint.json".into(),
        static_dir: "/usr/share/pageway-ssh/web".into(),
        cert_dir: "/var/lib/pageway-ssh".into(),
    };
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        let value = arguments
            .next()
            .ok_or_else(|| anyhow!("{argument} requires a value"))?;
        match argument.as_str() {
            "--listen" => options.listen = value.parse().context("invalid listen address")?,
            "--endpoint" => options.endpoint = value.into(),
            "--static" => options.static_dir = value.into(),
            "--cert-dir" => options.cert_dir = value.into(),
            _ => return Err(anyhow!("unknown argument: {argument}")),
        }
    }
    Ok(options)
}

fn read_endpoint(path: &std::path::Path) -> Result<Endpoint> {
    let file = std::fs::File::open(path)
        .context("read startup SSH endpoint; run the root detection step first")?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && metadata.uid() == 0 && metadata.permissions().mode() & 0o022 == 0,
        "SSH endpoint file must be a root-owned, non-writable regular file"
    );
    ensure!(metadata.len() <= 4096, "SSH endpoint file is too large");
    let endpoint: Endpoint = serde_json::from_reader(std::io::Read::take(file, 4097))
        .context("invalid startup SSH endpoint")?;
    endpoint.address()?;
    Ok(endpoint)
}

#[derive(Clone)]
struct AppState {
    endpoint: Endpoint,
    static_dir: PathBuf,
    trust: Arc<web_tls::TrustInfo>,
    tls: bool,
    peer: SocketAddr,
    sessions: Arc<Semaphore>,
    shutdown: CancellationToken,
}

fn root_filename(tls: bool, peer: IpAddr, query: Option<&str>) -> &'static str {
    let limited = query.is_some_and(|query| query.split('&').any(|part| part == "limited=1"));
    if !tls && !peer.is_loopback() && !limited {
        "trust.html"
    } else {
        "index.html"
    }
}

fn same_host_origin(headers: &HeaderMap) -> bool {
    // A reverse proxy may terminate TLS, so the backend transport cannot determine the page scheme.
    if headers.get_all(header::ORIGIN).iter().count() != 1
        || headers.get_all(header::HOST).iter().count() != 1
    {
        return false;
    }
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<axum::http::uri::Authority>().ok())
    else {
        return false;
    };
    let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<Uri>().ok())
    else {
        return false;
    };
    let default_port = match origin.scheme_str() {
        Some("http") => 80,
        Some("https") => 443,
        _ => return false,
    };
    let Some(authority) = origin.authority() else {
        return false;
    };
    if !matches!(origin.path(), "" | "/")
        || origin.query().is_some()
        || host.as_str().contains('@')
        || authority.as_str().contains('@')
        || !host.host().eq_ignore_ascii_case(authority.host())
    {
        return false;
    }
    let origin_port = authority.port_u16().unwrap_or(default_port);
    host.port_u16().unwrap_or(default_port) == origin_port
}

fn app(state: AppState) -> Router {
    Router::new()
        .route("/", get(root))
        .route("/ssh", get(ssh))
        .route("/pageway/endpoint", get(|State(state): State<AppState>| async move { Json(state.endpoint) }))
        .route("/pageway/ping", get(|| async { StatusCode::NO_CONTENT }))
        .route("/pageway/trust.json", get(|State(state): State<AppState>| async move {
            Json(serde_json::json!({"host": state.trust.host, "fingerprint": state.trust.fingerprint}))
        }))
        .route("/pageway/ca.der", get(|State(state): State<AppState>| async move {
            download(state.trust.ca_der.clone(), "application/x-x509-ca-cert", "Pageway-SSH.cer")
        }))
        .route("/pageway/ca.cer", get(|State(state): State<AppState>| async move {
            download(state.trust.ca_pem.as_bytes().to_vec(), "application/x-x509-ca-cert", "Pageway-SSH.cer")
        }))
        .route("/pageway/ca.cmd", get(|State(state): State<AppState>| async move {
            download(state.trust.windows_command().into_bytes(), "application/octet-stream", "Pageway-SSH-Trust.cmd")
        }))
        .route("/pageway/ca.mobileconfig", get(|State(state): State<AppState>| async move {
            download(state.trust.mobileconfig().into_bytes(), "application/x-apple-aspen-config", "Pageway-SSH.mobileconfig")
        }))
        .fallback_service(ServeDir::new(&state.static_dir))
        .layer(SetResponseHeaderLayer::overriding(header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")))
        .layer(SetResponseHeaderLayer::overriding(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")))
        .layer(SetResponseHeaderLayer::overriding(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")))
        .with_state(state)
}

async fn root(State(state): State<AppState>, uri: Uri) -> Response {
    let filename = root_filename(state.tls, state.peer.ip(), uri.query());
    match tokio::fs::read_to_string(state.static_dir.join(filename)).await {
        Ok(html) => ([(header::CACHE_CONTROL, "no-store")], Html(html)).into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Pageway SSH web files are unavailable.",
        )
            .into_response(),
    }
}

fn download(body: Vec<u8>, content_type: &'static str, filename: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")).unwrap(),
            ),
        ],
        body,
    )
        .into_response()
}

async fn ssh(
    State(state): State<AppState>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if !same_host_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if state.shutdown.is_cancelled() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let Ok(permit) = state.sessions.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let address = match state.endpoint.address() {
        Ok(address) => address,
        Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    let upstream = match timeout(Duration::from_secs(2), TcpStream::connect(address)).await {
        Ok(Ok(stream)) => stream,
        _ => return (StatusCode::BAD_GATEWAY, "The selected local SSH listener is unavailable; restart Pageway after changing SSH ports.").into_response(),
    };
    upgrade
        .max_message_size(65536)
        .max_frame_size(65536)
        .write_buffer_size(32768)
        .max_write_buffer_size(131072)
        .on_upgrade(move |socket| relay(socket, upstream, permit, state.shutdown))
}

async fn relay(
    socket: WebSocket,
    upstream: TcpStream,
    _permit: OwnedSemaphorePermit,
    shutdown: CancellationToken,
) {
    let (mut socket_writer, mut socket_reader) = socket.split();
    let (mut tcp_reader, mut tcp_writer) = upstream.into_split();
    let to_ssh = async {
        while let Some(message) = socket_reader.next().await {
            match message? {
                Message::Binary(bytes) => tcp_writer.write_all(&bytes).await?,
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => (),
                Message::Text(_) => return Err(anyhow!("binary frames required")),
            }
        }
        Ok::<(), anyhow::Error>(())
    };
    let from_ssh = async {
        let mut buffer = [0u8; 32768];
        loop {
            let length = tcp_reader.read(&mut buffer).await?;
            if length == 0 {
                break;
            }
            socket_writer
                .send(Message::Binary(buffer[..length].to_vec().into()))
                .await?;
        }
        Ok::<(), anyhow::Error>(())
    };
    tokio::select! {
        _ = to_ssh => (),
        _ = from_ssh => (),
        _ = shutdown.cancelled() => (),
    }
    let _ = timeout(Duration::from_secs(1), socket_writer.close()).await;
    let _ = tcp_writer.shutdown().await;
}

async fn serve_connection(
    stream: TcpStream,
    mut state: AppState,
    tls: tokio_rustls::TlsAcceptor,
) -> Result<()> {
    let mut first = [0u8; 1];
    if timeout(Duration::from_secs(5), stream.peek(&mut first)).await?? == 0 {
        return Ok(());
    }
    state.tls = first[0] == 0x16;
    if state.tls {
        let stream = timeout(Duration::from_secs(5), tls.accept(stream)).await??;
        serve_http(stream, app(state)).await
    } else {
        serve_http(stream, app(state)).await
    }
}

async fn serve_http<S>(stream: S, app: Router) -> Result<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(Duration::from_secs(10))
        .max_buf_size(65536)
        .max_headers(32)
        .serve_connection(TokioIo::new(stream), TowerToHyperService::new(app))
        .with_upgrades()
        .await
        .context("HTTP connection ended")
}

async fn shutdown_signal() {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("install SIGTERM handler");
    tokio::select! { _ = tokio::signal::ctrl_c() => (), _ = terminate.recv() => () }
}

#[tokio::main]
async fn main() -> Result<()> {
    ensure!(
        !rustix::process::geteuid().is_root(),
        "Run the gateway as an unprivileged user; only SSH startup detection needs root"
    );
    let options = parse_args()?;
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let endpoint = read_endpoint(&options.endpoint)?;
    let tls = web_tls::load_or_create(&options.cert_dir)?;
    let listener = tokio::net::TcpListener::bind(options.listen).await?;
    let shutdown = CancellationToken::new();
    let sessions = Arc::new(Semaphore::new(64));
    let connections = Arc::new(Semaphore::new(256));
    let mut tasks = tokio::task::JoinSet::new();
    let signal = shutdown_signal();
    tokio::pin!(signal);
    tracing::info!(listen = %options.listen, ssh_port = endpoint.port, detection_ms = endpoint.detection_ms, "Pageway SSH ready");
    loop {
        tokio::select! {
            _ = &mut signal => break,
            Some(_) = tasks.join_next(), if !tasks.is_empty() => (),
            accepted = listener.accept() => {
                let (stream, peer) = accepted?;
                let Ok(permit) = connections.clone().try_acquire_owned() else { continue; };
                let state = AppState { endpoint: endpoint.clone(), static_dir: options.static_dir.clone(), trust: tls.trust.clone(),
                    tls: false, peer, sessions: sessions.clone(), shutdown: shutdown.clone() };
                let acceptor = tls.acceptor.clone();
                let cancellation = shutdown.clone();
                tasks.spawn(async move {
                    let _permit = permit;
                    tokio::select! { _ = serve_connection(stream, state, acceptor) => (), _ = cancellation.cancelled() => () }
                });
            }
        }
    }
    shutdown.cancel();
    let _ = timeout(Duration::from_secs(3), async {
        while tasks.join_next().await.is_some() {}
        let _ = sessions.acquire_many(64).await;
    })
    .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_must_be_loopback_and_nonzero() {
        for (host, port, valid) in [
            ("127.0.0.1", 22273, true),
            ("::1", 22, true),
            ("192.168.1.2", 22, false),
            ("127.0.0.1", 0, false),
        ] {
            let endpoint = Endpoint {
                host: host.parse().unwrap(),
                port,
                detection_ms: 1.0,
            };
            assert_eq!(endpoint.address().is_ok(), valid);
        }
    }

    #[test]
    fn origin_matches_the_request_host_across_proxy_schemes() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("localhost:7173"));
        for origin in [
            "https://localhost:7173",
            "http://localhost:7173",
            "https://localhost:7173/",
        ] {
            headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
            assert!(same_host_origin(&headers));
        }
        for origin in [
            "null",
            "https://example.org",
            "http://localhost:7174",
            "https://localhost:7173/path",
            "https://localhost:7173/?query=1",
            "https://localhost:7173?query=1",
            "https://user@localhost:7173",
            "ws://localhost:7173",
        ] {
            headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
            assert!(!same_host_origin(&headers), "accepted {origin}");
        }
        headers.remove(header::ORIGIN);
        assert!(!same_host_origin(&headers));
        headers.append(
            header::ORIGIN,
            HeaderValue::from_static("https://localhost:7173"),
        );
        headers.append(
            header::ORIGIN,
            HeaderValue::from_static("https://localhost:7173"),
        );
        assert!(!same_host_origin(&headers));
    }

    #[test]
    fn origin_host_and_default_ports_are_normalized() {
        for (host, origin, accepted) in [
            ("Example.COM", "https://example.com", true),
            ("example.com", "https://example.com:443", true),
            ("example.com:443", "https://example.com", true),
            ("example.com", "http://example.com:80", true),
            ("example.com:80", "http://example.com", true),
            ("example.com:80", "https://example.com", false),
            ("example.com", "https://example.com:8443", false),
            ("example.com:443", "http://example.com", false),
            ("[::1]", "https://[::1]", true),
            ("[::1]:443", "https://[::1]", true),
            ("[::1]", "https://[::1]:8443", false),
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(header::HOST, HeaderValue::from_str(host).unwrap());
            headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
            assert_eq!(
                same_host_origin(&headers),
                accepted,
                "Host: {host}, Origin: {origin}"
            );
        }
    }

    #[test]
    fn root_matches_the_rdp_transport_flow() {
        let remote: IpAddr = "192.168.1.20".parse().unwrap();
        let loopback: IpAddr = "127.0.0.1".parse().unwrap();
        assert_eq!(root_filename(false, remote, None), "trust.html");
        assert_eq!(
            root_filename(false, remote, Some("limited=1")),
            "index.html"
        );
        assert_eq!(
            root_filename(false, remote, Some("from=trust&limited=1")),
            "index.html"
        );
        assert_eq!(
            root_filename(false, remote, Some("limited=10")),
            "trust.html"
        );
        assert_eq!(root_filename(false, loopback, None), "index.html");
        assert_eq!(root_filename(true, remote, None), "index.html");
    }
}
