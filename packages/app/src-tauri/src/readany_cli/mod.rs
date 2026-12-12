mod args;
mod node;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const BUNDLED_CLI_RESOURCE_PATH: &str = "readany-cli/bin/readany.js";

#[derive(Serialize)]
pub struct ReadAnyCliRunResult {
    ok: bool,
    action: String,
    command: String,
    command_source: String,
    args: Vec<String>,
    status: Option<i32>,
    stdout: String,
    stderr: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CliCommand {
    program: String,
    prefix_args: Vec<String>,
    source: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAnyCliRunOptions {
    mcp_profile: Option<String>,
    mcp_client: Option<String>,
    book_id: Option<String>,
    draft_id: Option<String>,
    chapter_id: Option<String>,
    xhtml: Option<String>,
    metadata: Option<EpubMetadataPatchOptions>,
    output_path: Option<String>,
    operation_id: Option<String>,
    reason: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubMetadataPatchOptions {
    title: Option<String>,
    creator: Option<String>,
    language: Option<String>,
    publisher: Option<String>,
    description: Option<String>,
    subjects: Option<Vec<String>>,
}

#[tauri::command]
pub async fn readany_cli_run(
    app: AppHandle,
    action: String,
    options: Option<ReadAnyCliRunOptions>,
) -> Result<ReadAnyCliRunResult, String> {
    let options = options.unwrap_or_default();
    let (args, temp_patch) = args::prepare_action(&action, &options)?;
    let resource_dir = app.path().resource_dir().ok();
    let cli_command = node::resolve_cli_command(&action, resource_dir);
    tauri::async_runtime::spawn_blocking(move || node::run(cli_command, action, args, temp_patch))
        .await
        .map_err(|error| format!("ReadAny CLI task failed: {}", error))
}

#[cfg(test)]
mod tests {
    use super::args::args_for_action;
    use super::node::{
        bundled_cli_command, dev_cli_command, format_cli_spawn_error, resolve_cli_command,
    };
    use super::{CliCommand, ReadAnyCliRunOptions, BUNDLED_CLI_RESOURCE_PATH};
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_test_dir(name: &str) -> PathBuf {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        let path = std::env::temp_dir().join(format!("readany-cli-{}-{}", name, id));
        fs::create_dir_all(&path).expect("create temp dir");
        path
    }

    fn assert_node_program(program: &str) {
        assert!(
            program == "node"
                || program.ends_with("/node")
                || program.ends_with("\\node.exe")
                || program.ends_with("/node.exe"),
            "expected node executable, got {program}",
        );
    }

    fn assert_management_command(command: &CliCommand, bundled_cli: &Path) {
        assert_node_program(&command.program);
        #[cfg(debug_assertions)]
        if let Some(dev_command) = dev_cli_command() {
            assert_eq!(command.prefix_args, dev_command.prefix_args);
            assert_eq!(command.source, "workspace");
            return;
        }

        assert_eq!(
            command.prefix_args,
            vec![bundled_cli.to_string_lossy().to_string()]
        );
        assert_eq!(command.source, "bundle");
    }

    #[test]
    fn exposes_only_allowlisted_cli_actions() {
        assert_eq!(
            args_for_action("version", &ReadAnyCliRunOptions::default()),
            Ok(vec!["--version".to_string()])
        );
        assert_eq!(
            args_for_action("doctor", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "doctor".to_string(),
                "--json".to_string(),
                "--profile".to_string(),
                "readonly".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "doctor",
                &ReadAnyCliRunOptions {
                    mcp_profile: Some("publisher".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "doctor".to_string(),
                "--json".to_string(),
                "--profile".to_string(),
                "publisher".to_string()
            ])
        );
        assert_eq!(
            args_for_action("repair", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "repair".to_string(),
                "--user".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action("agent_uninstall", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "agent".to_string(),
                "uninstall".to_string(),
                "--user".to_string(),
                "--json".to_string(),
                "--remove-path-shims".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "agent_setup",
                &ReadAnyCliRunOptions {
                    mcp_profile: Some("readonly".to_string()),
                    mcp_client: Some("codex".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "agent".to_string(),
                "setup".to_string(),
                "--user".to_string(),
                "--client".to_string(),
                "codex".to_string(),
                "--profile".to_string(),
                "readonly".to_string(),
                "--json".to_string()
            ])
        );
        assert!(args_for_action(
            "agent_setup",
            &ReadAnyCliRunOptions {
                mcp_client: Some("vscode".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());
        assert_eq!(
            args_for_action("mcp_config", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "mcp".to_string(),
                "config".to_string(),
                "--profile".to_string(),
                "readonly".to_string(),
                "--client".to_string(),
                "generic".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "mcp_config",
                &ReadAnyCliRunOptions {
                    mcp_profile: Some("publisher".to_string()),
                    mcp_client: Some("codex".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "mcp".to_string(),
                "config".to_string(),
                "--profile".to_string(),
                "publisher".to_string(),
                "--client".to_string(),
                "codex".to_string(),
                "--json".to_string()
            ])
        );
        assert!(args_for_action(
            "mcp_config",
            &ReadAnyCliRunOptions {
                mcp_profile: Some("admin".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());
        assert!(args_for_action(
            "mcp_config",
            &ReadAnyCliRunOptions {
                mcp_client: Some("vscode".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());
        assert_eq!(
            args_for_action("skill_install", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "skill".to_string(),
                "install".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action("skill_update", &ReadAnyCliRunOptions::default()),
            Ok(vec![
                "skill".to_string(),
                "update".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_inspect",
                &ReadAnyCliRunOptions {
                    book_id: Some("book-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "inspect".to_string(),
                "book-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_draft_create",
                &ReadAnyCliRunOptions {
                    book_id: Some("book-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "draft".to_string(),
                "create".to_string(),
                "book-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_chapter_read",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    chapter_id: Some("chapter-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "chapter".to_string(),
                "read".to_string(),
                "draft-1".to_string(),
                "chapter-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--format".to_string(),
                "xhtml".to_string(),
                "--limit".to_string(),
                "50000".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_chapter_patch",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    chapter_id: Some("chapter-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "chapter".to_string(),
                "patch".to_string(),
                "draft-1".to_string(),
                "chapter-1".to_string(),
                "--xhtml".to_string(),
                "<controlled-temp-xhtml>".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_metadata_patch",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "metadata".to_string(),
                "patch".to_string(),
                "draft-1".to_string(),
                "--patch".to_string(),
                "<controlled-temp-metadata>".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_history",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "history".to_string(),
                "draft-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_diff",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "diff".to_string(),
                "draft-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_validate",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "validate".to_string(),
                "draft-1".to_string(),
                "--profile".to_string(),
                "publisher".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_export",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    output_path: Some("/tmp/readany-out.epub".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "export".to_string(),
                "draft-1".to_string(),
                "--output".to_string(),
                "/tmp/readany-out.epub".to_string(),
                "--profile".to_string(),
                "publisher".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_toc_rebuild",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "toc".to_string(),
                "rebuild".to_string(),
                "draft-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_undo",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    operation_id: Some("op-1".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "undo".to_string(),
                "draft-1".to_string(),
                "op-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string()
            ])
        );
        assert_eq!(
            args_for_action(
                "epub_draft_discard",
                &ReadAnyCliRunOptions {
                    draft_id: Some("draft-1".to_string()),
                    reason: Some("user rejected draft".to_string()),
                    ..ReadAnyCliRunOptions::default()
                }
            ),
            Ok(vec![
                "epub".to_string(),
                "draft".to_string(),
                "discard".to_string(),
                "draft-1".to_string(),
                "--profile".to_string(),
                "editor".to_string(),
                "--json".to_string(),
                "--reason".to_string(),
                "user rejected draft".to_string()
            ])
        );
        assert!(args_for_action("shell", &ReadAnyCliRunOptions::default()).is_err());
        assert!(
            args_for_action("doctor --profile admin", &ReadAnyCliRunOptions::default()).is_err()
        );
        assert!(args_for_action(
            "doctor",
            &ReadAnyCliRunOptions {
                mcp_profile: Some("admin".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());
    }

    #[test]
    fn validates_epub_draft_create_options() {
        assert!(args_for_action("epub_draft_create", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_inspect", &ReadAnyCliRunOptions::default()).is_err());

        assert!(args_for_action(
            "epub_draft_create",
            &ReadAnyCliRunOptions {
                book_id: Some("book 1".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());
    }

    #[test]
    fn validates_epub_draft_workspace_options() {
        assert!(args_for_action("epub_history", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_chapter_read", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_chapter_patch", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_metadata_patch", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_diff", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_validate", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_export", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_toc_rebuild", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_undo", &ReadAnyCliRunOptions::default()).is_err());
        assert!(args_for_action("epub_draft_discard", &ReadAnyCliRunOptions::default()).is_err());

        let invalid = ReadAnyCliRunOptions {
            draft_id: Some("draft 1".to_string()),
            ..ReadAnyCliRunOptions::default()
        };
        assert!(args_for_action("epub_history", &invalid).is_err());
        assert!(args_for_action("epub_chapter_read", &invalid).is_err());
        assert!(args_for_action("epub_chapter_patch", &invalid).is_err());
        assert!(args_for_action("epub_metadata_patch", &invalid).is_err());
        assert!(args_for_action("epub_diff", &invalid).is_err());
        assert!(args_for_action("epub_validate", &invalid).is_err());
        assert!(args_for_action("epub_export", &invalid).is_err());
        assert!(args_for_action("epub_toc_rebuild", &invalid).is_err());
        assert!(args_for_action("epub_draft_discard", &invalid).is_err());

        assert!(args_for_action(
            "epub_export",
            &ReadAnyCliRunOptions {
                draft_id: Some("draft-1".to_string()),
                output_path: None,
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());

        assert!(args_for_action(
            "epub_export",
            &ReadAnyCliRunOptions {
                draft_id: Some("draft-1".to_string()),
                output_path: Some("/tmp/readany-out.txt".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());

        assert!(args_for_action(
            "epub_undo",
            &ReadAnyCliRunOptions {
                draft_id: Some("draft-1".to_string()),
                operation_id: Some("op 1".to_string()),
                ..ReadAnyCliRunOptions::default()
            }
        )
        .is_err());

        let invalid_chapter = ReadAnyCliRunOptions {
            draft_id: Some("draft-1".to_string()),
            chapter_id: Some("chapter 1".to_string()),
            ..ReadAnyCliRunOptions::default()
        };
        assert!(args_for_action("epub_chapter_read", &invalid_chapter).is_err());
        assert!(args_for_action("epub_chapter_patch", &invalid_chapter).is_err());
    }

    #[test]
    fn validates_epub_chapter_patch_xhtml() {
        use super::args::normalized_xhtml;

        assert!(normalized_xhtml(None).is_err());
        assert!(normalized_xhtml(Some("   ")).is_err());
        assert_eq!(
            normalized_xhtml(Some("<html><body>ok</body></html>")),
            Ok("<html><body>ok</body></html>".to_string())
        );
        assert!(normalized_xhtml(Some(&"x".repeat(1_000_001))).is_err());
    }

    #[test]
    fn validates_epub_metadata_patch() {
        use super::{args::normalized_metadata_patch, EpubMetadataPatchOptions};

        assert!(normalized_metadata_patch(None).is_err());
        assert!(normalized_metadata_patch(Some(&EpubMetadataPatchOptions::default())).is_err());
        assert_eq!(
            normalized_metadata_patch(Some(&EpubMetadataPatchOptions {
                title: Some("  A title  ".to_string()),
                creator: Some("Ada".to_string()),
                language: Some("en".to_string()),
                publisher: None,
                description: Some("  ".to_string()),
                subjects: Some(vec!["AI".to_string(), "  ".to_string(), "EPUB".to_string()]),
            })),
            Ok("{\"title\":\"A title\",\"creator\":\"Ada\",\"language\":\"en\",\"publisher\":null,\"description\":null,\"subjects\":[\"AI\",\"EPUB\"]}".to_string())
        );
    }

    #[test]
    fn resolves_install_to_packaged_or_workspace_cli_before_path() {
        let root = temp_test_dir("bundle");
        let cli = root.join("readany-cli/bin/readany.js");
        fs::create_dir_all(cli.parent().expect("cli parent")).expect("mkdir");
        fs::write(&cli, "#!/usr/bin/env node\n").expect("write cli");

        let command = resolve_cli_command("install", Some(root.clone()));
        assert_management_command(&command, &cli);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resolves_agent_setup_to_packaged_or_workspace_cli_before_path() {
        let root = temp_test_dir("agent-bundle");
        let cli = root.join("readany-cli/bin/readany.js");
        fs::create_dir_all(cli.parent().expect("cli parent")).expect("mkdir");
        fs::write(&cli, "#!/usr/bin/env node\n").expect("write cli");

        let command = resolve_cli_command("agent_setup", Some(root.clone()));
        assert_management_command(&command, &cli);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resolves_management_actions_to_packaged_or_workspace_cli_before_path() {
        let root = temp_test_dir("management-bundle");
        let cli = root.join("readany-cli/bin/readany.js");
        fs::create_dir_all(cli.parent().expect("cli parent")).expect("mkdir");
        fs::write(&cli, "#!/usr/bin/env node\n").expect("write cli");

        for action in [
            "install",
            "repair",
            "doctor",
            "mcp_config",
            "tools_list",
            "skill_status",
            "skill_install",
            "skill_update",
            "skill_uninstall",
        ] {
            let command = resolve_cli_command(action, Some(root.clone()));
            assert_management_command(&command, &cli);
        }

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn leaves_data_and_draft_actions_on_path() {
        let root = temp_test_dir("path-actions");
        let cli = root.join("readany-cli/bin/readany.js");
        fs::create_dir_all(cli.parent().expect("cli parent")).expect("mkdir");
        fs::write(&cli, "#!/usr/bin/env node\n").expect("write cli");

        for action in [
            "version",
            "epub_draft_create",
            "epub_chapter_read",
            "epub_export",
        ] {
            let command = resolve_cli_command(action, Some(root.clone()));
            assert_eq!(command.program, "readany", "{action}");
            assert!(command.prefix_args.is_empty(), "{action}");
            assert_eq!(command.source, "path", "{action}");
        }

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn explains_missing_node_for_bundled_cli_spawn_failures() {
        let command = CliCommand {
            program: "node".to_string(),
            prefix_args: vec!["/Applications/ReadAny.app/readany-cli/bin/readany.js".to_string()],
            source: "bundle".to_string(),
        };
        let error = io::Error::from(io::ErrorKind::NotFound);
        let message = format_cli_spawn_error(&command, &error);

        assert!(message.contains("bundled ReadAny CLI"));
        assert!(message.contains("Node.js was not found"));
        assert!(message.contains("readany.js"));
    }

    #[test]
    fn ignores_missing_bundled_cli() {
        let root = temp_test_dir("missing-bundle");
        assert_eq!(bundled_cli_command(Some(PathBuf::from(&root))), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn tauri_bundle_prebuilds_and_embeds_cli_dist() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let config_path = manifest_dir.join("tauri.conf.json");
        let config = fs::read_to_string(&config_path).expect("read tauri.conf.json");
        let config: serde_json::Value =
            serde_json::from_str(&config).expect("parse tauri.conf.json");

        let before_build = config
            .pointer("/build/beforeBuildCommand")
            .and_then(serde_json::Value::as_str)
            .expect("beforeBuildCommand");
        assert!(
            before_build.contains("pnpm --filter @readany/cli build"),
            "Tauri beforeBuildCommand must build the bundled CLI before packaging",
        );
        assert!(
            before_build.contains("pnpm build"),
            "Tauri beforeBuildCommand must still build the app frontend",
        );

        let resources = config
            .pointer("/bundle/resources")
            .and_then(serde_json::Value::as_object)
            .expect("bundle resources");
        assert_eq!(
            resources
                .get("../../cli/dist/")
                .and_then(serde_json::Value::as_str),
            Some("readany-cli/"),
            "Tauri bundle resources must embed packages/cli/dist as readany-cli/",
        );
        assert_eq!(
            BUNDLED_CLI_RESOURCE_PATH, "readany-cli/bin/readany.js",
            "Bundled CLI resolver must match the packaged resource layout",
        );
    }
}
