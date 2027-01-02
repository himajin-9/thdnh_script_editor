//! D-01 at the reviewed engine revisions. Only files beside the approved
//! executable are read. Nothing in a document, manifest or response is a path.
use super::*;
use serde_json::json;
use std::io::{Seek, SeekFrom};

const REVISION: &str = "9ac6c100854a25c2c2d60cbb89fe0900b59807db";
const THREE: &str = "00f1e8c32ce73cea3f6146f3ca2e803d590a309be127e05ec17d25d6cc5b442b";
const FOUR: &str = "80b309da2432764b52d6f6eb113a85a85011040f06d453bd726955b511c5fdb8";
const DIAGNOSTICS: &str = "ec286449ad09301505cced5bfe4745748cbaff2a";
const NEW_THREE: &str = "b90cc08cd79630907202342dee929c91e5ea2a5e4ffd7cd625c164de9f832b06";
const NEW_FOUR: &str = "6b1db2d059cf33a8530e44449d14b1d6b44abef5321614dc0bc6b965f42dde51";
const L01: &str = "fb848947e762286d386b63accc968fab4daebbd5";
const L01_THREE: &str = "8106965f298565172b01ff6dad4f63a6be9994213b92e67fe4c62d6604319ff2";
const L01_FOUR: &str = "e5c1fdb63f618edaa21adc25547f5b84b414637884f85bf730a4a5cbcf8164b1";
const L02: &str = "fcb4e9260d08d1f7ee1bea0cbd0818307caf1910";
const L02_THREE: &str = "f7db2138ac7f38e12bccd70b366c3dd9f1e402d482b2f2ea1bba4a5bae6f34c6";
const L02_FOUR: &str = "50cd15e980796e0e486665483106c4196fc90ab47189350c67f15da22d9670c6";
const A03: &str = "60f0a58a971f39842ad9a8c53e111643417283c1";
const A03_THREE: &str = "9ae0be6e792f3e2c17db1e25da286783310090375dfd1e4c9e04df421db332f6";
const A03_FOUR: &str = "b14a58c6abc0a45c1fc99b88cd725d96a91e8676d9e210d775664d916176671f";
// #333 merge, never the pre-retry candidate or its product-only dictionaries.
const B1: &str = "3ee08e2abcc7dd24d438123e9e54d645e1825e3b";
const B1_THREE: &str = "019e90072d5558c58c9b7ed4f975e32786d8669d2d4d4c1264831765cb06f33d";
const B1_FOUR: &str = "66b690a52b6054a9deb30d25160f4f73dd4f670bb63229b96c8afa0286cce4b8";
// #334 after the forced-deletion fix. The first candidate has the same
// function entries, so neither the entry count nor their names identify it.
const B2: &str = "a1e23814a92d3385e8a855f6f60c5478fea1d911";
const B2_THREE: &str = "a040e5453eac7e1e1327010bb14f1a0b7d1b6920e3a1e2a055d94d0242c5e150";
const B2_FOUR: &str = "bf7f8d75a9b88e4572fb08ffb6ee89a1454777b3fc04a0c8e8c04fc8f528e35e";
// #335 integration. #336 only supplies the joint test material.
const B3: &str = "19864f487987e315d7865b9249a15d9b5b5e644a";
const B3_THREE: &str = "12bfc001be42c87e6c3fd0f999527d8dbd170628a0770ec84171a7b5355ba378";
const B3_FOUR: &str = "100a56f443a0ac62e996a18c095db7e653dfbf580ab32efc8197ec7721bd559a";
// Phase 15 developer build (engine #351). Same B3 entries, distinct
// source revision and canonical documents. Never mix the two pairs.
const PHASE15: &str = "f6836fa61a8e682246be7ae84372c4a38a796450";
const PHASE15_THREE: &str = "b91cd2c9c1442458eb32ea1cd240e6aaec75b87e08e75b3afda2c66216ac0033";
const PHASE15_FOUR: &str = "e7bb8ad1e44afb78b615cffe9303bf0a80d3305e41873159ff5aa7476a2de3d5";
// Engine #357, three-product Preview. The later GUI merge is not its build revision.
const PHASE15_PRODUCTS: &str = "0adb5dff4aa5e4963ba6116b4da0b3ba046ffad4";
const PHASE15_PRODUCTS_THREE: &str =
    "d814779efccffdd2572f9183735b60c5abe0c85b2a10519efe07f660dd193d42";
