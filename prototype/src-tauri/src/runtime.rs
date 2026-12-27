// WebView2 SDK 1.0.3800.47, CoreWebView2EnvironmentOptions.ReleaseChannels:
// the environment variable takes channel IDs (Stable=0, Beta=1), not API flags.
pub const EVERGREEN: (&str, &str) = ("WEBVIEW2_RELEASE_CHANNELS", "0");

pub fn stable_version(version: &str) -> bool {
    let mut parts = version.split('.');
    let mut nonzero = false;
    for _ in 0..4 {
        let Some(part) = parts.next() else {
            return false;
        };
        if !part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        let Ok(value) = part.parse::<u32>() else {
            return false;
        };
        nonzero |= value != 0;
    }
    nonzero && parts.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evergreen_uses_stable_channel_id() {
        assert_eq!(EVERGREEN, ("WEBVIEW2_RELEASE_CHANNELS", "0"));
        assert!(stable_version("140.0.3485.54"));
    }

    #[test]
    fn reject_preview_or_missing_runtime() {
        for version in [
            "",
            "0.0.0.0",
            "140.0.1",
            "140.0..1",
            "140.0.1.2.3",
            "140.0.1.2 beta",
            "140.0.1.2 dev",
            "140.0.1.2 canary",
        ] {
            assert!(!stable_version(version), "{version}");
        }
    }
}
