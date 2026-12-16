//! What the Linux app and its helper say to each other. The helper is a small Windows
//! program the app starts in the game's own Wine prefix, with the game's process name as
//! its argument: the agent's pipe only exists in there.
//!
//! They talk over the helper's standard input and output, one JSON line each way: a
//! [`Request`], then its [`Reply`]. Once `Open` is answered with `Done`, everything after
//! that line is the agent's pipe itself, in both directions, until either side closes it.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    /// Loads the DLL at this Windows path into the game.
    Inject { dll: String },
    /// Connects to the agent's pipe.
    Open,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Reply {
    Done,
    /// There's no agent in the game.
    NoPipe,
    /// The agent is still busy with the connection before this one.
    Busy,
    Failed { message: String },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{decode_line, encode_line};

    #[test]
    fn requests_and_replies_round_trip() {
        for request in [Request::Inject { dll: r"C:\a b\agent.dll".into() }, Request::Open] {
            assert_eq!(decode_line::<Request>(&encode_line(&request)).unwrap(), request);
        }
        for reply in [Reply::Done, Reply::NoPipe, Reply::Busy, Reply::Failed { message: "no".into() }] {
            assert_eq!(decode_line::<Reply>(&encode_line(&reply)).unwrap(), reply);
        }
    }
}
