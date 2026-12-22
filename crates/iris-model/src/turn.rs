//! A conversation with tools, for the agent `iris` of a job
//! (docs/specs/2026-12-22-jobs-through-the-api.md). Anthropic only.
//!
//! [`Transcript`] holds the messages as the JSON text that goes out. It only
//! grows: the API refuses a thinking block in a changed history, and the prompt
//! cache needs the same bytes at the start of each request.

use std::collections::HashSet;
use std::time::Duration;

use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::{json, Value};

use crate::{known_price, Client, Error, Provider};

/// The time between two looks at `cancel` in [`Client::turn`].
pub const TURN_POLL: Duration = Duration::from_millis(250);

/// The prices of a model in micro-USD for one million tokens, with the prompt
/// cache of 5 minutes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnPrice {
    pub input: u64,
    pub cache_write: u64,
    pub cache_read: u64,
    pub output: u64,
    /// The factor of each price for a prompt of more than [`LONG_PROMPT`]
    /// tokens. A cache read counts as a part of the prompt.
    pub long: u64,
}

/// The largest prompt at the normal price, in tokens.
const LONG_PROMPT: u64 = 100_000;

impl TurnPrice {
    /// The prices of a model that Iris knows ([`known_price`]).
    pub fn known(model: &str) -> Option<TurnPrice> {
        let p = known_price(model)?;
        let input = p.input_micro_usd_per_mtok;
        // A cache read costs a part of the input price: 1/40, 1/20 or 1/10.
        let part = match model {
            "claude-fable-5-2" => 40,
            "claude-opus-5-6" | "claude-opus-5-5" | "claude-sonnet-5-6" | "claude-sonnet-5-5" => 20,
            _ => 10,
        };
        Some(TurnPrice {
            input,
            cache_write: input / 4 * 5,
            cache_read: input / part,
            output: p.output_micro_usd_per_mtok,
            long: if model == "claude-haiku-5-5" { 5 } else { 1 },
        })
    }

    /// The cost of `u` in micro-USD, rounded up. It saturates at `u64::MAX`.
    pub fn cost(&self, u: TurnUsage) -> u64 {
        [
            (u.input, self.input),
            (u.cache_write, self.cache_write),
            (u.cache_read, self.cache_read),
            (u.output, self.output),
        ]
        .into_iter()
        .fold(0u128, |sum, (n, price)| {
            sum.saturating_add(n as u128 * price as u128)
        })
        .saturating_mul(match u.prompt() > LONG_PROMPT {
            true => self.long as u128,
            false => 1,
        })
        .div_ceil(1_000_000)
        .min(u64::MAX as u128) as u64
    }

    /// The largest cost of a call with at most `input` input tokens and
    /// `output` output tokens. A cache write has the largest input price.
    pub fn worst(&self, input: u64, output: u64) -> u64 {
        self.cost(TurnUsage {
            cache_write: input,
            output,
            ..TurnUsage::default()
        })
    }
}

/// The tokens of one answer. The four counts do not overlap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TurnUsage {
    pub input: u64,
    pub cache_write: u64,
    pub cache_read: u64,
    pub output: u64,
}

impl TurnUsage {
    /// All input tokens.
    pub fn prompt(&self) -> u64 {
        [self.input, self.cache_write, self.cache_read]
            .into_iter()
            .fold(0, u64::saturating_add)
    }

    /// All input tokens and output tokens: the size of the conversation after
    /// the answer.
    pub fn total(&self) -> u64 {
        self.prompt().saturating_add(self.output)
    }
}

/// One tool that the model asks for. The input is data of the model: the tool
/// must check it.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// A JSON object.
    pub input: Value,
}

/// Why the model stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnStop {
    /// The model asks for the tools of [`Turn::calls`].
    Tools,
    /// The model ended its answer.
    End,
    /// The answer reached `max_tokens`.
    Truncated,
    /// The model refused.
    Refused,
    /// Another reason. The answer must not be used.
    Other,
}

/// One answer of the model.
#[derive(Clone, Debug)]
pub struct Turn {
    /// The content blocks as they came, for [`Transcript::push_answer`].
    content: Box<RawValue>,
    /// The tools to run, in order. Empty unless `stop` is [`TurnStop::Tools`].
    pub calls: Vec<ToolCall>,
    pub stop: TurnStop,
    /// `None` when a token count is missing. The provider can charge.
    pub usage: Option<TurnUsage>,
}

impl Turn {
    /// The answer has no content block. The API refuses it in a history.
    pub fn is_empty(&self) -> bool {
        self.content
            .get()
            .bytes()
            .all(|b| matches!(b, b'[' | b']') || b.is_ascii_whitespace())
    }
}

