use crate::{deepseek_client::shared_http_client, pinned_cards, secret_store, DEEPSEEK_BASE_URL};
use bytes::Bytes;
use futures_util::future::{AbortHandle, Abortable};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tauri::{async_runtime::Mutex as AsyncMutex, ipc::Response, Emitter, WebviewWindow};

// 24 kHz、16 位、单声道。普通卡、固定卡和本地预览共用一个播放器。
const VOICE: &str = "stella";
const BUDGET: usize = 8 * 1024 * 1024;
const MAX_CLIP: usize = 2 * 1024 * 1024;
const FRAME: usize = 24_000; // 每次最多取半秒，播放端控制读取速度。
const STOPPED: &str = "speech_stopped";
const INVALID: &str = "未收到完整语音，请重试。";
static PLAYER: LazyLock<Mutex<Player>> = LazyLock::new(Default::default);

// 预览录音与前端读取同一份文本。只允许逐字匹配，不能回退到付费合成。
macro_rules! preview_clip {
    ($name:literal) => {
        (
            include_str!(concat!("../../src/assets/preview/", $name, ".txt")),
            include_bytes!(concat!("../../src/assets/preview/", $name, ".pcm")),
        )
    };
}
static PREVIEW_CLIPS: &[(&str, &[u8])] = &[
    preview_clip!("word"),
    preview_clip!("sentence"),
    preview_clip!("word-ja"),
    preview_clip!("sentence-ja"),
    preview_clip!("word-ko"),
    preview_clip!("sentence-ko"),
];

fn spoken_text(text: &str) -> Result<String, String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return Err("没有可朗读的文字。".into());
    }
    if text.chars().count() > crate::explanation::MAX_QUERY_TEXT_LEN {
        return Err("请选取 4096 字以内的文本朗读。".into());
    }
    Ok(text)
}

fn request(text: &str) -> Value {
    json!({"voice_id":VOICE, "text":text, "format":"pcm", "filter_markdown":false})
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "语音合成超时，请重试。"
    } else {
        "语音连接中断，请重试。"
    }
    .into()
}

