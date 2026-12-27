use std::{fs::OpenOptions, io::Write, path::Path};

pub fn save(path: &Path, bytes: &[u8]) -> Result<String, &'static str> {
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("txt"))
    {
        return Err("新しい .txt ファイルを指定してください。");
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| "新規作成できません。書き込み可能な場所で未使用の名前を指定してください。")?;
    let (id, _) = crate::storage::identity(&file)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "書き込みに失敗しました。不完全なコピーが残っている可能性があります。")?;
    drop(file);
    let failed = "作成したファイルを確認できません。保存先を確認してください。";
    let (stamp, after) =
        crate::storage::read_checked(path, bytes.len(), Some(&id)).map_err(|_| failed)?;
    if after != bytes {
        return Err(failed);
    }
    Ok(stamp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn exact_bytes_and_no_replace() {
        let dir = std::env::temp_dir().join(format!("ph3-copy-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        assert!(save(&dir.join("other.cmd"), b"").is_err());
        for (i, data) in [
            b"\x82\xa0\r\n".as_slice(),
            b"\xef\xbb\xbf\n",
            b"\xff\xfeB0\r\0\n\0",
            b"",
        ]
        .iter()
        .enumerate()
        {
            let path = dir.join(format!("試験{i}.TXT"));
            save(&path, data).unwrap();
            assert!(save(&path, b"replacement").is_err());
            assert_eq!(&fs::read(&path).unwrap(), data);
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }
}
