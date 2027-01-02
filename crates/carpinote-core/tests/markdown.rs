//! The cases of `fixtures/markdown.json`, which the editor checks too, and what only the core does.

use carpinote_core::{doc_json_from_markdown, open, pack, PackAsset, PackInput};
use serde::Deserialize;
use serde_json::{json, Map, Value};

#[derive(Deserialize)]
struct Case {
    name: String,
    markdown: Vec<String>,
    #[serde(default)]
    chips: Vec<Map<String, Value>>,
    doc: Value,
}

fn without_ids(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.remove("id");
            fields.values_mut().for_each(without_ids);
        }
        Value::Array(items) => items.iter_mut().for_each(without_ids),
        _ => {}
    }
}

fn doc(markdown: &str, chips: &[Map<String, Value>]) -> Value {
    serde_json::from_str(&doc_json_from_markdown("Note", markdown, chips, "t")).unwrap()
}

#[test]
fn gives_the_blocks_of_the_editor() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("fixtures/markdown.json")).unwrap();
    for case in cases {
        let mut found = doc(&case.markdown.join("\n"), &case.chips);
        without_ids(&mut found);
        assert_eq!(found, case.doc, "{}", case.name);
    }
}

#[test]
fn every_id_is_different_and_the_same_input_gives_the_same_bytes() {
    let markdown = "# A\n\n- b\n\n| a | b |\n|---|---|\n| ![x](a.png) | ![x](a.png) |\n";
    let chips = [chip(
        json!({ "archivePath": "assets/01-a.png", "assetName": "a.png" }),
    )];
    let first = doc_json_from_markdown("Note", markdown, &chips, "s1");
    assert_eq!(
        first,
        doc_json_from_markdown("Note", markdown, &chips, "s1")
    );
    let mut ids: Vec<&str> = first.split("\"id\": \"").skip(1).collect();
    ids.iter_mut()
        .for_each(|id| *id = id.split('"').next().unwrap());
    assert_eq!(ids.len(), 5);
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 5, "{first}");
}

fn chip(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn a_chip_keeps_what_it_had_and_its_diagram_is_not_repeated_as_code() {
    let code = "flowchart LR\n```\n  a --> b";
    let chips = [chip(json!({
        "archivePath": "assets/01-d.svg", "assetName": "d.svg", "caption": "Old", "width": 10, "height": 20,
        "files": [{ "archivePath": "assets/02-d.png", "role": "source" }],
        "diagram": { "kind": "mermaid", "version": 1, "code": code }, "later": [1]
    }))];
    let other = "```mermaid\nflowchart TD\n```";
    let fence = format!("````mermaid\n{code}\n````");
    let note = doc(
        &format!("![](assets/01-d.svg)\n\n{fence}\n\n{other}\n"),
        &chips,
    );
    let blocks = note["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 2, "{note:#}");
    let kept = &blocks[0]["children"][0];
    assert_eq!(
        (&kept["caption"], &kept["width"], &kept["later"]),
        (&json!("Old"), &json!(10), &json!([1]))
    );
    assert_eq!(kept["files"][0]["role"], "source");
    assert_eq!(blocks[1]["type"], "codeblock");
}

#[test]
fn the_result_is_packed_into_a_note_that_opens() {
    let chips = [chip(
        json!({ "archivePath": "assets/01-a.mp4", "assetName": "a.mp4", "sizeBytes": 3 }),
    )];
    let markdown = "# Title\n\n[Video: Demo](assets/01-a.mp4)\n";
    let doc_json = doc_json_from_markdown("Note", markdown, &chips, "s");
    let bytes = pack(
        PackInput {
            markdown: markdown.into(),
            doc_json: doc_json.clone(),
            meta: "{}".into(),
            title: "Note".into(),
            assets: vec![PackAsset {
                export_name: "01-a.mp4".into(),
                bytes: vec![1, 2, 3],
            }],
            bundle: None,
            source_version: 0,
        },
        1_700_000_000_000,
    )
    .unwrap();
    let opened = open(&bytes).unwrap();
    assert_eq!(opened.doc_json, Some(doc_json));
    assert_eq!((opened.source_version, opened.assets.len()), (4, 1));
}

#[test]
fn marks_without_an_end_do_not_take_forever() {
    let tokens = [
        "[", "![", "![\\", "**", "~~a", "<u>", "`", "*a", "|", "[a](", "](", "[\\]", "![\\]",
        "[\\](",
    ];
    for (token, end) in tokens
        .iter()
        .flat_map(|token| ["", ")", "]()", "](a)"].map(|end| (token, end)))
    {
        let markdown = token.repeat(100_000 / token.len()) + end;
        let start = std::time::Instant::now();
        doc(&markdown, &[]);
        assert!(
            start.elapsed().as_secs() < 5,
            "{token} {end}: {:?}",
            start.elapsed()
        );
    }
}