async fn connect(text: &str) -> Result<reqwest::Response, String> {
    let key = secret_store::deepseek_api_key_state()?
        .into_key()
        .ok_or("请先配置 DeepSeek API Key。")?;
    // 不经过对话接口的自动重试，避免再次合成已计费的内容。
    let response = shared_http_client()?
        .post(format!("{DEEPSEEK_BASE_URL}/v1/tools/tts"))
        .bearer_auth(key)
        .json(&request(text))
        .timeout(Duration::from_secs(30 + text.chars().count() as u64 / 2))
        .send()
        .await
        .map_err(network_error)?;
    match response.status().as_u16() {
        200 => {}
        400 => return Err("这段文字无法朗读。".into()),
        401 | 403 => return Err("请检查密钥和语音服务权限。".into()),
        402 => return Err("DeepSeek 余额不足。".into()),
        429 => return Err("朗读请求过于频繁。".into()),
        504 => return Err("语音合成超时，请重试。".into()),
        _ => return Err("语音服务暂不可用。".into()),
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim();
    if !matches!(mime, "audio/pcm" | "application/octet-stream") {
        return Err(INVALID.into());
    }
    Ok(response)
}

#[derive(Default)]
struct Cache {
    entries: VecDeque<(String, Bytes)>,
    used: usize,
}

impl Cache {
    fn get(&mut self, text: &str) -> Option<Bytes> {
        let index = self.entries.iter().position(|(key, _)| key == text)?;
        let item = self.entries.remove(index)?;
        let audio = item.1.clone();
        self.entries.push_front(item);
        Some(audio)
    }

    fn insert(&mut self, text: &str, audio: Bytes) {
        if audio.is_empty() || audio.len() > MAX_CLIP || self.get(text).is_some() {
            return;
        }
        let size = audio.len() + text.len();
        while self.used + size > BUDGET || self.entries.len() >= 128 {
            let Some((key, old)) = self.entries.pop_back() else {
                break;
            };
            self.used -= key.len() + old.len();
        }
        self.used += size;
        self.entries.push_front((text.to_owned(), audio));
    }
}

// 播放游标以字节为单位。短音频保留开头直到响应完整，长音频边读边丢弃已播放部分。
#[derive(Default)]
struct Stream {
    response: Option<reqwest::Response>,
    ready: Option<Bytes>,
    buffer: Vec<u8>,
    base: usize,
    finished: bool,
}

impl Stream {
    fn append(&mut self, offset: usize, bytes: &[u8]) {
        if self.base != 0 || self.buffer.len() + bytes.len() > MAX_CLIP {
            self.buffer.drain(..offset - self.base);
            self.base = offset;
            if self.buffer.capacity() > FRAME * 4 {
                self.buffer.shrink_to(FRAME);
            }
        }
        self.buffer.extend_from_slice(bytes);
    }

    fn finish(&mut self) -> Result<(), String> {
        let length = self.base + self.buffer.len();
        if length < 2 || !length.is_multiple_of(2) {
            return Err(INVALID.into());
        }
        self.response = None;
        self.finished = true;
        if self.base == 0 && length <= MAX_CLIP {
            // 只保留实际音频长度，避免让流式增长时的预留容量占用缓存预算。
            let clip = std::mem::take(&mut self.buffer).into_boxed_slice();
            self.ready = Some(Bytes::from(clip));
        }
        Ok(())
    }

    fn frame(&self, offset: usize) -> Result<Option<Vec<u8>>, String> {
        let bytes = self.ready.as_deref().unwrap_or(&self.buffer);
        let start = offset.checked_sub(self.base).ok_or(STOPPED)?;
        let tail = bytes.get(start..).ok_or(STOPPED)?;
        let count = tail.len().min(FRAME) & !1;
        // 网络分块不一定在采样边界上。保留半个采样，等下一块到达。
        if count >= 4800 || self.finished || self.ready.is_some() {
            return Ok(Some(tail[..count].to_vec()));
        }
        Ok(None)
    }

    async fn read(
        &mut self,
        offset: usize,
        connection: impl std::future::Future<Output = Result<reqwest::Response, String>>,
    ) -> Result<Vec<u8>, String> {
        if let Some(bytes) = self.frame(offset)? {
            return Ok(bytes);
        }
        // 只有缓存和现有流都无法提供数据时才轮询连接，命中时连密钥也无需读取。
        if self.response.is_none() {
            self.response = Some(connection.await?);
        }
        loop {
            let response = self.response.as_mut().ok_or(INVALID)?;
            match response.chunk().await.map_err(network_error)? {
                Some(bytes) => self.append(offset, &bytes),
                None => self.finish()?,
            }
            if let Some(bytes) = self.frame(offset)? {
                return Ok(bytes);
            }
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Owner {
    window: String,
    token: u32,
}

struct Playback {
    owner: Owner,
    text: Arc<str>,
    stream: Arc<AsyncMutex<Stream>>,
    offset: usize,
    abort: Option<AbortHandle>,
}

impl Drop for Playback {
    fn drop(&mut self) {
        if let Some(handle) = self.abort.take() {
            handle.abort();
        }
    }
}

#[derive(Default)]
struct Player {
    cache: Cache,
    active: Option<Playback>,
}

impl Player {
    fn begin(&mut self, owner: Owner, text: String) -> Result<(), String> {
        let ready = if owner.window == "settings" {
            let &(_, bytes) = PREVIEW_CLIPS
                .iter()
                .find(|(source, _)| source.trim() == text)
                .ok_or("没有对应的预览录音。")?;
            Some(Bytes::from_static(bytes))
        } else {
            if let Some(active) = self.active.as_mut() {
                // 新卡片点了同一句，接手正在合成的流，从头播放，不再付费请求。
                if active.text.as_ref() == text && active.offset < MAX_CLIP.saturating_sub(FRAME) {
                    active.owner = owner;
                    active.offset = 0;
                    return Ok(());
                }
            }
            self.cache.get(&text)
        };
        self.active = Some(Playback {
            owner,
            text: text.into(),
            offset: 0,
            abort: None,
            stream: Arc::new(AsyncMutex::new(Stream {
                ready,
                ..Default::default()
            })),
        });
        Ok(())
    }

    fn active(&self, owner: &Owner) -> Result<&Playback, String> {
        self.active
            .as_ref()
            .filter(|p| p.owner == *owner)
            .ok_or_else(|| STOPPED.into())
    }

    fn stop(&mut self, owner: &Owner) {
        if self.active(owner).is_ok() {
            self.active = None;
        }
    }
}

fn state() -> Result<std::sync::MutexGuard<'static, Player>, String> {
    PLAYER.lock().map_err(|_| "语音服务不可用。".into())
}

fn notify_stop(window: &WebviewWindow, owner: Option<Owner>) {
    if let Some(old) = owner {
        let _ = window.emit_to(old.window.as_str(), "readray://speech-stop", old.token);
    }
}

pub fn clear(window: &WebviewWindow) {
    if let Ok(mut player) = state() {
        let old = player.active.as_ref().map(|active| active.owner.clone());
        *player = Player::default();
        drop(player);
        notify_stop(window, old);
    }
}

pub fn detach(label: &str) {
    if let Ok(mut player) = state() {
        if player
            .active
            .as_ref()
            .is_some_and(|a| a.owner.window == label)
        {
            player.active = None;
        }
    }
}

fn owner(window: &WebviewWindow, token: u32) -> Owner {
    Owner {
        window: window.label().to_string(),
        token,
    }
}

#[tauri::command]
pub fn begin_speech(window: WebviewWindow, token: u32, text: String) -> Result<(), String> {
    if window.label() != "settings" && !pinned_cards::is_pinned_card_window(window.label()) {
        pinned_cards::ensure_active_overlay_window(&window)?;
    }
    let text = spoken_text(&text)?;
    let mut player = state()?;
    let old = player.active.as_ref().map(|active| active.owner.clone());
    player.begin(owner(&window, token), text)?;
    drop(player);
    notify_stop(&window, old);
    Ok(())
}

#[tauri::command]
pub fn stop_speech(window: WebviewWindow, token: u32) -> Result<(), String> {
    state()?.stop(&owner(&window, token));
    Ok(())
}

#[tauri::command]
pub async fn speech_frame(window: WebviewWindow, token: u32) -> Result<Response, String> {
    let owner = owner(&window, token);
    let source = state()?.active(&owner)?.stream.clone();
    // 同一音频的读操作串行执行，网络等待期间不持有播放器或缓存锁。
    let mut stream = source.lock().await;
    let (handle, registration) = AbortHandle::new_pair();
    let (text, offset) = {
        let mut player = state()?;
        let active = player
            .active
            .as_mut()
            .filter(|p| p.owner == owner && Arc::ptr_eq(&p.stream, &source))
            .ok_or(STOPPED)?;
        active.abort = Some(handle);
        (active.text.clone(), active.offset)
    };
    let frame = Abortable::new(stream.read(offset, connect(&text)), registration)
        .await
        .map_err(|_| STOPPED)?;
    let mut player = state()?;
    let active = player
        .active
        .as_mut()
        .filter(|p| Arc::ptr_eq(&p.stream, &source))
        .ok_or(STOPPED)?;
    active.abort = None;
    let bytes = match frame {
        Ok(bytes) => bytes,
        Err(e) => {
            player.active = None;
            return Err(e);
        }
    };
    if active.owner != owner {
        return Err(STOPPED.into());
    }
    active.offset += bytes.len();
    if stream.finished {
        if let Some(audio) = &stream.ready {
            player.cache.insert(&text, audio.clone());
            stream.finished = false;
        }
    }
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deepseek_explanation::selection_input;
    use tauri::async_runtime::block_on;

    fn owner_at(window: &str) -> Owner {
        Owner {
            window: window.to_owned(),
            token: 1,
        }
    }

    #[test]
    fn voice_is_fixed_and_context_never_enters_tts() {
        let who = selection_input("you", None, Some("who are you"));
        let where_ = selection_input("you", None, Some("where are you"));
        assert!(who != where_);
        let mut cache = Cache::default();
        cache.insert(&who.query_text, Bytes::from_static(&[1, 2]));
        assert!(cache.get(&where_.query_text).is_some());
        assert_eq!(
            request(&who.query_text),
            json!({
                "voice_id": "stella", "format": "pcm", "text": "you", "filter_markdown": false
            })
        );
        let sentence = spoken_text("  who   are\nyou ").unwrap();
        assert_eq!(sentence, "who are you");
        cache.insert(&sentence, Bytes::from_static(&[3, 4]));
        for different in ["where are you", "Who are you", "who are you?"] {
            assert!(cache.get(different).is_none());
        }
        assert!(spoken_text("\n ").is_err());
        assert!(spoken_text(&"a".repeat(4097)).is_err());
    }

    #[test]
    fn limits_apply_to_audio_and_keys_and_hot_entries_survive() {
        let mut cache = Cache::default();
        let short = Bytes::from_static(&[3, 4]);
        for i in 0..128 {
            cache.insert(&i.to_string(), short.clone());
        }
        let used = cache.used;
        cache.insert("0", short.clone());
        assert_eq!(cache.used, used);
        cache.insert("128", short);
        assert_eq!(cache.entries.len(), 128);
        assert!(cache.get("0").is_some());
        assert!(cache.get("1").is_none());
        let mut cache = Cache::default();
        let large = Bytes::from(vec![0; MAX_CLIP]);
        for key in ["a", "b", "c", "d"] {
            cache.insert(key, large.clone());
        }
        assert!(cache.get("a").is_none());
        assert_eq!(cache.used, 3 * (MAX_CLIP + 1));
        assert!(cache.used <= BUDGET);
        cache.insert("long", vec![1; MAX_CLIP + 2].into());
        assert!(cache.get("long").is_none());
        assert!(cache.get("d").is_some());
    }

    #[test]
    fn stream_connects_once_and_replay_never_polls_connection() {
        block_on(async {
            let bytes = vec![7u8; FRAME + 2];
            let mut stream = Stream::default();
            let response = tauri::http::Response::new(bytes.clone());
            let first = stream.read(0, async { Ok(response.into()) }).await.unwrap();
            assert_eq!(first.len(), FRAME);
            assert!(stream.ready.is_none());
            let offline = || async { panic!("unexpected TTS request") };
            assert_eq!(stream.read(FRAME, offline()).await.unwrap(), vec![7, 7]);
            assert!(stream
                .read(bytes.len(), offline())
                .await
                .unwrap()
                .is_empty());
            let mut player = Player::default();
            player.cache.insert("word", stream.ready.unwrap());
            player.begin(owner_at("overlay"), "word".into()).unwrap();
            let mut replay = player.active.as_ref().unwrap().stream.lock().await;
            assert_eq!(replay.read(0, offline()).await.unwrap(), first);
            assert_eq!(replay.read(FRAME, offline()).await.unwrap(), vec![7, 7]);
            assert!(replay
                .read(bytes.len(), offline())
                .await
                .unwrap()
                .is_empty());
        });
    }

    #[test]
    fn settings_can_only_play_bundled_examples_and_never_polls_tts() {
        block_on(async {
            let mut player = Player::default();
            let owner = owner_at("settings");
            assert!(player.begin(owner.clone(), "unknown".into()).is_err());
            assert!(player.active.is_none());
            assert_eq!(PREVIEW_CLIPS.len(), 6);
            for &(text, clip) in PREVIEW_CLIPS {
                let text = spoken_text(text).unwrap();
                player.begin(owner_at("overlay"), text.clone()).unwrap();
                player.begin(owner.clone(), text).unwrap();
                let mut stream = player.active(&owner).unwrap().stream.lock().await;
                let mut offset = 0;
                loop {
                    let frame = stream
                        .read(offset, async { panic!("unexpected TTS") })
                        .await
                        .unwrap();
                    if frame.is_empty() {
                        break;
                    }
                    offset += frame.len();
                }
                assert!(offset > FRAME);
                assert_eq!(offset, clip.len());
                assert_eq!(stream.ready.as_deref(), Some(clip));
                assert_eq!(stream.ready.as_ref().unwrap().as_ptr(), clip.as_ptr());
            }
            assert!(player.cache.entries.is_empty());
        });
    }

    #[test]
    fn partial_samples_are_reassembled_but_invalid_responses_never_cached() {
        for invalid in [vec![], vec![1, 2, 3]] {
            let mut stream = Stream::default();
            stream.append(0, &invalid);
            assert!(stream.finish().is_err());
            assert!(stream.ready.is_none());
        }
        let mut stream = Stream::default();
        stream.append(0, &vec![1; 4801]);
        assert_eq!(stream.frame(0).unwrap().unwrap().len(), 4800);
        assert!(stream.frame(4800).unwrap().is_none());
        stream.append(4800, &[2]);
        stream.finish().unwrap();
        assert_eq!(stream.frame(4800).unwrap().unwrap(), vec![1, 2]);
    }

    #[test]
    fn frame_boundaries_preserve_pcm_for_odd_and_even_network_chunks() {
        let audio: Vec<u8> = (0..FRAME * 3 + 2).map(|i| i as u8).collect();
        for size in [1, 4799, 4800, 4801, FRAME - 1, FRAME, FRAME + 1] {
            let mut stream = Stream::default();
            let mut played = Vec::new();
            for chunk in audio.chunks(size) {
                stream.append(played.len(), chunk);
                while let Some(frame) = stream.frame(played.len()).unwrap() {
                    assert!(frame.len().is_multiple_of(2) && frame.len() <= FRAME);
                    played.extend(frame);
                }
            }
            stream.finish().unwrap();
            let tail = stream.frame(played.len()).unwrap().unwrap();
            played.extend(tail);
            assert_eq!(played, audio);
            assert_eq!(stream.ready.as_deref(), Some(audio.as_slice()));
        }
    }

    #[test]
    fn long_audio_drops_played_bytes_and_finishes_without_reconnecting() {
        let mut stream = Stream::default();
        stream.append(0, &vec![1; MAX_CLIP]);
        stream.append(MAX_CLIP - 2, &[2, 3]);
        assert_eq!(stream.buffer.len(), 4);
        stream.finish().unwrap();
        assert!(stream.ready.is_none());
        assert_eq!(
            stream.frame(MAX_CLIP - 2).unwrap().unwrap(),
            vec![1, 1, 2, 3]
        );
        assert!(stream.frame(MAX_CLIP + 2).unwrap().unwrap().is_empty());
    }

    #[test]
    fn pinned_card_can_take_over_same_stream_and_old_stop_is_ignored() {
        let mut player = Player::default();
        let a = owner_at("overlay");
        let b = owner_at("overlay-query-1");
        player.begin(a.clone(), "you".into()).unwrap();
        let (abort, _) = AbortHandle::new_pair();
        let stream = player.active(&a).unwrap().stream.clone();
        let active = player.active.as_mut().unwrap();
        active.offset = FRAME;
        active.abort = Some(abort.clone());
        player.begin(b.clone(), "you".into()).unwrap();
        player.stop(&a);
        assert!(player.active(&a).is_err());
        assert!(Arc::ptr_eq(&stream, &player.active(&b).unwrap().stream));
        assert_eq!(player.active(&b).unwrap().offset, 0);
        assert!(!abort.is_aborted());
        player.begin(a.clone(), "where are you".into()).unwrap();
        assert!(abort.is_aborted());
        player.stop(&a);
        assert!(player.active.is_none());
        assert!(player.cache.entries.is_empty());
    }
}
