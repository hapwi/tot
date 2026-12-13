//! Final pass for the two English desktop recognizers. Never run on the draft.
pub(super) fn finish(text: String, enabled: bool) -> Result<String, String> {
    if !enabled || text.trim().is_empty() {
        return Ok(text);
    }
    let clean = strip(text.trim());
    if clean.trim().is_empty() {
        return Err("Only filler words detected. Your draft is unchanged.".into());
    }
    Ok(clean)
}

fn is_pause(token: &str, before: &str, after: &str) -> bool {
    let word = token.trim_end_matches([',', '.', '…', '?', '!']);
    let pause = word
        .strip_prefix(['u', 'U'])
        .is_some_and(|body| matches!(body, "m" | "mm" | "mmm" | "h" | "hh" | "hhh" | "hm"));
    if !pause && !matches!(word, "erm" | "Erm") {
        return false;
    }
    // A capitalized name, a company suffix or an explicit clarification can
    // refer to the preceding word literally.
    if word == "Um"
        && ((token == word && after.starts_with(char::is_uppercase) && !after.starts_with("I "))
            || after.starts_with("Inc.")
            || after.starts_with("I meant "))
    {
        return false;
    }
    let mut previous = before.split_whitespace().rev();
    let last = previous.next().unwrap_or_default();
    let cue = if last.eq_ignore_ascii_case("it") {
        previous.next().unwrap_or_default()
    } else {
        last
    };
    ![
        "word", "say", "said", "type", "write", "wrote", "name", "called", "spell", "literal",
        "remove", "replace",
    ]
    .iter()
    .any(|item| cue.eq_ignore_ascii_case(item))
}

fn strip(mut text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut quote = None;
    let mut capitalize = false;
    let mut removed = false;
    while !text.is_empty() {
        let rest = text.trim_start_matches([' ', '\t']);
        let gap = &text[..text.len() - rest.len()];
        text = rest;
        if text.is_empty() {
            break;
        }
        if text.starts_with(['\n', '\r']) {
            out.push_str(&text[..1]);
            text = &text[1..];
            capitalize = false;
            removed = false;
            continue;
        }
        let end = text.find([' ', '\t', '\r', '\n']).unwrap_or(text.len());
        let token = &text[..end];
        text = &text[end..];
        let after = text.trim_start_matches([' ', '\t']);
        let start = out.is_empty() || out.ends_with(['.', '!', '?', '\n', '\r']);
        if quote.is_none() && is_pause(token, &out, after) {
            removed = true;
            capitalize |= start && token.starts_with(char::is_uppercase);
            let terminal =
                token.ends_with(['?', '!']) || (token.ends_with('.') && !token.ends_with(".."));
            if !start && (terminal || after.is_empty() || after.starts_with(['\r', '\n'])) {
                if out.ends_with(',') {
                    out.pop();
                }
                if terminal {
                    out.push(token.chars().next_back().unwrap());
                }
            }
            continue;
        }

        // Keep even multi-word quoted examples and inline code verbatim.
        for (i, c) in token.char_indices() {
            if matches!(c, '\'' | '’')
                && i > 0
                && token[i + c.len_utf8()..].starts_with(char::is_alphanumeric)
            {
                continue;
            }
            if quote == Some(c) {
                quote = None;
            } else if quote.is_none() {
                quote = match c {
                    '“' => Some('”'),
                    '‘' => Some('’'),
                    '"' | '`' => Some(c),
                    '\'' if i == 0 => Some(c),
                    _ => None,
                };
            }
        }
        if removed {
            if !out.is_empty() && !out.ends_with(['\r', '\n']) {
                out.push(' ');
            }
            removed = false;
        } else {
            out.push_str(gap);
        }
        let offset = out.len();
        out.push_str(token);
        if capitalize
            && token
                .chars()
                .all(|c| c.is_lowercase() || matches!(c, ',' | '.' | '?' | '!' | '\'' | '’'))
            && let Some(initial) = out.get_mut(offset..offset + 1)
        {
            initial.make_ascii_uppercase();
        }
        capitalize = false;
    }
    out
}

#[test]
fn optional_cleanup_leaves_quoted_names_and_meaningful_words_alone() {
    for literal in [
        "\"Um, please wait\" is the caption.",
        "Um, Inc. owns the mark.",
        "Um, I meant the company name.",
        "Name it um, please.",
        "Uh-oh, do not delete anything.",
        "I like this, you know.",
        "The UM team wrote um.",
    ] {
        assert_eq!(strip(literal), literal);
    }
    assert_eq!(strip("Um, uh, don't send that."), "Don't send that.");
}

#[test]
fn cleanup_joins_pauses_and_keeps_sentence_boundaries() {
    for (raw, expected) in [
        ("Go   um,    now.\n    Next line.", "Go now.\n    Next line."),
        ("Um, can you uh check that?", "Can you check that?"),
        ("Um, I need umm... uhh, help.", "I need help."),
        ("So, um, we can uh… ship, erm.", "So, we can ship."),
        ("First. Uh, next?\nUm, last, uh!", "First. Next?\nLast!"),
        ("I uh like this, you know.", "I like this, you know."),
        ("Um, iOS and UH stay.", "iOS and UH stay."),
        ("Um, use um_count and uh-huh.", "Use um_count and uh-huh."),
        (
            "Keep “I um agree” and `a uh b` uh here.",
            "Keep “I um agree” and `a uh b` here.",
        ),
        (
            "She said 'don't um move' uh twice.",
            "She said 'don't um move' twice.",
        ),
        (
            "Um Kulthum and https://example.org/um are uh here.",
            "Um Kulthum and https://example.org/um are here.",
        ),
    ] {
        assert_eq!(finish(raw.into(), false).unwrap(), raw);
        assert_eq!(finish(raw.into(), true).unwrap(), expected);
    }
    assert!(
        finish("Um, uh... uhm.".into(), true)
            .unwrap_err()
            .contains("Only filler words")
    );
}
