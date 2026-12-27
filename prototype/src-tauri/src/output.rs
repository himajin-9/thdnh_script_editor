// A short JSON line of host-issued IDs and stamps, then the exact file bytes.
// The destination is supplied exclusively by the native save dialog.
use crate::{copy, linked, storage};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "保存データが不正です。";
const CHANGED: &str = "原稿または依存先に外部変更があります。確認して再生成してください。";
const EXPORT_LIMIT: usize = 16 * 1024 * 1024;

pub struct Output<'a> {
    ids: Vec<String>,
    versions: Vec<(String, String)>,
    bytes: &'a [u8],
}
impl<'a> Output<'a> {
    pub fn parse(body: &'a [u8], analysis: bool) -> Result<Self> {
        let index = body
            .iter()
            .take(128 * 1024)
            .position(|b| *b == b'\n')
            .ok_or(INVALID)?;
        let (ids, versions): (Vec<String>, Vec<(String, String)>) =
            serde_json::from_slice(&body[..index]).map_err(|_| INVALID)?;
        let bytes = &body[index + 1..];
        if analysis {
            if versions.len() > 256
                || bytes.len() > EXPORT_LIMIT
                || std::str::from_utf8(bytes).is_err()
            {
                return Err("解析出力は UTF-8、16 MiB・256原稿までです。");
            }
        } else if !versions.is_empty() || bytes.len() > storage::LIMIT {
            return Err("原稿保存は 4 MiB までです。");
        }
        Ok(Self {
            ids,
            versions,
            bytes,
        })
    }
    pub fn save(&self, path: &Path, resolve: impl Fn(&str) -> Result<PathBuf>) -> Result<String> {
        if !linked::local(path) || !path.parent().is_some_and(storage::plain) {
            return Err("ローカルの通常フォルダに新しい .txt ファイルを指定してください。");
        }
        let target = path.to_string_lossy().to_lowercase();
        for id in &self.ids {
            let open = resolve(id)?;
            if open == path || open.to_string_lossy().to_lowercase() == target {
                return Err("開いている原稿と異なる名前を選んでください。");
            }
        }
        for (id, version) in &self.versions {
            let source = resolve(id)?;
            if storage::folder_info(&source).map_err(|_| CHANGED)?.0 != *version {
                return Err(CHANGED);
            }
        }
        copy::save(path, self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::fixture;
    use std::fs;

    #[test]
    fn preserve_bytes_and_protect_open_names() {
        let dir = fixture("output-copy", "test");
        let original = dir.0.join("原稿.txt");
        let copy = dir.0.join("コピー.txt");
        let resolve = |id: &str| {
            if id == "0" {
                Ok(original.clone())
            } else {
                Err(INVALID)
            }
        };
        let data = b"[[\"0\"],[]]\n\xff\xfeA\x00\r\x00\n\x00";
        let output = Output::parse(data, false).unwrap();
        // A deleted file can still be open in a tab. Don't silently recreate it.
        assert!(output.save(&dir.0.join("原稿.TXT"), resolve).is_err());
        assert!(!original.exists());
        assert!(output.save(&dir.0.join("wrong.dnh"), resolve).is_err());
        let stamp = output.save(&copy, resolve).unwrap();
        assert_eq!(
            storage::read(&copy).unwrap(),
            (stamp, b"\xff\xfeA\x00\r\x00\n\x00".to_vec())
        );
        assert!(Output::parse(b"[[],[]]\nnew", false)
            .unwrap()
            .save(&copy, resolve)
            .is_err());
        assert_eq!(fs::read(&copy).unwrap(), output.bytes);
        assert!(storage::read_checked(&copy, storage::LIMIT, Some("wrong-id")).is_err());
        assert!(output
            .save(&dir.0.join("bad.txt"), |_| Err(INVALID))
            .is_err());
    }

    #[test]
    fn recheck_inputs_after_destination_selection() {
        let dir = fixture("output-dependencies", "test");
        let source = dir.0.join("親.txt");
        let child = dir.0.join("子.dnh");
        let target = dir.0.join("解析.txt");
        fs::write(&source, b"parent").unwrap();
        fs::write(&child, b"child").unwrap();
        let resolve = |id: &str| match id {
            "0" => Ok(source.clone()),
            "1" => Ok(child.clone()),
            _ => Err(INVALID),
        };
        let metadata = serde_json::json!([
            ["0"],
            [
                ["0", storage::stamp(&source).unwrap()],
                ["1", storage::stamp(&child).unwrap()]
            ]
        ]);
        let body = format!("{metadata}\n解析結果\n");
        let output = Output::parse(body.as_bytes(), true).unwrap();
        output.save(&target, resolve).unwrap();
        assert_eq!(fs::read(&target).unwrap(), "解析結果\n".as_bytes());
        fs::write(&child, b"external change").unwrap();
        let second = dir.0.join("second.txt");
        assert_eq!(output.save(&second, resolve).unwrap_err(), CHANGED);
        assert!(!second.exists());
        assert_eq!(fs::read(&source).unwrap(), b"parent");
        assert_eq!(fs::read(&child).unwrap(), b"external change");
    }

    #[test]
    fn validate_limits_and_encoding() {
        for body in [b"invalid\n".as_slice(), b"[[],[]]", b"[[],[]]\n\xff"] {
            assert!(Output::parse(body, true).is_err());
        }
        let mut body = b"[[],[]]\n".to_vec();
        let header = body.len();
        body.resize(header + storage::LIMIT + 1, b'x');
        assert!(Output::parse(&body, false).is_err());
        assert!(Output::parse(&body, true).is_ok());
        body.resize(header + EXPORT_LIMIT + 1, b'x');
        assert!(Output::parse(&body, true).is_err());
        let extra =
            serde_json::to_string(&(Vec::<String>::new(), vec![("0", "v"); 257])).unwrap() + "\n";
        assert!(Output::parse(extra.as_bytes(), true).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuse_redirected_output() {
        let dir = fixture("output-links", "test");
        let alias = dir.0.join("link");
        std::os::unix::fs::symlink(&dir.0, &alias).unwrap();
        let output = Output::parse(b"[[],[]]\nabc", true).unwrap();
        assert!(output
            .save(&alias.join("bad.txt"), |_| Err(INVALID))
            .is_err());
        assert!(!dir.0.join("bad.txt").exists());
    }
}
