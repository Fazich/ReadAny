use super::{EpubMetadataPatchOptions, ReadAnyCliRunOptions};
use std::env;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn prepare_action(
    action: &str,
    options: &ReadAnyCliRunOptions,
) -> Result<(Vec<String>, Option<PathBuf>), String> {
    match action {
        "epub_chapter_patch" => {
            let xhtml = normalized_xhtml(options.xhtml.as_deref())?;
            let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
            let chapter_id = normalized_entity_id(options.chapter_id.as_deref(), "chapter id")?;
            let path = write_temp_file("epub-chapter", "xhtml", xhtml.as_bytes())?;
            let args = build_epub_chapter_patch_args(draft_id, chapter_id, Some(&path));
            Ok((args, Some(path)))
        }
        "epub_metadata_patch" => {
            let metadata = normalized_metadata_patch(options.metadata.as_ref())?;
            let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
            let path = write_temp_file("epub-metadata", "json", metadata.as_bytes())?;
            let args = build_epub_metadata_patch_args(draft_id, Some(&path));
            Ok((args, Some(path)))
        }
        _ => Ok((args_for_action(action, options)?, None)),
    }
}

pub(super) fn args_for_action(
    action: &str,
    options: &ReadAnyCliRunOptions,
) -> Result<Vec<String>, String> {
    match action {
        "version" => Ok(strings(&["--version"])),
        "install" => Ok(strings(&["install", "--user", "--json"])),
        "repair" => Ok(strings(&["repair", "--user", "--json"])),
        "uninstall" => Ok(strings(&[
            "uninstall",
            "--user",
            "--json",
            "--remove-path-shims",
        ])),
        "agent_setup" => agent_setup_args(options),
        "agent_uninstall" => Ok(strings(&[
            "agent",
            "uninstall",
            "--user",
            "--json",
            "--remove-path-shims",
        ])),
        "doctor" => doctor_args(options),
        "mcp_config" => mcp_config_args(options),
        "tools_list" => Ok(strings(&["tools", "list", "--json"])),
        "skill_status" => Ok(strings(&["skill", "status", "--json"])),
        "skill_install" => Ok(strings(&["skill", "install", "--json"])),
        "skill_update" => Ok(strings(&["skill", "update", "--json"])),
        "skill_uninstall" => Ok(strings(&["skill", "uninstall", "--json"])),
        "epub_inspect" => epub_inspect_args(options),
        "epub_draft_create" => epub_draft_create_args(options),
        "epub_chapter_read" => epub_chapter_read_args(options),
        "epub_chapter_patch" => epub_chapter_patch_args(options, None),
        "epub_metadata_patch" => epub_metadata_patch_args(options, None),
        "epub_history" => epub_draft_read_args(options, "history", "editor"),
        "epub_diff" => epub_draft_read_args(options, "diff", "editor"),
        "epub_validate" => epub_draft_read_args(options, "validate", "publisher"),
        "epub_export" => epub_export_args(options),
        "epub_toc_rebuild" => epub_toc_rebuild_args(options),
        "epub_undo" => epub_undo_args(options),
        "epub_draft_discard" => epub_draft_discard_args(options),
        _ => Err(format!("Unsupported ReadAny CLI action: {}", action)),
    }
}

fn agent_setup_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let profile = match options.mcp_profile.as_deref().unwrap_or("readonly") {
        "readonly" | "editor" | "publisher" => options.mcp_profile.as_deref().unwrap_or("readonly"),
        _ => return Err("Unsupported MCP profile.".to_string()),
    };
    let client = match options.mcp_client.as_deref().unwrap_or("generic") {
        "generic" | "claude" | "cursor" | "codex" | "opencode" | "all" => {
            options.mcp_client.as_deref().unwrap_or("generic")
        }
        _ => return Err("Unsupported MCP client.".to_string()),
    };
    Ok(vec![
        "agent".to_string(),
        "setup".to_string(),
        "--user".to_string(),
        "--client".to_string(),
        client.to_string(),
        "--profile".to_string(),
        profile.to_string(),
        "--json".to_string(),
    ])
}

