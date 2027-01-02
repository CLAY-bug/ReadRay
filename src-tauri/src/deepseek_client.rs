use crate::{DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL};
use bytes::Bytes;
use reqwest::Response;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::future::Future;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

static SHARED_HTTP_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

pub(crate) fn shared_http_client() -> Result<&'static reqwest::Client, String> {
    match SHARED_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| format!("ReadRay HTTP 客户端创建失败：{error}"))
    }) {
        Ok(client) => Ok(client),
        Err(error) => Err(error.clone()),
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ChatCompletionRequestPolicy {
    total_timeout: Duration,
    max_transient_retries: u8,
}

impl ChatCompletionRequestPolicy {
    pub(crate) const fn new(total_timeout: Duration, max_transient_retries: u8) -> Self {
        Self {
            total_timeout,
            max_transient_retries,
        }
    }
}

#[derive(Debug)]
enum ChatCompletionRequestError {
    Timeout,
    Network,
    Http { status_code: u16 },
    InvalidJson,
    ClientConfiguration,
}

impl ChatCompletionRequestError {
    fn is_transient(&self) -> bool {
        matches!(
            self,
            Self::Timeout
                | Self::Network
                | Self::Http {
                    status_code: 408 | 429 | 500..=599
                }
        )
    }

    fn product_message(&self, operation: &str) -> String {
        match self {
            Self::Timeout => format!("{operation} 超时：请重试。"),
            Self::Network => format!("{operation} 网络错误：连接或响应读取失败。"),
            Self::Http { status_code } => {
                format!("{operation} 网络错误：服务返回 HTTP {status_code}。")
            }
            Self::InvalidJson => {
                format!("{operation} 模型输出错误：响应不是合法 JSON。")
            }
            Self::ClientConfiguration => {
                format!("{operation} 配置错误：HTTP 客户端无法初始化。")
            }
        }
    }
}
pub(crate) fn configured_model() -> String {
    std::env::var("DEEPSEEK_MODEL").unwrap_or_else(|_| DEFAULT_DEEPSEEK_MODEL.to_string())
}

pub(crate) async fn post_completion<T: DeserializeOwned>(
    body: Value,
    api_key: &str,
    policy: ChatCompletionRequestPolicy,
) -> Result<T, String> {
    // 等待响应时释放原始 JSON。只有允许重试的文本请求才保留已编码的请求体。
    let mut payload = Bytes::from(serde_json::to_vec(&body).map_err(|_| "无法编码翻译请求。")?);
    drop(body);
    let value = run_with_request_policy(policy, |remaining_timeout| {
        let bytes = if policy.max_transient_retries == 0 {
            std::mem::take(&mut payload)
        } else {
            payload.clone()
        };
        send_chat_completion_value_once(bytes, api_key, remaining_timeout)
    })
    .await
    .map_err(|error| error.product_message("DeepSeek"))?;
    serde_json::from_value(value).map_err(|_| "DeepSeek 模型输出错误：响应结构无效。".into())
}

async fn run_with_request_policy<T, Operation, OperationFuture>(
    policy: ChatCompletionRequestPolicy,
    mut operation: Operation,
) -> Result<T, ChatCompletionRequestError>
where
    Operation: FnMut(Duration) -> OperationFuture,
    OperationFuture: Future<Output = Result<T, ChatCompletionRequestError>>,
{
    let started_at = Instant::now();
    let mut retries = 0_u8;

    loop {
        let remaining_timeout = policy
            .total_timeout
            .checked_sub(started_at.elapsed())
            .filter(|remaining| !remaining.is_zero())
            .ok_or(ChatCompletionRequestError::Timeout)?;
        let result = operation(remaining_timeout).await;
        match result {
            Ok(value) => return Ok(value),
            Err(error) if error.is_transient() && retries < policy.max_transient_retries => {
                retries += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

async fn send_chat_completion_value_once(
    request_body: Bytes,
    api_key: &str,
    timeout: Duration,
) -> Result<Value, ChatCompletionRequestError> {
    let client =
        shared_http_client().map_err(|_| ChatCompletionRequestError::ClientConfiguration)?;
    let response = client
        .post(format!("{DEEPSEEK_BASE_URL}/chat/completions"))
        .bearer_auth(api_key)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(request_body)
        .timeout(timeout)
        .send()
        .await
        .map_err(classify_reqwest_error)?;

    decode_deepseek_response_value_for_policy(response).await
}

fn classify_reqwest_error(error: reqwest::Error) -> ChatCompletionRequestError {
    if error.is_timeout() {
        ChatCompletionRequestError::Timeout
    } else if error.is_decode() {
        ChatCompletionRequestError::InvalidJson
    } else {
        ChatCompletionRequestError::Network
    }
}

async fn decode_deepseek_response_value_for_policy(
    response: Response,
) -> Result<Value, ChatCompletionRequestError> {
    let status = response.status();
    if !status.is_success() {
        return Err(ChatCompletionRequestError::Http {
            status_code: status.as_u16(),
        });
    }

    response.json().await.map_err(classify_reqwest_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn reuses_http_client() {
        assert!(std::ptr::eq(
            shared_http_client().unwrap(),
            shared_http_client().unwrap()
        ));
    }
    #[test]
    fn request_policy_retries_one_transient_failure_then_stops() {
        let attempts = Cell::new(0_u8);
        let largest_timeout = Cell::new(Duration::ZERO);
        let result = tauri::async_runtime::block_on(run_with_request_policy(
            ChatCompletionRequestPolicy::new(Duration::from_secs(10), 1),
            |remaining_timeout| {
                attempts.set(attempts.get() + 1);
                largest_timeout.set(largest_timeout.get().max(remaining_timeout));
                std::future::ready(if attempts.get() == 1 {
                    Err(ChatCompletionRequestError::Http { status_code: 429 })
                } else {
                    Ok("ok")
                })
            },
        ))
        .unwrap();

        assert_eq!(result, "ok");
        assert_eq!(attempts.get(), 2);
        assert!(largest_timeout.get() <= Duration::from_secs(10));

        let failed_attempts = Cell::new(0_u8);
        let error = tauri::async_runtime::block_on(run_with_request_policy::<(), _, _>(
            ChatCompletionRequestPolicy::new(Duration::from_secs(10), 1),
            |_| {
                failed_attempts.set(failed_attempts.get() + 1);
                std::future::ready(Err(ChatCompletionRequestError::Network))
            },
        ))
        .unwrap_err();
        assert!(matches!(error, ChatCompletionRequestError::Network));
        assert_eq!(failed_attempts.get(), 2);
    }

    #[test]
    fn request_policy_does_not_retry_4xx_or_invalid_json() {
        let client_error_attempts = Cell::new(0_u8);
        let client_error = tauri::async_runtime::block_on(run_with_request_policy::<(), _, _>(
            ChatCompletionRequestPolicy::new(Duration::from_secs(10), 1),
            |_| {
                client_error_attempts.set(client_error_attempts.get() + 1);
                std::future::ready(Err(ChatCompletionRequestError::Http { status_code: 400 }))
            },
        ))
        .unwrap_err();
        assert!(matches!(
            client_error,
            ChatCompletionRequestError::Http { status_code: 400 }
        ));
        assert_eq!(client_error_attempts.get(), 1);

        let invalid_json_attempts = Cell::new(0_u8);
        let invalid_json = tauri::async_runtime::block_on(run_with_request_policy::<(), _, _>(
            ChatCompletionRequestPolicy::new(Duration::from_secs(10), 1),
            |_| {
                invalid_json_attempts.set(invalid_json_attempts.get() + 1);
                std::future::ready(Err(ChatCompletionRequestError::InvalidJson))
            },
        ))
        .unwrap_err();
        assert!(matches!(
            invalid_json,
            ChatCompletionRequestError::InvalidJson
        ));
        assert_eq!(invalid_json_attempts.get(), 1);
    }
}
