//! Makes a long conversation fit what is sent to the model.
//!
//! Providers refuse a tool result whose call is missing, so messages are only ever left out
//! together with what they belong to, and the last user message is always kept.

use std::ops::Range;

use crate::llm::{AssistantPart, Message};

/// Tool results up to this many characters are never shortened.
const SHORT_RESULT: usize = 600;
/// What a shortened tool result keeps of its beginning, in characters.
const KEPT_OF_RESULT: usize = 300;

/// A conversation that fits, and what had to go for that.
#[derive(Debug, Default)]
pub struct Fitted {
    pub messages: Vec<Message>,
    /// Older tool results of which only the beginning is left.
    pub shortened: usize,
    /// Older messages left out altogether.
    pub dropped: usize,
}

/// Fits a conversation into `max` characters, giving up the least useful parts first:
///
/// 1. older tool results keep only their beginning (the model can call the tool again);
/// 2. the oldest turns go, each with its question;
/// 3. the oldest steps of the last turn go, each a tool call with its results.
///
/// The last user message and the last step are kept whole, even when they alone are longer.
pub fn fit(mut messages: Vec<Message>, max: usize) -> Fitted {
    let mut fitted = Fitted::default();
    // Conversations start with the user.
    if let Some(first) = messages.iter().position(is_user) {
        fitted.dropped += messages.drain(..first).len();
    }
    let mut total: usize = messages.iter().map(size).sum();

    let last_step = messages
        .iter()
        .rposition(|message| !matches!(message, Message::Tool { .. }))
        .unwrap_or(0);
    'shorten: for message in &mut messages[..last_step] {
        let Message::Tool { results } = message else {
            continue;
        };
        for result in results {
            if total <= max {
                break 'shorten;
            }
            let before = result.content.chars().count();
            if before > SHORT_RESULT {
                result.content = shorten(&result.content, before);
                total = (total + result.content.chars().count()).saturating_sub(before);
                fitted.shortened += 1;
            }
        }
    }

    while total > max
        && let Some(oldest) = oldest_turn(&messages).or_else(|| oldest_step(&messages))
    {
        fitted.dropped += oldest.len();
        total -= messages.drain(oldest).map(|m| size(&m)).sum::<usize>();
    }
    fitted.messages = messages;
    fitted
}

fn is_user(message: &Message) -> bool {
    matches!(message, Message::User { .. })
}

/// The first user message and all that follows it, up to the next user message.
fn oldest_turn(messages: &[Message]) -> Option<Range<usize>> {
    let next = messages.iter().skip(1).position(is_user)? + 1;
    Some(0..next)
}

/// In a conversation of one turn: the model's first message and the results of its calls,
/// when the model said something after them.
fn oldest_step(messages: &[Message]) -> Option<Range<usize>> {
    let mut steps = messages
        .iter()
        .enumerate()
        .filter(|(_, message)| matches!(message, Message::Assistant { .. }))
        .map(|(index, _)| index);
    Some(steps.next()?..steps.next()?)
}

fn shorten(content: &str, length: usize) -> String {
    let start: String = content.chars().take(KEPT_OF_RESULT).collect();
    format!(
        "{start}\n… ({} more characters left out because the conversation is long; call the \
         tool again if you need them)",
        length - KEPT_OF_RESULT
    )
}

