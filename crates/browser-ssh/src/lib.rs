use russh::{
    ChannelMsg, Disconnect, client,
    keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
};
use std::{cell::RefCell, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream},
    sync::mpsc,
};
use wasm_bindgen::prelude::*;

#[derive(serde::Deserialize)]
struct Options {
    username: String,
    method: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    private_key: String,
    #[serde(default)]
    passphrase: String,
    cols: u32,
    rows: u32,
}

impl Drop for Options {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.password.zeroize();
        self.private_key.zeroize();
        self.passphrase.zeroize();
    }
}

#[derive(serde::Serialize)]
struct HostKey {
    algorithm: String,
    fingerprint: String,
    key: String,
}

#[derive(serde::Serialize)]
struct Challenge {
    name: String,
    instructions: String,
    prompts: Vec<ChallengePrompt>,
}

#[derive(serde::Serialize)]
struct ChallengePrompt {
    prompt: String,
    echo: bool,
}

enum Event {
    HostKey(HostKey),
    Challenge(Challenge),
    Wire(Vec<u8>),
    Output(Vec<u8>),
    Connected,
    Kex,
    InputReady,
    Exit(u32),
    ShellClosed,
    Error(String),
}

enum Command {
    Input(Vec<u8>),
    Resize(u32, u32),
    Rekey,
    Disconnect,
}

struct Handler {
    events: mpsc::Sender<Event>,
    trust: mpsc::Receiver<bool>,
    trusted_key: Option<String>,
}

impl client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        if matches!(server_key, PublicKeyOrCertificate::Certificate(_)) {
            return Ok(false);
        }
        let key = server_key.public_key();
        let event = HostKey {
            algorithm: key.algorithm().to_string(),
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
            key: key.to_openssh().map_err(|_| russh::Error::SendError)?,
        };
        if self.trusted_key.as_deref() == Some(event.key.as_str()) {
            return Ok(true);
        }
        let key_text = event.key.clone();
        self.events
            .send(Event::HostKey(event))
            .await
            .map_err(|_| russh::Error::SendError)?;
        let accepted = self.trust.recv().await.unwrap_or(false);
        if accepted {
            self.trusted_key = Some(key_text);
        }
        Ok(accepted)
    }

    async fn kex_done(
        &mut self,
        _: Option<&[u8]>,
        _: &russh::Names,
        _: &mut client::Session,
    ) -> Result<(), Self::Error> {
        self.events
            .send(Event::Kex)
            .await
            .map_err(|_| russh::Error::SendError)
    }
}

struct SessionParts {
    stream: DuplexStream,
    trust: mpsc::Receiver<bool>,
    answers: mpsc::Receiver<Vec<String>>,
    commands: mpsc::Receiver<Command>,
    output_ack: mpsc::Receiver<()>,
}

#[wasm_bindgen]
pub struct SshClient {
    wire: mpsc::Sender<Vec<u8>>,
    wire_ack: mpsc::Sender<()>,
    trust: mpsc::Sender<bool>,
    answers: mpsc::Sender<Vec<String>>,
    commands: mpsc::Sender<Command>,
    output_ack: mpsc::Sender<()>,
    events: mpsc::Sender<Event>,
    parts: RefCell<Option<SessionParts>>,
}

