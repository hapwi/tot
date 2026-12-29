// Presentation text only. File paths, IDs and the original text stay untouched.
pub(crate) fn fold(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    fold_into(text, &mut result);
    result
}

pub(crate) fn fold_into(text: &str, result: &mut String) {
    result.clear();
    if text.is_ascii() {
        result.push_str(text);
        result.make_ascii_lowercase();
        return;
    }
    for ch in text.chars() {
        match ch {
            '‘' | '’' => result.push('\''),
            '“' | '”' => result.push('"'),
            'İ' => result.push('i'),
            '\u{307}' if result.ends_with('i') => (),
            'ς' => result.push('σ'),
            _ => result.extend(ch.to_lowercase()),
        }
    }
}