const PHASE15_PRODUCTS_FOUR: &str =
    "283b381f4cb4f92369a7b5662da39877f242d382e5406bd0dbf4b3abb73996f1";
// Engine #302, 2.0.0 review build. Only the producer changed in the B3 dictionaries.
const PHASE15_200: &str = "2be0f1190ea4c5b3daf2eadb2d872e75d40568d6";
const PHASE15_200_THREE: &str = "3fc0967ada3cd9d9cc955e44b4f593d4dcc856080f94cbdf5f440094106877f3";
const PHASE15_200_FOUR: &str = "6581265f33a61359a0be7320f2ae6a4c8b6047264e5b86019aa7c2eba4406f43";
const A02: &str = "1ec8246896e9b442be61dbc2793c7f9cfd077451";
const A02_THREE: &str = "bef59ce880d12022948a59c8093cd8db96b5d35c1d5993c9359351b2e02ec567";
const A02_FOUR: &str = "3bd7a2e11bebce9947bdda60c9c230274866e66ddb040f23f79b0691f78d572b";
const A01: &str = "563b64e7efab11f3459fea8446ae55ff885d82f9";
const A01_THREE: &str = "f8006792c288988f4b87397bddb0fd12d558627d6254e798d05224de0c1ac48f";
const A01_FOUR: &str = "1f0434936bd00c2b1cce9f18e575bd8cb33538896b57bf56a894b0c9291e5e7d";
const L03: &str = "3b8ec5ad9a183b2c57a2abc19fbc768773281a8b";
const L03_THREE: &str = "d8ffb4c41e224685fdbb7fb9d84b46d5fb94ceb6acffc8bec355f450b4c3adbb";
const L03_FOUR: &str = "7ef251979d28391918b203f9b43b6c0c177aa0f4f56478250b59c70a01df22fe";
const L05: &str = "338d601ea5a72a5ba86a1d541cf03281c84ec29d";
const L05_THREE: &str = "2348ee936c40956cbf1a0a0c15323fc1a442661330129c2da253f72145fb7a40";
const L05_FOUR: &str = "7e2266dde877f6ea9ad7eed4be0c877e334461badb25fef8aa9e2747c69d299e";
const UNAVAILABLE: &str = "診断 2 未確認。対応本体と th_dnh.exe.diagnostics.json を確認し、再照会してください。従来のログを使うには診断 2 をオフにしてください。";
const MISSING: &str = "世代 4 未確認。対応する本体・世代情報・両辞書を同じフォルダに置き「起動して照会」を行ってください。";
const MISMATCH: &str = "世代 4 未確認。世代情報または辞書の版・内容・生成元が一致しません。";
const UNKNOWN: &str = "世代 4 未確認。照会の応答を確認できません。";

// serde_json keeps the last duplicate key. In valid JSON each object key
// consumes exactly one colon outside strings, including for escaped names.
// Check that the parsed tree retained every key, including nested ones.
fn strict(raw: &[u8]) -> Result<Value> {
    fn keys(v: &Value) -> usize {
        match v {
            Value::Object(map) => map.len() + map.values().map(keys).sum::<usize>(),
            Value::Array(items) => items.iter().map(keys).sum(),
            _ => 0,
        }
    }
    let data = serde_json::from_slice(raw).map_err(|_| MISMATCH)?;
    let (mut quote, mut escape, mut count) = (false, false, 0);
    for b in raw {
        if escape {
            escape = false;
            continue;
        }
        match b {
            b'\\' if quote => escape = true,
            b'"' => quote = !quote,
            b':' if !quote => count += 1,
            _ => (),
        }
    }
    if count != keys(&data) {
        return Err(MISMATCH.into());
    }
    Ok(data)
}