fn js_error(error: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[wasm_bindgen]
impl SshClient {
    #[wasm_bindgen(constructor)]
    pub fn new(callback: js_sys::Function) -> Self {
        console_error_panic_hook::set_once();
        let (stream, transport) = tokio::io::duplex(262144);
        let (wire, mut incoming) = mpsc::channel::<Vec<u8>>(8);
        let (wire_ack, mut sent) = mpsc::channel(1);
        let (trust, trust_rx) = mpsc::channel(1);
        let (answers, answers_rx) = mpsc::channel(1);
        let (commands, commands_rx) = mpsc::channel(32);
        let (output_ack, output_rx) = mpsc::channel(1);
        let (events, mut event_rx) = mpsc::channel(8);
        wasm_bindgen_futures::spawn_local(async move {
            while let Some(event) = event_rx.recv().await {
                let (kind, value) = match event {
                    Event::HostKey(key) => ("hostkey", serde_wasm_bindgen::to_value(&key).unwrap()),
                    Event::Challenge(challenge) => (
                        "challenge",
                        serde_wasm_bindgen::to_value(&challenge).unwrap(),
                    ),
                    Event::Wire(bytes) => {
                        ("wire", js_sys::Uint8Array::from(bytes.as_slice()).into())
                    }
                    Event::Output(bytes) => {
                        ("output", js_sys::Uint8Array::from(bytes.as_slice()).into())
                    }
                    Event::Connected => ("connected", JsValue::NULL),
                    Event::Kex => ("kex", JsValue::NULL),
                    Event::InputReady => ("input-ready", JsValue::NULL),
                    Event::Exit(code) => ("exit", JsValue::from_f64(code as f64)),
                    Event::ShellClosed => ("closed", JsValue::NULL),
                    Event::Error(message) => ("error", JsValue::from_str(&message)),
                };
                if callback
                    .call2(&JsValue::NULL, &JsValue::from_str(kind), &value)
                    .is_err()
                {
                    break;
                }
            }
        });
        let (mut reader, mut writer) = tokio::io::split(transport);
        let receive_events = events.clone();
        wasm_bindgen_futures::spawn_local(async move {
            while let Some(bytes) = incoming.recv().await {
                if let Err(error) = writer.write_all(&bytes).await {
                    let _ = receive_events.send(Event::Error(error.to_string())).await;
                    break;
                }
            }
        });
        let send_events = events.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let mut buffer = vec![0; 32768];
            loop {
                match reader.read(&mut buffer).await {
                    Ok(0) => break,
                    Ok(count) => {
                        if send_events
                            .send(Event::Wire(buffer[..count].to_vec()))
                            .await
                            .is_err()
                            || sent.recv().await.is_none()
                        {
                            break;
                        }
                    }
                    Err(error) => {
                        let _ = send_events.send(Event::Error(error.to_string())).await;
                        break;
                    }
                }
            }
        });
        Self {
            wire,
            wire_ack,
            trust,
            answers,
            commands,
            output_ack,
            events,
            parts: RefCell::new(Some(SessionParts {
                stream,
                trust: trust_rx,
                answers: answers_rx,
                commands: commands_rx,
                output_ack: output_rx,
            })),
        }
    }

    pub fn receive(&self, bytes: &[u8]) -> Result<(), JsValue> {
        if bytes.len() > 65536 {
            return Err(js_error("frame-too-large"));
        }
        self.wire.try_send(bytes.to_vec()).map_err(js_error)
    }
    pub fn acknowledge_wire(&self) -> Result<(), JsValue> {
        self.wire_ack.try_send(()).map_err(js_error)
    }
    pub fn acknowledge_output(&self) -> Result<(), JsValue> {
        self.output_ack.try_send(()).map_err(js_error)
    }
    pub fn trust(&self, accepted: bool) -> Result<(), JsValue> {
        self.trust.try_send(accepted).map_err(js_error)
    }
    pub fn answer(&self, answers: JsValue) -> Result<(), JsValue> {
        let answers: Vec<String> = serde_wasm_bindgen::from_value(answers).map_err(js_error)?;
        if answers.len() > 32 || answers.iter().any(|answer| answer.len() > 65536) {
            return Err(js_error("invalid-answer"));
        }
        self.answers.try_send(answers).map_err(js_error)
    }
    pub fn input(&self, bytes: &[u8]) -> Result<(), JsValue> {
        if bytes.len() > 32768 {
            return Err(js_error("input-too-large"));
        }
        self.commands
            .try_send(Command::Input(bytes.to_vec()))
            .map_err(js_error)
    }
    pub fn resize(&self, cols: u32, rows: u32) -> Result<(), JsValue> {
        if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
            return Err(js_error("invalid-terminal-size"));
        }
        self.commands
            .try_send(Command::Resize(cols, rows))
            .map_err(js_error)
    }
    pub fn rekey(&self) -> Result<(), JsValue> {
        self.commands.try_send(Command::Rekey).map_err(js_error)
    }
    pub fn disconnect(&self) -> Result<(), JsValue> {
        self.commands
            .try_send(Command::Disconnect)
            .map_err(js_error)
    }

    pub async fn run(&self, options: JsValue) -> Result<(), JsValue> {
        let parsed = serde_wasm_bindgen::from_value::<Options>(options.clone());
        for key in ["password", "private_key", "passphrase"] {
            js_sys::Reflect::set(&options, &JsValue::from_str(key), &JsValue::from_str(""))?;
        }
        let mut options = parsed.map_err(js_error)?;
        if options.username.len() > 256
            || options.password.len() > 65536
            || options.private_key.len() > 1048576
            || options.cols == 0
            || options.rows == 0
            || options.cols > 1000
            || options.rows > 1000
        {
            return Err(js_error("invalid-options"));
        }
        let SessionParts {
            stream,
            trust,
            mut answers,
            mut commands,
            mut output_ack,
        } = self
            .parts
            .borrow_mut()
            .take()
            .ok_or_else(|| js_error("session-already-started"))?;
        let config = client::Config {
            window_size: 262144,
            channel_buffer_size: 8,
            ..client::Config::default()
        };
        let handler = Handler {
            events: self.events.clone(),
            trust,
            trusted_key: None,
        };
        let mut session = client::connect_stream(Arc::new(config), stream, handler)
            .await
            .map_err(js_error)?;
        let authenticated = match options.method.as_str() {
            "password" => session
                .authenticate_password(&options.username, std::mem::take(&mut options.password))
                .await
                .map_err(js_error)?
                .success(),
            "key" => {
                let passphrase = if options.passphrase.is_empty() {
                    None
                } else {
                    Some(options.passphrase.as_str())
                };
                let key = russh::keys::decode_secret_key(&options.private_key, passphrase)
                    .map_err(|_| js_error("invalid-private-key-or-passphrase"))?;
                let hash = if key.algorithm().is_rsa() {
                    match session.best_supported_rsa_hash().await.map_err(js_error)? {
                        Some(Some(hash)) => Some(hash),
                        _ => return Err(js_error("rsa-sha2-required")),
                    }
                } else {
                    None
                };
                session
                    .authenticate_publickey(
                        &options.username,
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await
                    .map_err(js_error)?
                    .success()
            }
            "interactive" => {
                let mut response = session
                    .authenticate_keyboard_interactive_start(&options.username, None::<String>)
                    .await
                    .map_err(js_error)?;
                let mut rounds = 0;
                loop {
                    match response {
                        client::KeyboardInteractiveAuthResponse::Success => break true,
                        client::KeyboardInteractiveAuthResponse::Failure { .. } => break false,
                        client::KeyboardInteractiveAuthResponse::InfoRequest {
                            name,
                            instructions,
                            prompts,
                        } => {
                            rounds += 1;
                            if rounds > 32 || prompts.len() > 32 {
                                return Err(js_error("too-many-authentication-prompts"));
                            }
                            self.events
                                .send(Event::Challenge(Challenge {
                                    name,
                                    instructions,
                                    prompts: prompts
                                        .into_iter()
                                        .map(|prompt| ChallengePrompt {
                                            prompt: prompt.prompt,
                                            echo: prompt.echo,
                                        })
                                        .collect(),
                                }))
                                .await
                                .map_err(js_error)?;
                            let response_values = answers
                                .recv()
                                .await
                                .ok_or_else(|| js_error("authentication-cancelled"))?;
                            response = session
                                .authenticate_keyboard_interactive_respond(response_values)
                                .await
                                .map_err(js_error)?;
                        }
                    }
                }
            }
            _ => return Err(js_error("unknown-authentication-method")),
        };
        use zeroize::Zeroize;
        options.password.zeroize();
        options.private_key.zeroize();
        options.passphrase.zeroize();
        if !authenticated {
            return Err(js_error("authentication-failed"));
        }
        let (cols, rows) = (options.cols, options.rows);
        let mut channel = session.channel_open_session().await.map_err(js_error)?;
        channel
            .set_env(false, "LC_CTYPE", "C.UTF-8")
            .await
            .map_err(js_error)?;
        channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await
            .map_err(js_error)?;
        match channel.wait().await {
            Some(ChannelMsg::Success) => (),
            _ => return Err(js_error("pty-request-failed")),
        }
        channel.request_shell(true).await.map_err(js_error)?;
        let (mut reader, writer) = channel.split();
        let (control, mut control_rx) = mpsc::channel(4);
        let mut disconnected = false;
        let write_loop = async {
            while let Some(command) = commands.recv().await {
                match command {
                    Command::Input(bytes) => {
                        writer.data(bytes.as_slice()).await.map_err(js_error)?;
                        self.events
                            .send(Event::InputReady)
                            .await
                            .map_err(js_error)?;
                    }
                    Command::Resize(cols, rows) => writer
                        .window_change(cols, rows, 0, 0)
                        .await
                        .map_err(js_error)?,
                    command => control.send(command).await.map_err(js_error)?,
                }
            }
            Ok::<(), JsValue>(())
        };
        let read_loop = async {
            let mut ready = false;
            loop {
                tokio::select! {
                    message = reader.wait() => match message {
                        Some(ChannelMsg::Success) if !ready => {
                            ready = true;
                            self.events.send(Event::Connected).await.map_err(js_error)?;
                        }
                        Some(ChannelMsg::Failure) => return Err(js_error("shell-request-failed")),
                        Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                            self.events.send(Event::Output(data.to_vec())).await.map_err(js_error)?;
                            output_ack.recv().await.ok_or_else(|| js_error("output-consumer-closed"))?;
                        }
                        Some(ChannelMsg::ExitStatus { exit_status }) => { self.events.send(Event::Exit(exit_status)).await.map_err(js_error)?; }
                        Some(ChannelMsg::Close) | None => break,
                        _ => (),
                    },
                    command = control_rx.recv() => match command {
                        Some(Command::Rekey) => session.rekey_soon().await.map_err(js_error)?,
                        Some(Command::Disconnect) | None => {
                            disconnected = true;
                            session.disconnect(Disconnect::ByApplication, "", "").await.map_err(js_error)?;
                            break;
                        }
                        _ => (),
                    }
                }
            }
            Ok::<(), JsValue>(())
        };
        let result = tokio::select! { result = write_loop => result, result = read_loop => result };
        result?;
        if disconnected {
            return Ok(());
        }
        self.events
            .send(Event::ShellClosed)
            .await
            .map_err(js_error)?;
        loop {
            match commands.recv().await {
                Some(Command::Rekey) => session.rekey_soon().await.map_err(js_error)?,
                Some(Command::Disconnect) | None => {
                    session
                        .disconnect(Disconnect::ByApplication, "", "")
                        .await
                        .map_err(js_error)?;
                    return Ok(());
                }
                Some(_) => (),
            }
        }
    }
}
