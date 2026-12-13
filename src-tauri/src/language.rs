use serde::{Deserialize, Serialize};

// Only these codes can reach the prompt. The WebView never supplies free-form instructions.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetLanguage {
    #[default]
    Auto,
    #[serde(rename = "zh-Hans")]
    ZhHans,
    En,
    Ja,
    Ko,
}

pub(crate) fn is_han(character: char) -> bool {
    matches!(
        character,
        '\u{3400}'..='\u{4dbf}'
            | '\u{4e00}'..='\u{9fff}'
            | '\u{f900}'..='\u{faff}'
            | '\u{20000}'..='\u{2ebef}'
            | '\u{2f800}'..='\u{2fa1f}'
            | '\u{30000}'..='\u{3134f}'
    )
}

pub fn is_kana(c: char) -> bool {
    matches!(c, '\u{3041}'..='\u{309f}' | '\u{30a1}'..='\u{30fa}' | '\u{30fc}'..='\u{30ff}' | '\u{ff66}'..='\u{ff9f}')
}

pub fn is_hangul(c: char) -> bool {
    matches!(c, '\u{ac00}'..='\u{d7af}' | '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}')
}

pub const WRONG_LANGUAGE: &str = "译文与目标语言不符，请重试。";

impl TargetLanguage {
    pub fn instruction(self) -> String {
        let language = match self {
            Self::Auto => return "自动识别原文主语言。中文译为英语，英语、日语和韩语译为简体中文。含假名的日文不可因包含汉字而当作中文。".into(),
            Self::ZhHans => "简体中文",
            Self::En => "英语",
            Self::Ja => "日语",
            Self::Ko => "韩语",
        };
        format!("目标语言固定为{language}。结合上下文自动识别原文语言，勿把含汉字的日文一概当成中文。所有译文、释义和说明必须使用{language}，不得反向翻译。原文与目标语言相同时保留原意与原文，词语可用同语解释。")
    }

    // Reject obvious wrong-script paragraphs, but allow short names and identifiers.
    pub fn check_translation(self, source: &str, text: &str) -> Result<(), &'static str> {
        let text = text.trim();
        if source.contains(text) || !text.chars().any(char::is_alphabetic) {
            return Ok(());
        }
        let short = text.chars().filter(|c| c.is_alphabetic()).take(12).count() < 12;
        if short {
            // Even a single kanji in a Japanese sentence should not come back as an English gloss.
            // Keep acronyms and product names such as API and PlayStation.
            let english_gloss = self == Self::ZhHans
                && source
                    .chars()
                    .any(|c| is_kana(c) || is_hangul(c) || is_han(c))
                && text.chars().any(|c| c.is_ascii_lowercase())
                && (text.contains(char::is_whitespace)
                    || !text
                        .chars()
                        .any(|c| c.is_ascii_uppercase() || c.is_ascii_digit()));
            if !english_gloss {
                return Ok(());
            }
        }
        let matches = match self {
            Self::ZhHans => text.chars().any(is_han),
            Self::Ja => text.chars().any(|c| is_han(c) || is_kana(c)),
            Self::Ko => text.chars().any(is_hangul),
            Self::En => text.chars().any(|c| c.is_ascii_alphabetic()),
            Self::Auto => true,
        };
        if matches {
            Ok(())
        } else {
            Err(WRONG_LANGUAGE)
        }
    }
}
