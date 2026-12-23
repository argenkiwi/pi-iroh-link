//! iroh in the browser for the link page: an endpoint that dials the Pi, and its streams. The protocol on the streams is
//! JavaScript's (`link.js`), as in `../wire.mjs`; nothing here knows it. Browsers reach a Pi through a relay alone.

use std::str::FromStr;

use iroh::endpoint::{Connection, Endpoint, RecvStream, SendStream, VarInt, presets};
use iroh::{RelayMode, RelayUrl, SecretKey};
use iroh_tickets::endpoint::EndpointTicket;
use js_sys::Uint8Array;
use tokio::sync::{Mutex, watch};
use wasm_bindgen::prelude::*;

fn fail(error: impl std::fmt::Display) -> JsError {
	JsError::new(&format!("{error:#}"))
}

#[wasm_bindgen(start)]
pub fn start() {
	console_error_panic_hook::set_once();
}

/// `bytes` out of Brotli, the one compression Pi offers: few browsers' `DecompressionStream` knows it.
#[wasm_bindgen]
pub fn unbrotli(bytes: &[u8]) -> Result<Vec<u8>, JsError> {
	let mut out = Vec::with_capacity(bytes.len() * 4);
	brotli_decompressor::BrotliDecompress(&mut &bytes[..], &mut out).map_err(fail)?;
	Ok(out)
}

/// This device's endpoint.
#[wasm_bindgen]
pub struct Device(Endpoint);

#[wasm_bindgen]
impl Device {
	/// An endpoint with secret key `key` (32 bytes) on `relays` (URLs separated by commas; empty: n0's public ones).
	pub async fn bind(key: Vec<u8>, relays: String) -> Result<Device, JsError> {
		let key: [u8; 32] = key.try_into().map_err(|_| JsError::new("a key is 32 bytes"))?;
		let mut builder = Endpoint::builder(presets::N0).secret_key(SecretKey::from_bytes(&key));
		if !relays.is_empty() {
			let urls = relays.split(',').map(|url| RelayUrl::from_str(url.trim()));
			builder = builder.relay_mode(RelayMode::custom(urls.collect::<Result<Vec<_>, _>>().map_err(fail)?));
		}
		Ok(Device(builder.bind().await.map_err(fail)?))
	}

	/// Connects to the endpoint `ticket` names, speaking `alpn`.
	pub async fn connect(&self, ticket: String, alpn: String) -> Result<Link, JsError> {
		let ticket = EndpointTicket::from_str(&ticket).map_err(fail)?;
		let addr = ticket.endpoint_addr().clone();
		Ok(Link(self.0.connect(addr, alpn.as_bytes()).await.map_err(fail)?))
	}

	pub async fn close(&self) {
		self.0.close().await;
	}
}

/// A connection to the Pi.
#[wasm_bindgen]
pub struct Link(Connection);

#[wasm_bindgen]
impl Link {
	pub async fn open(&self) -> Result<Stream, JsError> {
		let (send, recv) = self.0.open_bi().await.map_err(fail)?;
		Ok(Stream {
			send: Mutex::new(send),
			recv: Mutex::new(recv),
			send_ended: watch::channel(false).0,
			recv_ended: watch::channel(false).0,
		})
	}

	/// Settles once the connection ended, with why.
	pub async fn closed(&self) -> String {
		self.0.closed().await.to_string()
	}

	pub fn close(&self) {
		self.0.close(VarInt::from_u32(0), b"done");
	}
}

/// One stream, both ways. `reset` and `stop` also end a write or a read still waiting.
#[wasm_bindgen]
pub struct Stream {
	send: Mutex<SendStream>,
	recv: Mutex<RecvStream>,
	send_ended: watch::Sender<bool>,
	recv_ended: watch::Sender<bool>,
}

/// Settles once `ended` turned true.
async fn ended(ended: &watch::Sender<bool>) {
	let _ = ended.subscribe().wait_for(|now| *now).await;
}

#[wasm_bindgen]
impl Stream {
	pub async fn write(&self, bytes: Vec<u8>) -> Result<(), JsError> {
		let mut send = self.send.lock().await;
		tokio::select! {
			biased;
			() = ended(&self.send_ended) => Err(JsError::new("the stream was reset")),
			done = send.write_all(&bytes) => done.map_err(fail),
		}
	}

	pub async fn finish(&self) -> Result<(), JsError> {
		self.send.lock().await.finish().map_err(fail)
	}

	pub async fn reset(&self) {
		self.send_ended.send_replace(true);
		let _ = self.send.lock().await.reset(VarInt::from_u32(1));
	}

	/// The next bytes, at most `max`; `undefined` at the stream's end.
	pub async fn read(&self, max: usize) -> Result<Option<Uint8Array>, JsError> {
		let mut recv = self.recv.lock().await;
		tokio::select! {
			biased;
			() = ended(&self.recv_ended) => Err(JsError::new("the stream was stopped")),
			chunk = recv.read_chunk(max) => Ok(chunk.map_err(fail)?.map(|bytes| Uint8Array::from(&bytes[..]))),
		}
	}

	pub async fn stop(&self) {
		self.recv_ended.send_replace(true);
		let _ = self.recv.lock().await.stop(VarInt::from_u32(1));
	}
}