/// The length of what is sent for a message, in characters. Reasoning is not sent, and a
/// signature stored both on its own and with a tool call is sent once.
fn size(message: &Message) -> usize {
    let length = |text: &str| text.chars().count();
    match message {
        Message::User { text, .. } => length(text),
        Message::Tool { results } => results
            .iter()
            .map(|result| length(&result.call_id) + length(&result.content))
            .sum(),
        Message::Assistant { parts } => {
            let mut signatures: Vec<&str> = Vec::new();
            let mut total = 0;
            for part in parts {
                match part {
                    AssistantPart::Text { text } => total += length(text),
                    AssistantPart::Reasoning { .. } => {}
                    AssistantPart::Signature { value } => signatures.push(value),
                    AssistantPart::ToolCall {
                        id,
                        name,
                        arguments,
                        signatures: own,
                    } => {
                        total += length(id) + length(name) + length(&arguments.to_string());
                        signatures.extend(own.iter().map(String::as_str));
                    }
                }
            }
            signatures.sort_unstable();
            signatures.dedup();
            total + signatures.into_iter().map(length).sum::<usize>()
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::llm::ToolResult;

    fn call(id: &str) -> Message {
        call_with(id, "main.tex", &[])
    }

    fn call_with(id: &str, path: &str, signatures: &[&str]) -> Message {
        let mut parts: Vec<AssistantPart> = signatures
            .iter()
            .map(|value| AssistantPart::Signature {
                value: (*value).into(),
            })
            .collect();
        parts.push(AssistantPart::ToolCall {
            id: id.into(),
            name: "read_file".into(),
            arguments: json!({ "path": path }),
            signatures: signatures.iter().map(|s| (*s).into()).collect(),
        });
        Message::Assistant { parts }
    }

    fn result(id: &str, content: &str) -> Message {
        Message::Tool {
            results: vec![ToolResult {
                call_id: id.into(),
                name: "read_file".into(),
                content: content.into(),
                is_error: false,
            }],
        }
    }

    fn answer(text: &str) -> Message {
        Message::Assistant {
            parts: vec![AssistantPart::Text { text: text.into() }],
        }
    }

    fn content(message: &Message) -> &str {
        match message {
            Message::Tool { results } => &results[0].content,
            other => panic!("not a tool result: {other:?}"),
        }
    }

    /// What providers check: the user first, and each result right after its call.
    fn assert_well_formed(messages: &[Message]) {
        assert!(is_user(&messages[0]), "{messages:?}");
        for (index, message) in messages.iter().enumerate() {
            let Message::Tool { results } = message else {
                continue;
            };
            let Message::Assistant { parts } = &messages[index - 1] else {
                panic!("results without calls");
            };
            for result in results {
                assert!(parts.iter().any(
                    |part| matches!(part, AssistantPart::ToolCall { id, .. } if *id == result.call_id)
                ));
            }
        }
    }

    #[test]
    fn a_conversation_that_fits_is_unchanged() {
        let messages = vec![
            Message::user("Hi"),
            call("a"),
            result("a", &"x".repeat(900)),
            answer("Done."),
        ];
        let fitted = fit(messages.clone(), 2_000);
        assert_eq!(fitted.messages, messages);
        assert_eq!((fitted.shortened, fitted.dropped), (0, 0));
    }

    #[test]
    fn older_results_are_shortened_before_anything_is_dropped() {
        let long = "đ".repeat(5_000);
        let fitted = fit(
            vec![
                Message::user("Read both"),
                call("a"),
                result("a", &long),
                call("b"),
                result("b", &long),
                call("c"),
                result("c", &long),
            ],
            11_000,
        );
        assert_eq!((fitted.shortened, fitted.dropped), (1, 0));
        assert_eq!(fitted.messages.len(), 7);
        let first = content(&fitted.messages[2]);
        assert!(first.starts_with("đđđ") && first.contains("4700 more characters"));
        assert_eq!(content(&fitted.messages[4]), long);
        assert_eq!(content(&fitted.messages[6]), long);
        assert_well_formed(&fitted.messages);
    }

    #[test]
    fn whole_turns_go_before_steps_of_the_last_one() {
        let text = "x".repeat(500);
        let fitted = fit(
            vec![
                Message::user("First"),
                call("a"),
                result("a", &text),
                answer(&text),
                Message::user("Second"),
                call("b"),
                result("b", &text),
                call("c"),
                result("c", &text),
            ],
            1_200,
        );
        assert_eq!(fitted.messages[0], Message::user("Second"));
        assert_eq!((fitted.messages.len(), fitted.dropped), (5, 4));
        assert_well_formed(&fitted.messages);
    }

    /// One turn longer than the limit used to lose its question and every call but keep the
    /// last result, which OpenAI refuses: "No tool call found for function call output".
    #[test]
    fn a_turn_longer_than_the_limit_keeps_its_question_and_its_last_step() {
        let mut messages = vec![Message::user("Check the chapter")];
        for index in 0..8 {
            let id = format!("call_{index}");
            // The calls themselves are long, as refused edits are.
            messages.push(call_with(&id, &"p".repeat(4_000), &[]));
            messages.push(result(&id, "The text was not found."));
        }
        let fitted = fit(messages, 10_000);
        assert_eq!(fitted.messages[0], Message::user("Check the chapter"));
        assert_eq!((fitted.messages.len(), fitted.dropped), (5, 12));
        assert_well_formed(&fitted.messages);

        let fitted = fit(fitted.messages, 10);
        assert_eq!(fitted.messages.len(), 3, "the last step is always kept");
        assert_well_formed(&fitted.messages);
    }

    #[test]
    fn a_new_question_is_kept_whole() {
        let question = "q".repeat(3_000);
        let fitted = fit(
            vec![
                Message::user("Hi"),
                answer("Hello"),
                Message::user(&question),
            ],
            1_000,
        );
        assert_eq!(fitted.messages, [Message::user(&question)]);
    }

    #[test]
    fn a_signature_stored_twice_counts_once_and_reasoning_not_at_all() {
        let signature = "s".repeat(1_000);
        let once = size(&call_with("a", "main.tex", &[]));
        assert_eq!(
            size(&call_with("a", "main.tex", &[&signature])),
            once + 1_000
        );
        assert_eq!(
            size(&Message::Assistant {
                parts: vec![AssistantPart::Reasoning { text: signature }]
            }),
            0
        );
    }

    #[test]
    fn messages_before_the_first_question_are_left_out() {
        let fitted = fit(vec![answer("Hello"), Message::user("Hi")], 1_000);
        assert_eq!(fitted.messages, [Message::user("Hi")]);
    }
}