fn mcp_config_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let profile = match options.mcp_profile.as_deref().unwrap_or("readonly") {
        "readonly" | "editor" | "publisher" => options.mcp_profile.as_deref().unwrap_or("readonly"),
        _ => return Err("Unsupported MCP profile.".to_string()),
    };
    let client = match options.mcp_client.as_deref().unwrap_or("generic") {
        "generic" | "claude" | "cursor" | "codex" | "opencode" => {
            options.mcp_client.as_deref().unwrap_or("generic")
        }
        _ => return Err("Unsupported MCP client.".to_string()),
    };
    Ok(vec![
        "mcp".to_string(),
        "config".to_string(),
        "--profile".to_string(),
        profile.to_string(),
        "--client".to_string(),
        client.to_string(),
        "--json".to_string(),
    ])
}

fn doctor_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let profile = match options.mcp_profile.as_deref().unwrap_or("readonly") {
        "readonly" | "editor" | "publisher" => options.mcp_profile.as_deref().unwrap_or("readonly"),
        _ => return Err("Unsupported MCP profile.".to_string()),
    };
    Ok(vec![
        "doctor".to_string(),
        "--json".to_string(),
        "--profile".to_string(),
        profile.to_string(),
    ])
}

fn write_temp_file(prefix: &str, extension: &str, content: &[u8]) -> Result<PathBuf, String> {
    let path = temp_patch_path(prefix, extension);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| format!("Failed to prepare temporary patch file: {}", error))?;
    file.write_all(content)
        .map_err(|error| format!("Failed to write temporary patch file: {}", error))?;
    Ok(path)
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| (*arg).to_string()).collect()
}

fn epub_draft_create_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let book_id = normalized_entity_id(options.book_id.as_deref(), "book id")?;
    Ok(vec![
        "epub".to_string(),
        "draft".to_string(),
        "create".to_string(),
        book_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ])
}

fn epub_inspect_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let book_id = normalized_entity_id(options.book_id.as_deref(), "book id")?;
    Ok(vec![
        "epub".to_string(),
        "inspect".to_string(),
        book_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ])
}

fn epub_chapter_read_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    let chapter_id = normalized_entity_id(options.chapter_id.as_deref(), "chapter id")?;
    Ok(vec![
        "epub".to_string(),
        "chapter".to_string(),
        "read".to_string(),
        draft_id,
        chapter_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--format".to_string(),
        "xhtml".to_string(),
        "--limit".to_string(),
        "50000".to_string(),
        "--json".to_string(),
    ])
}

fn epub_chapter_patch_args(
    options: &ReadAnyCliRunOptions,
    xhtml_path: Option<&Path>,
) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    let chapter_id = normalized_entity_id(options.chapter_id.as_deref(), "chapter id")?;
    Ok(build_epub_chapter_patch_args(
        draft_id, chapter_id, xhtml_path,
    ))
}

fn build_epub_chapter_patch_args(
    draft_id: String,
    chapter_id: String,
    xhtml_path: Option<&Path>,
) -> Vec<String> {
    let xhtml_path = xhtml_path
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| "<controlled-temp-xhtml>".to_string());
    vec![
        "epub".to_string(),
        "chapter".to_string(),
        "patch".to_string(),
        draft_id,
        chapter_id,
        "--xhtml".to_string(),
        xhtml_path,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ]
}

fn epub_metadata_patch_args(
    options: &ReadAnyCliRunOptions,
    patch_path: Option<&Path>,
) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    Ok(build_epub_metadata_patch_args(draft_id, patch_path))
}

fn build_epub_metadata_patch_args(draft_id: String, patch_path: Option<&Path>) -> Vec<String> {
    let patch_path = patch_path
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| "<controlled-temp-metadata>".to_string());
    vec![
        "epub".to_string(),
        "metadata".to_string(),
        "patch".to_string(),
        draft_id,
        "--patch".to_string(),
        patch_path,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ]
}

fn epub_draft_read_args(
    options: &ReadAnyCliRunOptions,
    command: &str,
    profile: &str,
) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    Ok(vec![
        "epub".to_string(),
        command.to_string(),
        draft_id,
        "--profile".to_string(),
        profile.to_string(),
        "--json".to_string(),
    ])
}

fn epub_export_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    let output_path = normalized_export_path(options.output_path.as_deref())?;
    Ok(vec![
        "epub".to_string(),
        "export".to_string(),
        draft_id,
        "--output".to_string(),
        output_path,
        "--profile".to_string(),
        "publisher".to_string(),
        "--json".to_string(),
    ])
}