/// The conversation: the tools, the system text and the messages.
#[derive(Clone, Debug)]
pub struct Transcript {
    /// `"tools":[…],"system":"…"`
    head: String,
    /// The messages, with a comma between two of them.
    messages: String,
}

impl Transcript {
    /// A conversation with the system text, the tool definitions (a JSON list)
    /// and the first user message.
    pub fn new(system: &str, tools: &Value, first: &str) -> Self {
        Transcript {
            head: format!(r#""tools":{tools},"system":{}"#, Value::from(system)),
            messages: json!({"role": "user", "content": first}).to_string(),
        }
    }

    /// Adds an answer of the model, with no change of its content.
    pub fn push_answer(&mut self, turn: &Turn) {
        self.messages.push_str(r#",{"role":"assistant","content":"#);
        self.messages.push_str(turn.content.get());
        self.messages.push('}');
    }

    /// Adds a user message: a list of content blocks, or a text.
    pub fn push_user(&mut self, content: Value) {
        self.messages.push(',');
        self.messages
            .push_str(&json!({"role": "user", "content": content}).to_string());
    }

    /// The byte count of the tools, the system text and the messages.
    pub fn bytes(&self) -> u64 {
        (self.head.len() + self.messages.len()) as u64
    }

    fn body(&self, model: &str, max_tokens: u32) -> String {
        // Haiku 4.5 is the one known model that refuses adaptive thinking.
        let thinking = match model {
            "claude-haiku-4-5" => "",
            _ => r#""thinking":{"type":"adaptive"},"#,
        };
        format!(
            r#"{{"model":{},"max_tokens":{max_tokens},{thinking}"cache_control":{{"type":"ephemeral"}},{},"messages":[{}]}}"#,
            Value::from(model),
            self.head,
            self.messages
        )
    }
}

impl Client {
    /// Sends the conversation and gives the next answer, with at most
    /// `max_tokens` output tokens. It makes one HTTP call, with no retry, and
    /// stops the wait when `cancel` gives true, as [`Client::ask_cancel`].
    /// A cancel waits for the thread of the call: at once for an open
    /// connection, and at most the time limits of the name resolution and the
    /// connect before that (issue #1182). So no call runs after the return.
    /// [`Error::NoConnection`] says that no request went out.
    pub fn turn(
        &self,
        talk: &Transcript,
        max_tokens: u32,
        cancel: &dyn Fn() -> bool,
    ) -> Result<Turn, Error> {
        if self.config.provider != Provider::Anthropic {
            return Err(Error::Rejected {
                status: 0,
                message: "a conversation with tools needs an Anthropic model".into(),
            });
        }
        let url = format!("{}/v1/messages", self.config.base_url.trim_end_matches('/'));
        let body = talk.body(&self.config.model, max_tokens);
        self.cancelable(TURN_POLL, cancel, true, move |c| {
            let resp = c
                .sign(c.agent.post(&url))?
                .header("content-type", "application/json")
                .send(body.as_bytes())
                .map_err(|e| {
                    let text = c.scrub(e.to_string());
                    match not_sent(&e) {
                        true => Error::NoConnection(text),
                        false => Error::Transport(text),
                    }
                })?;
            drop(body);
            parse_turn(&c.read(resp)?)
        })
    }
}

/// True if the error came before the connection was there, so no byte of the
/// request went out. Each other error can come after the request.
fn not_sent(e: &ureq::Error) -> bool {
    use std::io::ErrorKind::{
        AddrNotAvailable, ConnectionRefused, HostUnreachable, NetworkUnreachable,
    };
    match e {
        ureq::Error::HostNotFound
        | ureq::Error::ConnectionFailed
        | ureq::Error::ConnectProxyFailed(_)
        | ureq::Error::Timeout(ureq::Timeout::Resolve | ureq::Timeout::Connect) => true,
        ureq::Error::Io(e) => matches!(
            e.kind(),
            ConnectionRefused | HostUnreachable | NetworkUnreachable | AddrNotAvailable
        ),
        _ => false,
    }
}

#[derive(Deserialize)]
struct Answer<'a> {
    #[serde(borrow)]
    content: &'a RawValue,
    stop_reason: Option<String>,
    usage: Option<Value>,
}

/// True if `b` is a content block: an object with a type, and with the text
/// fields of its type. A type that Iris does not know is good.
fn is_block(b: &Value) -> bool {
    let text = |names: &[&str]| names.iter().all(|n| b[*n].is_string());
    match b["type"].as_str() {
        None | Some("") => false,
        Some("text") => text(&["text"]),
        Some("thinking") => text(&["thinking", "signature"]),
        Some("redacted_thinking") => text(&["data"]),
        Some(_) => true,
    }
}

/// Reads an HTTP 200 answer. Each content block must be good. An answer with the stop `tool_use` has one or
/// more complete tool calls with different IDs, or it is an error: the caller
/// runs no tool of a bad answer.
fn parse_turn(text: &str) -> Result<Turn, Error> {
    let bad = |what: &str| Error::BadAnswer(what.to_string());
    let a: Answer = serde_json::from_str(text).map_err(|e| Error::BadAnswer(e.to_string()))?;
    let blocks: Vec<Value> =
        serde_json::from_str(a.content.get()).map_err(|_| bad("content is not a list"))?;
    if !blocks.iter().all(is_block) {
        return Err(bad("a content block with a wrong field"));
    }
    let stop = match a.stop_reason.as_deref() {
        Some("tool_use") => TurnStop::Tools,
        Some("end_turn" | "stop_sequence") => TurnStop::End,
        Some("max_tokens") => TurnStop::Truncated,
        Some("refusal") => TurnStop::Refused,
        _ => TurnStop::Other,
    };
    // Each tool call is checked before the stop reason counts.
    let mut calls = Vec::new();
    let mut ids = HashSet::new();
    for mut b in blocks {
        if b["type"] != "tool_use" {
            continue;
        }
        let word = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_string);
        let (Some(id), Some(name)) = (word(&b["id"]), word(&b["name"])) else {
            return Err(bad("a tool call with no ID or name"));
        };
        let input = b["input"].take();
        if !input.is_object() {
            return Err(bad("the input of a tool call is not an object"));
        }
        if !ids.insert(id.clone()) {
            return Err(bad("two tool calls with one ID"));
        }
        calls.push(ToolCall { id, name, input });
    }
    match stop {
        TurnStop::Tools if calls.is_empty() => return Err(bad("tool_use with no tool call")),
        TurnStop::Tools => {}
        _ => calls.clear(),
    }
    let usage = a.usage.and_then(|u| {
        let n = |name: &str| u.get(name).and_then(Value::as_u64);
        Some(TurnUsage {
            input: n("input_tokens")?,
            cache_write: n("cache_creation_input_tokens")?,
            cache_read: n("cache_read_input_tokens")?,
            output: n("output_tokens")?,
        })
    });
    Ok(Turn {
        content: a.content.to_owned(),
        calls,
        stop,
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cost_counts_each_kind_of_token() {
        let p = TurnPrice::known("claude-opus-5-6").unwrap();
        assert_eq!(
            p,
            TurnPrice {
                input: 4_000_000,
                cache_write: 5_000_000,
                cache_read: 200_000,
                output: 20_000_000,
                long: 1
            }
        );
        let u = TurnUsage {
            input: 100,
            cache_write: 1_000,
            cache_read: 10_000,
            output: 500,
        };
        assert_eq!(p.cost(u), 400 + 5_000 + 2_000 + 10_000);
        assert!(p.worst(u.input + u.cache_write + u.cache_read, u.output) >= p.cost(u));
        // One token never costs 0, and no count overflows.
        let h = TurnPrice::known("claude-haiku-5-5").unwrap();
        assert_eq!((h.cache_write, h.cache_read), (125_000, 10_000));
        assert_eq!(
            h.cost(TurnUsage {
                cache_read: 1,
                ..TurnUsage::default()
            }),
            1
        );
        // Haiku 5.5: the whole request costs 5 times as much over 100,000
        // tokens, also when a part of the prompt is a cache read.
        let long = TurnUsage {
            input: 1,
            cache_read: 100_000,
            output: 1_000,
            ..TurnUsage::default()
        };
        assert_eq!(
            h.cost(long),
            (100_000 + 1_000_000_000 + 500_000_000u64).div_ceil(200_000)
        );
        assert_eq!(h.worst(100_001, 0), 62_501);
        assert_eq!(p.worst(u64::MAX, u64::MAX), u64::MAX);
        assert_eq!(
            TurnPrice::known("claude-fable-5-2").unwrap().cache_read,
            200_000
        );
        assert_eq!(TurnPrice::known("another-model"), None);
    }

    /// A call that a cancel cannot stop, for example in a connect, has ended
    /// when `turn` returns.
    #[test]
    fn a_cancel_waits_for_the_end_of_the_call() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let c = Client::new(crate::Config::anthropic("m", crate::ApiKey::new("k")));
        for join in [true, false] {
            let ended = std::sync::Arc::new(AtomicBool::new(false));
            let e = ended.clone();
            let r = c.cancelable(Duration::from_millis(5), &|| true, join, move |_| {
                std::thread::sleep(Duration::from_millis(500));
                e.store(true, Ordering::SeqCst);
                Ok(())
            });
            assert!(matches!(r, Err(Error::Cancelled)), "{r:?}");
            assert_eq!(ended.load(Ordering::SeqCst), join);
        }
    }

    /// A body with a broken block gives an error, for each stop. Each other
    /// body gives an answer whose tool calls are complete.
    /// No answer with another stop gives a tool call, and a usage is there
    /// only with all four counts.
    #[test]
    fn property_answers() {
        // A small xorshift generator with a fixed seed, so a failure repeats.
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let mut below = |n: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % n as u64) as usize
        };
        const ODD: [&str; 8] = ["null", "7", "true", "[]", "{}", "\"\"", "-1", "1.5"];
        const STOPS: [&str; 8] = [
            "\"tool_use\"",
            "\"tool_use\"",
            "\"tool_use\"",
            "\"end_turn\"",
            "\"max_tokens\"",
            "\"refusal\"",
            "\"schema_enforcement_failed\"",
            "null",
        ];
        let (mut tools, mut other, mut refused) = (0, 0, 0);
        for _ in 0..30_000 {
            let mut pick = |good: String, odds: usize| match below(odds) {
                0 => ODD[below(ODD.len())].to_string(),
                _ => good,
            };
            // Each block, and if the parser must take it.
            let mut blocks = Vec::new();
            for i in 0..3 {
                let good_id = format!("\"tu_{i}\"");
                let id = pick(good_id.clone(), 20);
                let name = pick("\"show\"".into(), 20);
                let input = pick(r#"{"id":"t-1"}"#.into(), 20);
                blocks.push((
                    format!(r#"{{"type":"tool_use","id":{id},"name":{name},"input":{input}}}"#),
                    id == good_id && name == "\"show\"" && input.starts_with('{'),
                ));
                let sign = pick("\"s\"".into(), 30);
                blocks.push((
                    format!(r#"{{"type":"thinking","thinking":"","signature":{sign}}}"#),
                    sign.starts_with('"'),
                ));
                let kind = pick("\"new_kind\"".into(), 30);
                blocks.push((
                    format!(r#"{{"type":{kind},"x":[1]}}"#),
                    kind == "\"new_kind\"",
                ));
                let text = pick(r#"{"type":"text","text":"t"}"#.into(), 30);
                let good = text.contains("type");
                blocks.push((text, good));
            }
            let counts = [
                "input_tokens",
                "cache_creation_input_tokens",
                "cache_read_input_tokens",
                "output_tokens",
            ]
            .map(|n| format!("\"{n}\":{}", pick("5".into(), 20)));
            blocks.truncate(below(blocks.len() + 1));
            let stop = STOPS[below(STOPS.len())];
            let good = blocks.iter().all(|b| b.1)
                && (stop != STOPS[0] || blocks.iter().any(|b| b.0.contains("tool_use")));
            let blocks: Vec<_> = blocks.into_iter().map(|b| b.0).collect();
            let content = format!("[{}]", blocks.join(","));
            let mut body = format!(
                r#"{{"content":{content},"stop_reason":{stop},"usage":{{{}}}}}"#,
                counts.join(",")
            );
            let cut = below(10) == 0;
            if cut {
                body.truncate(below(body.len()));
            }
            match parse_turn(&body) {
                Ok(t) => {
                    // One broken block refuses the answer, for each stop.
                    assert!(good && !cut, "{body}");
                    assert_eq!(t.stop == TurnStop::Tools, !t.calls.is_empty(), "{body}");
                    let mut ids = HashSet::new();
                    for c in &t.calls {
                        assert!(c.input.is_object() && !c.name.is_empty(), "{body}");
                        assert!(!c.id.is_empty() && ids.insert(&c.id), "{body}");
                    }
                    assert_eq!(
                        t.usage.is_some(),
                        counts.iter().all(|c| {
                            let v = c.split_once(':').unwrap().1;
                            v.parse::<u64>().is_ok()
                        }),
                        "{body}"
                    );
                    // The content goes back with the same bytes.
                    assert_eq!(t.content.get(), content, "{body}");
                    match t.stop {
                        TurnStop::Tools => tools += 1,
                        _ => other += 1,
                    }
                }
                Err(Error::BadAnswer(_)) => {
                    assert!(!good || cut, "{body}");
                    refused += 1;
                }
                Err(e) => panic!("{e:?} for {body}"),
            }
        }
        assert!(
            tools > 1_000 && other > 1_000 && refused > 1_000,
            "{tools} {other} {refused}"
        );
    }
}