fn read(mut file: &File, max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(0)).map_err(|_| MISSING)?;
    file.take((max + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| MISSING)?;
    if bytes.len() > max {
        return Err(MISMATCH.into());
    }
    Ok(bytes)
}

// Keep write/delete locks on both dictionaries and the extension manifest
// through the secondary probe and (for an explicit command) child creation.
pub(super) struct Verified {
    _files: [File; 3],
    pins: [&'static str; 3],
}
impl Verified {
    pub(super) fn syntax(&self) -> Syntax {
        match self.pins[0] {
            B3 | PHASE15 | PHASE15_PRODUCTS | PHASE15_200 => Syntax::EffectWait,
            B2 => Syntax::TaskGroups,
            B1 => Syntax::Attack,
            A03 => Syntax::Transform,
            A02 => Syntax::Velocity,
            A01 => Syntax::Random,
            L03 => Syntax::Constants,
            L05 => Syntax::IndexedCompound,
            L02 => Syntax::DoWhileAndContinue,
            L01 => Syntax::DoWhile,
            _ => Syntax::Generations,
        }
    }

    pub(super) fn summary(&self) -> String {
        let [revision, three, four] = self.pins;
        let status = |enabled| if enabled { "対応" } else { "未対応" };
        let do_while = status(self.syntax().do_while());
        let loop_continue = status(self.syntax().loop_continue());
        let indexed = status(self.syntax().indexed_compound());
        let constants = status(self.syntax().constants());
        let random = status(self.syntax().random());
        let velocity = status(self.syntax().velocity());
        let transform = status(self.syntax().transform());
        let attack = status(self.syntax().attack());
        let tasks = status(self.syntax().task_groups());
        let effect = status(self.syntax().effect_wait());
        let count = generation_four_count(revision);
        format!("世代照会 1 一致　対応 3・4（既定 3）　辞書 v2 / {revision}\n世代 3　903 件　SHA-256 {three}\n世代 4　{count} 件　SHA-256 {four}\n世代 4 の do-while（L-01）{do_while}　continue（L-02）{loop_continue}\n単添字複合代入（L-05 前半）{indexed}　const・enum（L-03）{constants}\nRandom::Real・Random::Int（A-01）{random}\nMove::SetVelocity（A-02）{velocity}\nRender::SetTransform（A-03）{transform}\nプレイモードと攻撃終了（B1）{attack}\nタスクグループ（B2）{tasks}\n演出待機（B3）{effect}")
    }
}

fn generation_four_count(revision: &str) -> usize {
    match revision {
        B3 | PHASE15 | PHASE15_PRODUCTS | PHASE15_200 => 927,
        B2 => 926,
        B1 => 922,
        A03 => 914,
        A02 => 913,
        A01 => 912,
        _ => 910,
    }
}

// The revision must already be allowlisted. Never select pins from a version string.
fn product_version(revision: &str) -> &'static str {
    match revision {
        PHASE15_200 => "2.0.0",
        _ => "1.0.1",
    }
}

fn capability_line(build: &str, revision: &str) -> String {
    let build = serde_json::to_string(build).expect("String is JSON");
    format!(concat!(
        "{{\"generationQueryVersion\":1,\"protocol\":1,\"product\":\"th_dnh\",\"version\":\"{}\",",
        "\"commit\":\"{}\",\"buildId\":{},\"defaultGeneration\":3,\"generations\":[3,4],",
        "\"dictionaryVersion\":2,\"dictionaries\":{{\"3\":\"th_dnh.g3.v2.json\",\"4\":\"th_dnh.g4.v2.json\"}}}}\n"
    ),product_version(revision),revision,build)
}

