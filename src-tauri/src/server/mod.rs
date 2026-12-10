//! The local HTTP server (ports of lib/hub.js and lib/server.js): same routes, response shapes, token and
//! Host checks, so the UI in media/ talks to it unchanged — in the app window or in a browser.
pub mod http;
pub mod hub;
pub mod page;
pub mod studio;

pub use hub::{start_hub, HubHandle, Hooks, Options};
