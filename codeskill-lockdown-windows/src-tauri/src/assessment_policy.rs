use serde::Deserialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};
use url::Url;

#[derive(Clone, Copy)]
pub struct AssessmentPolicy {
    pub require_camera: bool,
    pub require_microphone: bool,
    pub require_close_apps: bool,
    pub check_overlays: bool,
}

#[derive(Default)]
pub struct AssessmentPolicyState(Mutex<PolicyLoad>);

#[derive(Default)]
struct PolicyLoad {
    generation: u64,
    verified: Option<(String, String, AssessmentPolicy)>,
}

impl AssessmentPolicyState {
    pub fn clear(&self) {
        if let Ok(mut load) = self.0.lock() {
            load.generation = load.generation.wrapping_add(1);
            load.verified = None;
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proctoring {
    mode: Option<String>,
    use_camera: Option<bool>,
    require_camera: Option<bool>,
    enable_webcam: Option<bool>,
    use_microphone: Option<bool>,
    require_microphone: Option<bool>,
    enable_microphone: Option<bool>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityPolicy {
    proctoring_mode: Option<String>,
    require_close_other_apps: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Overview {
    #[serde(rename = "_id")]
    id: String,
    proctoring: Option<Proctoring>,
    security_policy: Option<SecurityPolicy>,
    require_close_other_apps: Option<bool>,
}

fn decode_policy(payload: &Value) -> Result<AssessmentPolicy, String> {
    let invalid =
        || "The assessment service returned invalid security settings. Try again.".to_string();
    if payload.get("success").and_then(Value::as_bool) != Some(true) {
        return Err(invalid());
    }
    let assessment: Overview =
        serde_json::from_value(payload.get("assessment").cloned().ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
    if assessment.id.is_empty() {
        return Err(invalid());
    }

    let has_proctoring_config =
        assessment.proctoring.is_some() || assessment.security_policy.is_some();
    let proctoring = assessment.proctoring.unwrap_or_default();
    let security = assessment.security_policy.unwrap_or_default();
    let proctored = proctoring.mode.as_deref() != Some("non_proctored")
        && security.proctoring_mode.as_deref() != Some("NONE");
    let camera = [
        proctoring.use_camera,
        proctoring.require_camera,
        proctoring.enable_webcam,
    ];
    let microphone = [
        proctoring.use_microphone,
        proctoring.require_microphone,
        proctoring.enable_microphone,
    ];
    Ok(AssessmentPolicy {
        require_camera: proctored && has_proctoring_config && !camera.contains(&Some(false)),
        require_microphone: proctored
            && !microphone.contains(&Some(false))
            && (microphone.contains(&Some(true))
                || security.proctoring_mode.as_deref() == Some("STRICT")),
        require_close_apps: assessment
            .require_close_other_apps
            .or(security.require_close_other_apps)
            .unwrap_or(true),
        check_overlays: proctored,
    })
}

fn trusted_portal(url: &Url) -> bool {
    url.scheme() == "https"
        && (matches!(
            url.host_str(),
            Some("codeskill.com" | "codeskill.novaserve.cloud")
        ) && url.port().is_none()
            || option_env!("FRONTEND_ORIGIN")
                .and_then(|origin| Url::parse(origin).ok())
                .is_some_and(|portal| portal.origin() == url.origin()))
}

fn is_assessment_route(url: &Url, assessment_id: &str) -> bool {
    let path = format!("/assessments/{assessment_id}/take");
    url.path().trim_end_matches('/') == path
}

pub fn current_policy(window: &WebviewWindow) -> Option<AssessmentPolicy> {
    let url = window.url().ok()?;
    policy_for_url(window, &url)
}

pub fn policy_for_url(window: &WebviewWindow, url: &Url) -> Option<AssessmentPolicy> {
    let state = window.state::<AssessmentPolicyState>();
    let load = state.0.lock().ok()?;
    let (origin, assessment_id, policy) = load.verified.as_ref()?;
    (url.origin().ascii_serialization() == *origin && is_assessment_route(url, assessment_id))
        .then_some(*policy)
}

#[tauri::command]
pub async fn load_windows_assessment_overview(
    window: WebviewWindow,
    assessment_id: String,
    access_token: String,
) -> Result<Value, String> {
    if !cfg!(target_os = "windows") || crate::WINDOWS_DEVELOPMENT || window.label() != "exam-kiosk"
    {
        return Err("Windows production assessment policy is unavailable.".to_string());
    }
    let url = window
        .url()
        .map_err(|_| "Could not identify the assessment page.")?;
    if assessment_id.is_empty()
        || !assessment_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
        || !is_assessment_route(&url, &assessment_id)
        || !trusted_portal(&url)
        || !Url::parse(&crate::get_frontend_origin())
            .is_ok_and(|portal| portal.origin() == url.origin())
    {
        return Err("Open this assessment from the trusted CodeSkill student portal.".to_string());
    }
    if access_token.is_empty()
        || !access_token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    {
        return Err(
            "Sign in to the CodeSkill student portal and launch the assessment again.".to_string(),
        );
    }

    let state = window.state::<AssessmentPolicyState>();
    let generation = {
        let mut load = state
            .0
            .lock()
            .map_err(|_| "Could not initialize assessment security settings.")?;
        load.generation = load.generation.wrapping_add(1);
        load.verified = None;
        load.generation
    };
    let origin = url.origin().ascii_serialization();
    let host = url
        .host_str()
        .ok_or("The assessment page has no host.")?
        .to_owned();
    let port = url.port().unwrap_or(443);
    let path = format!("/api/assessments/{assessment_id}/overview");
    let payload = tauri::async_runtime::spawn_blocking(move || {
        fetch_overview(&host, port, &path, &access_token)
    })
    .await
    .map_err(|_| "Could not load the assessment security settings.")??;
    let policy = decode_policy(&payload)?;
    let current = window
        .url()
        .map_err(|_| "The assessment page has changed.")?;
    if current.origin().ascii_serialization() != origin
        || !is_assessment_route(&current, &assessment_id)
    {
        return Err(
            "The assessment page changed while its security settings were loading.".to_string(),
        );
    }
    let mut load = state
        .0
        .lock()
        .map_err(|_| "Could not store the assessment security settings.")?;
    if load.generation != generation {
        return Err("A newer assessment launch replaced these security settings.".to_string());
    }
    load.verified = Some((origin, assessment_id, policy));
    if let Ok(mut pending) = window
        .state::<crate::permissions_onboarding::StartupPermissionsState>()
        .pending_launch_url
        .lock()
    {
        *pending = None;
    }
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn non_proctored_lockdown_does_not_require_media_or_overlay_checks() {
        let policy = decode_policy(&json!({"success": true, "assessment": {
            "_id": "exam", "proctoring": {"mode": "non_proctored"},
            "requireLockdown": true, "requireCloseOtherApps": false
        }}))
        .unwrap();
        assert!(!policy.require_camera);
        assert!(!policy.require_microphone);
        assert!(!policy.require_close_apps);
        assert!(!policy.check_overlays);
    }

    #[test]
    fn proctored_policy_preserves_defaults_and_explicit_media_choices() {
        let default = decode_policy(&json!({"success": true, "assessment": {
            "_id": "exam", "proctoring": {"mode": "fully_proctored"}
        }}))
        .unwrap();
        assert!(default.require_camera && default.require_close_apps && default.check_overlays);
        assert!(!default.require_microphone);

        let custom = decode_policy(&json!({"success": true, "assessment": {
            "_id": "exam", "proctoring": {"mode": "partial_proctored", "useCamera": false, "useMicrophone": true},
            "securityPolicy": {"requireCloseOtherApps": false}
        }})).unwrap();
        assert!(!custom.require_camera);
        assert!(custom.require_microphone && custom.check_overlays);
        assert!(!custom.require_close_apps);
    }

    #[test]
    fn rejects_missing_policy_envelope_and_malformed_security_flags() {
        assert!(decode_policy(&json!({"success": true})).is_err());
        assert!(decode_policy(&json!({"success": true, "assessment": {
            "_id": "exam", "requireCloseOtherApps": "false"
        }}))
        .is_err());
    }
}

#[cfg(not(target_os = "windows"))]
fn fetch_overview(_host: &str, _port: u16, _path: &str, _token: &str) -> Result<Value, String> {
    Err("Windows production assessment policy is unavailable.".to_string())
}

#[cfg(target_os = "windows")]
fn fetch_overview(host: &str, port: u16, path: &str, token: &str) -> Result<Value, String> {
    use std::{ffi::c_void, ptr::null};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Networking::WinHttp::*;

    const NETWORK_ERROR: &str =
        "Could not reach the assessment service. Check your connection and try again.";
    const MAX_OVERVIEW_BYTES: usize = 2 * 1024 * 1024;
    struct HttpHandle(*mut c_void);
    impl HttpHandle {
        fn open(handle: *mut c_void) -> Result<Self, String> {
            (!handle.is_null())
                .then(|| Self(handle))
                .ok_or_else(|| NETWORK_ERROR.to_string())
        }
    }
    impl Drop for HttpHandle {
        fn drop(&mut self) {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
    let host: Vec<_> = host.encode_utf16().chain([0]).collect();
    let path: Vec<_> = path.encode_utf16().chain([0]).collect();
    let headers: Vec<_> = format!(
        "Authorization: Bearer {token}\r\nAccept: application/json\r\nCache-Control: no-cache\r\n"
    )
    .encode_utf16()
    .collect();
    let network_error = |_| NETWORK_ERROR.to_string();
    let body = unsafe {
        let session = HttpHandle::open(WinHttpOpen(
            w!("CodeSkill LockDown/1.0"),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, 4_000, 4_000, 4_000, 8_000).map_err(network_error)?;
        let connection =
            HttpHandle::open(WinHttpConnect(session.0, PCWSTR(host.as_ptr()), port, 0))?;
        let request = HttpHandle::open(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            PCWSTR(path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        let disabled =
            WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
        WinHttpSetOption(
            Some(request.0),
            WINHTTP_OPTION_DISABLE_FEATURE,
            Some(&disabled.to_ne_bytes()),
        )
        .map_err(network_error)?;
        WinHttpSendRequest(request.0, Some(&headers), None, 0, 0, 0).map_err(network_error)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(network_error)?;
        let mut status = 0u32;
        let mut size = std::mem::size_of_val(&status) as u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&mut status as *mut u32).cast()),
            &mut size,
            std::ptr::null_mut(),
        )
        .map_err(network_error)?;
        match status {
            200 => {}
            401 => return Err(
                "Your CodeSkill sign-in expired. Sign in to the student portal and launch again."
                    .to_string(),
            ),
            403 | 404 => {
                return Err("This assessment is unavailable to your CodeSkill account.".to_string())
            }
            _ => {
                return Err(format!(
                    "Could not load assessment security settings (HTTP {status}). Try again."
                ))
            }
        }
        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            let mut read = 0;
            WinHttpReadData(
                request.0,
                chunk.as_mut_ptr().cast(),
                chunk.len() as u32,
                &mut read,
            )
            .map_err(network_error)?;
            if read == 0 {
                break;
            }
            if body.len() + read as usize > MAX_OVERVIEW_BYTES {
                return Err("The assessment security settings response was too large.".to_string());
            }
            body.extend_from_slice(&chunk[..read as usize]);
        }
        body
    };
    serde_json::from_slice(&body)
        .map_err(|_| "The assessment service returned invalid security settings.".to_string())
}