fn epub_toc_rebuild_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    Ok(vec![
        "epub".to_string(),
        "toc".to_string(),
        "rebuild".to_string(),
        draft_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ])
}

fn epub_undo_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    let operation_id = normalized_entity_id(options.operation_id.as_deref(), "operation id")?;
    Ok(vec![
        "epub".to_string(),
        "undo".to_string(),
        draft_id,
        operation_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ])
}

fn epub_draft_discard_args(options: &ReadAnyCliRunOptions) -> Result<Vec<String>, String> {
    let draft_id = normalized_entity_id(options.draft_id.as_deref(), "draft id")?;
    let mut args = vec![
        "epub".to_string(),
        "draft".to_string(),
        "discard".to_string(),
        draft_id,
        "--profile".to_string(),
        "editor".to_string(),
        "--json".to_string(),
    ];
    if let Some(reason) = normalized_reason(options.reason.as_deref()) {
        args.push("--reason".to_string());
        args.push(reason);
    }
    Ok(args)
}

fn normalized_entity_id(value: Option<&str>, label: &str) -> Result<String, String> {
    let value = value.ok_or_else(|| format!("Missing {}.", label))?.trim();
    if value.is_empty() {
        return Err(format!("Missing {}.", label));
    }
    if value.len() > 160 {
        return Err(format!("{} is too long.", label));
    }
    if value.chars().any(char::is_whitespace) {
        return Err(format!("{} must not contain whitespace.", label));
    }
    Ok(value.to_string())
}

fn normalized_reason(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }
    Some(value.chars().take(240).collect())
}

fn normalized_export_path(value: Option<&str>) -> Result<String, String> {
    let value = value
        .ok_or_else(|| "Missing export output path.".to_string())?
        .trim();
    if value.is_empty() {
        return Err("Missing export output path.".to_string());
    }
    if value.len() > 4096 {
        return Err("Export output path is too long.".to_string());
    }
    if !value.to_ascii_lowercase().ends_with(".epub") {
        return Err("EPUB export output path must end with .epub.".to_string());
    }
    Ok(value.to_string())
}

pub(super) fn normalized_xhtml(value: Option<&str>) -> Result<String, String> {
    let value = value.ok_or_else(|| "Missing XHTML content.".to_string())?;
    if value.trim().is_empty() {
        return Err("Missing XHTML content.".to_string());
    }
    if value.len() > 1_000_000 {
        return Err("XHTML content is too large.".to_string());
    }
    Ok(value.to_string())
}

pub(super) fn normalized_metadata_patch(
    value: Option<&EpubMetadataPatchOptions>,
) -> Result<String, String> {
    let value = value.ok_or_else(|| "Missing metadata patch.".to_string())?;
    let mut patch = EpubMetadataPatchOptions::default();
    patch.title = normalized_optional_text(value.title.as_deref(), 300);
    patch.creator = normalized_optional_text(value.creator.as_deref(), 300);
    patch.language = normalized_optional_text(value.language.as_deref(), 80);
    patch.publisher = normalized_optional_text(value.publisher.as_deref(), 300);
    patch.description = normalized_optional_text(value.description.as_deref(), 4000);
    patch.subjects = normalized_subjects(value.subjects.as_deref());
    if patch.title.is_none()
        && patch.creator.is_none()
        && patch.language.is_none()
        && patch.publisher.is_none()
        && patch.description.is_none()
        && patch.subjects.is_none()
    {
        return Err("Metadata patch must include at least one field.".to_string());
    }
    serde_json::to_string(&patch)
        .map_err(|error| format!("Failed to serialize metadata patch: {}", error))
}

fn normalized_optional_text(value: Option<&str>, max_chars: usize) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }
    Some(value.chars().take(max_chars).collect())
}

fn normalized_subjects(value: Option<&[String]>) -> Option<Vec<String>> {
    let subjects: Vec<String> = value?
        .iter()
        .filter_map(|item| normalized_optional_text(Some(item), 120))
        .take(24)
        .collect();
    if subjects.is_empty() {
        None
    } else {
        Some(subjects)
    }
}

fn temp_patch_path(prefix: &str, extension: &str) -> PathBuf {
    let id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("readany-{}-{}.{}", prefix, id, extension))
}