fn baseline(target: &Matched, v1: &[u8]) -> Result<[&'static str; 3]> {
    let Identity { build, hash } = &target.identity;
    let base = strict(v1)?;
    let pins = match base["commit"].as_str() {
        Some(REVISION) => [REVISION, THREE, FOUR],
        Some(DIAGNOSTICS) => [DIAGNOSTICS, NEW_THREE, NEW_FOUR],
        Some(L01) => [L01, L01_THREE, L01_FOUR],
        Some(L02) => [L02, L02_THREE, L02_FOUR],
        Some(B3) => [B3, B3_THREE, B3_FOUR],
        Some(PHASE15) => [PHASE15, PHASE15_THREE, PHASE15_FOUR],
        Some(PHASE15_PRODUCTS) => [
            PHASE15_PRODUCTS,
            PHASE15_PRODUCTS_THREE,
            PHASE15_PRODUCTS_FOUR,
        ],
        Some(PHASE15_200) => [PHASE15_200, PHASE15_200_THREE, PHASE15_200_FOUR],
        Some(B2) => [B2, B2_THREE, B2_FOUR],
        Some(B1) => [B1, B1_THREE, B1_FOUR],
        Some(A03) => [A03, A03_THREE, A03_FOUR],
        Some(A02) => [A02, A02_THREE, A02_FOUR],
        Some(A01) => [A01, A01_THREE, A01_FOUR],
        Some(L03) => [L03, L03_THREE, L03_FOUR],
        Some(L05) => [L05, L05_THREE, L05_FOUR],
        _ => return Err(MISSING.into()),
    };
    if base
        != json!({"protocol":1,"product":"th_dnh","version":product_version(pins[0]),"commit":pins[0],
        "buildId":build,"options":FLAGS,"logVersion":1,"dictionaryVersion":null,"checkVersion":1})
    {
        return Err(MISSING.into());
    }
    let info = strict(&read(&target.info, MAX)?)?;
    if info
        != json!({"manifestVersion":1,"exe":"th_dnh.exe","sha256":hash,"buildId":build,"protocol":1})
    {
        return Err(MISMATCH.into());
    }
    Ok(pins)
}

fn preflight(root: &Path, target: &Matched, v1: &[u8]) -> Result<(Verified, Value)> {
    let Identity { build, hash } = &target.identity;
    let pins @ [revision, three, four] = baseline(target, v1)?;
    let open = |name: &str| locked(&root.join(name)).map_err(|_| MISSING);
    let meta = open("th_dnh.exe.generations.json")?;
    let expected = capability_line(build, revision);
    let caps = strict(expected.as_bytes())?;
    if strict(&read(&meta, MAX)?)?
        != json!({"generationManifestVersion":1,"exe":"th_dnh.exe",
        "sha256":hash,"capabilities":caps,"dictionarySha256":{"3":three,"4":four}})
    {
        return Err(MISMATCH.into());
    }
    let g3 = open("th_dnh.g3.v2.json")?;
    let g4 = open("th_dnh.g4.v2.json")?;
    // Pin the complete canonical documents, not just their self-reported
    // hashes. This also fixes every field, argument, alias and the row order.
    for (file, generation, rows, digest) in [
        (&g3, 3, 903, three),
        (&g4, 4, generation_four_count(revision), four),
    ] {
        let bytes = read(file, 512 * 1024)?;
        let actual: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if actual != digest {
            return Err(MISMATCH.into());
        }
        let doc = strict(&bytes)?;
        if doc["commit"] != revision
            || doc["dictionaryVersion"] != 2
            || doc["generation"] != generation
            || doc["entries"].as_array().map(Vec::len) != Some(rows)
        {
            return Err(MISMATCH.into());
        }
    }
    // Same embedded record check as the official sidecar generator. A copied
    // manifest and a v1 answer by themselves never opt an older engine in.
    let image = read(&target.exe, 64 * 1024 * 1024)?;
    if !embedded(&image, b"{\"generationQueryVersion\":", expected.as_bytes())
        || !image
            .windows(v1.len() + 1)
            .any(|bytes| bytes.ends_with(&[0]) && bytes.starts_with(v1))
    {
        return Err(MISMATCH.into());
    }
    Ok((
        Verified {
            _files: [meta, g3, g4],
            pins,
        },
        caps,
    ))
}

