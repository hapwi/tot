use super::*;

#[test]
fn project_pr_diff_parser_preserves_numbering_and_code_whitespace() {
    let patch = concat!(
        "diff --git a/src/a b/src/a\r\n",
        "index 123..456 100644\r\n",
        "--- a/src/a\r\n+++ b/src/a\r\n",
        "@@ -8,3 +10,3 @@ example()\r\n",
        " \tif ok {  \r\n",
        "---- literal old\r\n",
        "++++ literal new\r\n",
        " \r\n",
        "@@ -50 +52,0 @@\r\n",
        "-last\r\n",
        "\\ No newline at end of file\r\n",
    );
    let set = PatchSet::new(patch.into());
    let file = set.file("src/a").unwrap();
    assert_eq!(file.text().as_str(), patch);
    let review = file.review();
    assert_eq!(review.issue, None);
    assert_eq!((review.additions, review.deletions), (1, 2));
    let actual: Vec<_> = review
        .rows
        .iter()
        .map(|row| match row {
            ReviewRow::Hunk {
                before,
                after,
                heading,
            } => format!("{before:?} {after:?} {}", &patch[heading.clone()]),
            ReviewRow::Code { kind, text } => format!("{kind:?}: {:?}", &patch[text.clone()]),
            ReviewRow::NoNewline => "missing newline".into(),
        })
        .collect();
    assert_eq!(
        actual,
        [
            "8..11 10..13 example()",
            "Context { before: 8, after: 10 }: \"\\tif ok {  \"",
            "Removed(9): \"--- literal old\"",
            "Added(11): \"+++ literal new\"",
            "Context { before: 10, after: 12 }: \"\"",
            "50..51 52..52 ",
            "Removed(50): \"last\"",
            "missing newline",
        ]
    );
}

#[test]
fn project_pr_diff_parser_maps_binary_renamed_and_deleted_files() {
    let renamed = concat!(
        "diff --git a/old name \"b/caf\\303\\251.txt\"\n",
        "similarity index 100%\nrename from old name\nrename to \"caf\\303\\251.txt\"\n",
    );
    let binary = concat!(
        "diff --git a/my b/asset.png b/my b/asset.png\n",
        "Binary files a/my b/asset.png and b/my b/asset.png differ\n",
    );
    let deleted = concat!(
        "diff --git \"a/caf\\303\\251.bin\" \"b/caf\\303\\251.bin\"\n",
        "deleted file mode 100644\nindex e69de29..0000000\n",
    );
    let set = PatchSet::new([renamed, binary, deleted].concat());
    assert!(!set.has_unmapped);
    let rename = set.file("café.txt").unwrap();
    assert_eq!(rename.raw(), renamed);
    assert_eq!(rename.review().summaries, ["Renamed from old name"]);
    assert_eq!(rename.review().issue, None);
    let image = set.file("my b/asset.png").unwrap();
    assert_eq!(image.raw(), binary);
    assert!(image.review().binary);
    let empty = set.file("café.bin").unwrap();
    assert_eq!(empty.raw(), deleted);
    assert_eq!(empty.review().summaries, ["Deleted file"]);
    assert!(empty.review().rows.is_empty());
    assert_eq!(empty.review().issue, None);
}

#[test]
fn project_pr_diff_parser_keeps_unrecognized_sections_and_warns_on_incomplete_hunks() {
    let patch = concat!(
        "unassigned opening text\n",
        "diff --git a/a b/a\n@@ -1 +1,2 @@\n-old\n+new\n",
        "diff --git a/b b/b\n@@ -1 +1 @@\n!unexpected\n",
        "diff --cc c\n@@@ -1,2 -1,2 +1,2 @@@\n",
        "diff --git unmatched\nuncharted contents\n",
        "diff --git a/d b/d\n-old\n+new",
    );
    let set = PatchSet::new(patch.into());
    assert!(set.has_unmapped);
    assert_eq!(set.full().unwrap().raw(), patch);
    assert_eq!(
        set.file("a").unwrap().review().issue,
        Some(ReviewIssue::Incomplete)
    );
    assert_eq!(set.file("a").unwrap().review().additions, 1);
    assert_eq!(
        set.file("b").unwrap().review().issue,
        Some(ReviewIssue::Unsupported)
    );
    assert_eq!(
        set.file("c").unwrap().review().issue,
        Some(ReviewIssue::Unsupported)
    );
    assert_eq!(
        set.file("d").unwrap().raw(),
        "diff --git a/d b/d\n-old\n+new"
    );
    assert!(PatchSet::new(String::new()).full().is_none());
}

#[test]
fn project_pr_diff_parser_limits_structured_preview_without_losing_raw_pages() {
    let patch = format!(
        "diff --git a/a b/a\n@@ -0,0 +1,8100 @@\n{}+{}\n",
        "+small\n".repeat(8099),
        "α".repeat(20_000)
    );
    let set = PatchSet::new(patch.clone());
    let file = set.file("a").unwrap();
    assert_eq!(file.review().issue, Some(ReviewIssue::PreviewLimit));
    assert_eq!(file.review().rows.len(), 6000);
    let pages = file.raw_pages();
    assert!(pages.len() > 45);
    assert!(pages.iter().all(|p| p.len() <= RAW_PAGE_BYTES));
    let recovered: String = pages
        .iter()
        .map(|range| &file.raw()[range.clone()])
        .collect();
    assert_eq!(recovered, patch);
}
