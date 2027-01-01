use crate::language::{is_han, is_kana};
use serde::{Deserialize, Serialize};

// Keep a single translation in the model response. The clipboard version is derived locally.
pub const INSTRUCTIONS: &str = r#"只输出一个 JSON 对象，包含 sourceText 和 translation。sourceText 是独立的完整原文字符串，按阅读顺序转录所有区域，保留配图文字、重复出现的原文和自然段，绝不写入排版标记。
普通短句、连续正文或结构不确定时，translation 直接给完整译文字符串，合并排版造成的硬换行，保留自然分段。
仅对结构清晰的复杂截图，将 translation 改为有序数组。每块为 {"type":"类型","text":"译文"}，表格除外。只用以下类型：
- meta 来源、作者、时间等署名信息；title 主标题；heading 分节标题；paragraph 每个自然段单独一块，段内不要硬换行。文章预览按来源、标题、正文、配图排序，封面与正文中相同的主标题合并一次，标题内部不换行。社交帖子保留作者和正文。
- list 列表；menu 软件菜单或按钮，按界面区域用 heading 分组，逐项换行。保留原有的编号与顺序。
- diagram 独立流程图或架构图；figure 文章配图的文字。保留节点、标签和可辨认的关系，每项一行。只在确有连线时按实际方向写“起点 → 终点 · 标签”，不确定时列出原有标签，不推断关系。
- aside 次要的互动信息或周边控件，逐项换行。不要将正文、独立图表或主要操作归入 aside。
- 表格使用 {"type":"table","header":true,"rows":[["列名","列名"],["值","值"]]}，每格均为字符串。首行非表头时 header 为 false。保持行列顺序，空单元格或合并单元格的占位用空字符串，禁止错位。
不漏译任何区域，不概括、改写或补全截断句，保留省略号、数字、人名、产品名和技术标识。不要添加说明、Markdown 或 HTML。"#;

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Translation {
    Plain(String),
    Structured(Vec<Block>),
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Meta,
    Title,
    Heading,
    Paragraph,
    List,
    Menu,
    Diagram,
    Figure,
    Aside,
    Table,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize, Serialize)]
pub struct Block {
    #[serde(rename = "type", default)]
    kind: Kind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    rows: Vec<Vec<String>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    header: bool,
}

impl Block {
    fn valid(&self) -> bool {
        if self.kind == Kind::Table {
            let columns = self.rows.first().map_or(0, Vec::len);
            return self.text.is_empty()
                && (1..=12).contains(&columns)
                && self.rows.len() <= 80
                && self.rows.iter().all(|r| r.len() == columns)
                && self
                    .rows
                    .iter()
                    .flatten()
                    .any(|cell| !cell.trim().is_empty());
        }
        self.kind != Kind::Unknown && self.rows.is_empty() && !self.text.trim().is_empty()
    }
}

fn join_lines(text: &str) -> String {
    let mut joined = String::with_capacity(text.len());
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let compact = |c| is_han(c) || is_kana(c);
        let cjk_break = (joined.ends_with(compact)
            || joined.ends_with(['，', '。', '：', '、', '；', '！', '？']))
            && (line.starts_with(compact)
                || line.starts_with(['，', '。', '：', '、', '；', '！', '？']));
        if !joined.is_empty() && !cjk_break {
            joined.push(' ');
        }
        joined.push_str(line);
    }
    joined
}

fn trim_text(text: &mut String) {
    text.truncate(text.trim_end().len());
    let leading = text.len() - text.trim_start().len();
    if leading > 0 {
        text.drain(..leading);
    }
}

// 直接写入剪贴板文本，按行列位置插入分隔符，保留空行和空单元格。
fn write_plain_text(blocks: &[Block], out: &mut String) {
    out.clear();
    for (index, block) in blocks.iter().enumerate() {
        if index > 0 {
            out.push_str("\n\n");
        }
        out.push_str(&block.text);
        for (row_index, row) in block.rows.iter().enumerate() {
            if row_index > 0 || !block.text.is_empty() {
                out.push('\n');
            }
            for (column, cell) in row.iter().enumerate() {
                if column > 0 {
                    out.push('\t');
                }
                out.push_str(cell);
            }
        }
    }
}

impl Translation {
    pub fn prepare(self) -> Option<(String, Vec<Block>)> {
        let blocks = match self {
            Self::Plain(text) => {
                return (!text.trim().is_empty() && text.chars().count() <= 12_000)
                    .then_some((text, Vec::new()))
            }
            Self::Structured(blocks) => blocks,
        };
        let mut plain = String::new();
        write_plain_text(&blocks, &mut plain);
        if plain.trim().is_empty() || plain.chars().count() > 12_000 {
            return None;
        }
        // Unexpected layout, oversized or ragged table: retain the text, never guess cell positions.
        if blocks.len() > 96 || !blocks.iter().all(Block::valid) {
            return Some((plain, Vec::new()));
        }

        let has_body = blocks.iter().any(|b| {
            matches!(
                b.kind,
                Kind::Paragraph | Kind::List | Kind::Menu | Kind::Table | Kind::Diagram
            )
        });
        let mut main = Vec::with_capacity(blocks.len());
        let mut extras: Vec<Block> = Vec::new();
        let mut title = None;
        let mut before_body = true;
        for mut block in blocks {
            match block.kind {
                Kind::Title | Kind::Heading | Kind::Meta if block.text.contains('\n') => {
                    block.text = join_lines(&block.text);
                }
                Kind::Paragraph if block.text.contains('\n') => {
                    block.text = block
                        .text
                        .replace("\r\n", "\n")
                        .split("\n\n")
                        .map(join_lines)
                        .filter(|part| !part.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n");
                }
                Kind::Table => {
                    for cell in block.rows.iter_mut().flatten() {
                        if cell.contains('\n') {
                            *cell = join_lines(cell);
                        } else {
                            trim_text(cell);
                        }
                        if cell.contains('\t') {
                            *cell = cell.replace('\t', " ");
                        }
                    }
                }
                _ => trim_text(&mut block.text),
            }
            if matches!(block.kind, Kind::Figure | Kind::Aside) {
                if has_body {
                    if let Some(group) = extras.iter_mut().find(|item| item.kind == block.kind) {
                        group.text.push('\n');
                        group.text.push_str(&block.text);
                    } else {
                        extras.push(block);
                    }
                    continue;
                }
                // A diagram or menu captured on its own must be visible immediately.
                block.kind = if block.kind == Kind::Figure {
                    Kind::Diagram
                } else {
                    Kind::Menu
                };
            }
            if block.kind == Kind::Title && before_body {
                let key = block.text.split_whitespace().collect::<Vec<_>>().join(" ");
                if title.as_ref() == Some(&key) {
                    continue;
                }
                title = Some(key);
            } else if block.kind != Kind::Meta {
                before_body = false;
            }
            main.push(block);
        }
        // On article previews a source badge may occur between the cover and the actual title.
        let lead = main
            .iter()
            .take_while(|b| matches!(b.kind, Kind::Title | Kind::Meta))
            .count();
        if main[..lead]
            .iter()
            .filter(|b| b.kind == Kind::Title)
            .count()
            == 1
        {
            main[..lead].sort_by_key(|b| b.kind != Kind::Meta);
        }
        main.extend(extras);
        write_plain_text(&main, &mut plain);
        if main.iter().all(|b| b.kind == Kind::Paragraph)
            || (main.len() == 1 && matches!(main[0].kind, Kind::Meta | Kind::Title | Kind::Heading))
        {
            main.clear();
        }
        Some((plain, main))
    }
}