pub(super) fn verify(root: &Path, target: &Matched, v1: &[u8]) -> Result<Verified> {
    let (files, expected) = preflight(root, target, v1)?;
    probe(root, "--generations=1", expected)?;
    Ok(files)
}

fn embedded(image: &[u8], marker: &[u8], expected: &[u8]) -> bool {
    let mut matches = image
        .windows(marker.len())
        .enumerate()
        .filter(|(_, b)| *b == marker);
    let Some((offset, _)) = matches.next() else {
        return false;
    };
    matches.next().is_none()
        && image[offset..].starts_with(expected)
        && image.get(offset + expected.len()) == Some(&0)
}

fn probe(root: &Path, flag: &'static str, expected: Value) -> Result<()> {
    let answer = exchange(root, Some(flag), Duration::from_secs(5)).map_err(|_| UNKNOWN)?;
    let line = answer.strip_suffix(b"\n").ok_or(UNKNOWN)?;
    if line.contains(&b'\n') || line.contains(&b'\r') || strict(line)? != expected {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

// A separate opt-in. Neither the generation manifest nor a successful
// generations query is evidence for diagnostics (in either direction).
pub(super) fn diagnostics(root: &Path, target: &Matched, v1: &[u8]) -> Result<File> {
    check_diagnostics(root, target, v1).map_err(|_| UNAVAILABLE.to_owned())
}

fn check_diagnostics(root: &Path, target: &Matched, v1: &[u8]) -> Result<File> {
    let Identity { build, hash } = &target.identity;
    let revision = baseline(target, v1)?[0];
    if !matches!(
        revision,
        DIAGNOSTICS
            | L01
            | L02
            | L05
            | L03
            | A01
            | A02
            | A03
            | B1
            | B2
            | B3
            | PHASE15
            | PHASE15_PRODUCTS
            | PHASE15_200
    ) || !build
        .strip_prefix("win11-x64-")
        .is_some_and(|s| (1..=128).contains(&s.len()) && s.bytes().all(|b| (32..=126).contains(&b)))
    {
        return Err(UNAVAILABLE.into());
    }
    let meta = locked(&root.join("th_dnh.exe.diagnostics.json"))?;
    let expected = format!(
        concat!(
            "{{\"diagnosticVersion\":2,\"protocol\":1,\"product\":\"th_dnh\",\"version\":\"{}\",",
            "\"commit\":\"{}\",\"buildId\":{},\"logVersion\":2,\"columnUnit\":\"unicodeScalar\",",
            "\"indexBase\":1,\"maxCallers\":8}}\n"
        ),
        product_version(revision),
        revision,
        serde_json::to_string(build).expect("String is JSON")
    );
    let caps = strict(expected.as_bytes())?;
    if strict(&read(&meta, MAX)?)?
        != json!({"diagnosticManifestVersion":1,
        "exe":"th_dnh.exe","sha256":hash,"capabilities":caps})
    {
        return Err(UNAVAILABLE.into());
    }
    let image = read(&target.exe, 64 * 1024 * 1024)?;
    if !embedded(&image, b"{\"protocol\":1,\"product\":\"th_dnh\",", v1)
        || !embedded(&image, b"{\"diagnosticVersion\":", expected.as_bytes())
    {
        return Err(UNAVAILABLE.into());
    }
    probe(root, "--diagnostics=2", caps)?;
    Ok(meta)
}

#[cfg(test)]
#[test]
fn duplicate_nested_keys_are_rejected_without_rejecting_literals() {
    assert!(strict(br#"{"meta":[{"x":1,"\u0078":1}]}"#).is_err());
    assert!(strict(br#"{"meta":"\",\"key\":",":":"\\"}"#).is_ok());
}

#[cfg(test)]
#[test]
fn phase15_requires_its_own_revision_and_dictionary_pair() {
    use std::fs;
    let dir = crate::engine::tests::fixture("phase15", "unused");
    let info = dir.0.join("th_dnh.exe.editor.json");
    let mut manifest = strict(&fs::read(&info).unwrap()).unwrap();
    manifest["sha256"] = json!(manifest["sha256"].as_str().unwrap().to_ascii_lowercase());
    fs::write(info, manifest.to_string()).unwrap();
    let target = super::verify(&dir.0).unwrap();
    let resolve_version = |commit: &str, version: &str| {
        let v1 = json!({"protocol":1,"product":"th_dnh","version":version,"commit":commit,
            "buildId":"test","options":FLAGS,"logVersion":1,"dictionaryVersion":null,"checkVersion":1});
        baseline(&target, v1.to_string().as_bytes())
    };
    let resolve = |commit: &str| resolve_version(commit, "1.0.1");
    assert_eq!(resolve(B3).unwrap(), [B3, B3_THREE, B3_FOUR]);
    assert_eq!(
        resolve(PHASE15).unwrap(),
        [PHASE15, PHASE15_THREE, PHASE15_FOUR]
    );
    assert_ne!(PHASE15_THREE, B3_THREE);
    assert_ne!(PHASE15_FOUR, B3_FOUR);
    assert_eq!(generation_four_count(PHASE15), 927);
    assert!(resolve(&PHASE15[..8]).is_err());
    assert_eq!(
        resolve(PHASE15_PRODUCTS).unwrap(),
        [
            PHASE15_PRODUCTS,
            PHASE15_PRODUCTS_THREE,
            PHASE15_PRODUCTS_FOUR
        ]
    );
    assert_ne!(PHASE15_PRODUCTS_THREE, PHASE15_THREE);
    assert_ne!(PHASE15_PRODUCTS_FOUR, PHASE15_FOUR);
    assert_eq!(generation_four_count(PHASE15_PRODUCTS), 927);
    assert!(resolve(&PHASE15_PRODUCTS[..8]).is_err());
    assert_eq!(
        resolve_version(PHASE15_200, "2.0.0").unwrap(),
        [PHASE15_200, PHASE15_200_THREE, PHASE15_200_FOUR]
    );
    assert_eq!(generation_four_count(PHASE15_200), 927);
    assert!(resolve(PHASE15_200).is_err());
    assert!(resolve_version(PHASE15_200, "2.0.1").is_err());
    for wrong in [
        &PHASE15_200[..8],
        PHASE15_PRODUCTS,
        PHASE15,
        B3,
        "def5e5327604073c22b1f6f52f50a9815a8b9895",
    ] {
        assert!(resolve_version(wrong, "2.0.0").is_err());
    }
    // Neither the PR tip nor the integration commit produced the tested ZIP.
    assert!(resolve("430494b2019fc4017b47a11fdc4d7ad0689b7e32").is_err());
    assert!(resolve("78bf8279cbceef4991c88d2491af8b4cb64ae345").is_err());
    assert!(resolve("23da33c31d7e6f7a103bd59cab99626626a5319c").is_err());
}

#[cfg(test)]
#[test]
fn phase15_product_query_bytes_include_exact_version_and_build() {
    let line = capability_line("win11-x64-Jan  1 2027-01:46:10", PHASE15_200);
    assert_eq!(line.len(), 303);
    assert_eq!(
        Sha256::digest(line.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>(),
        "143aece3b2ac394df36df777817acd36435d9884ddb02ddfc9fcbaac36abbe1a"
    );
}

#[cfg(all(test, unix))]
#[path = "d01_tests.rs"]
mod contract;

#[cfg(all(test, unix))]
#[path = "diagnostic_tests.rs"]
mod diagnostic_tests;
