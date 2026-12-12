use super::{CliCommand, ReadAnyCliRunResult, BUNDLED_CLI_RESOURCE_PATH};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

fn node_executable_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

fn command_from_path(command: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    env::split_paths(&paths)
        .map(|dir| dir.join(command))
        .find(|path| is_executable_file(path))
}

fn configured_node_program() -> Option<PathBuf> {
    for key in ["READANY_DESKTOP_NODE_BIN", "READANY_NODE_BIN"] {
        if let Some(path) = env::var_os(key).map(PathBuf::from) {
            if is_executable_file(&path) {
                return Some(path);
            }
        }
    }
    None
}

fn nvm_node_candidates() -> Vec<PathBuf> {
    let home = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let Some(home) = home else {
        return Vec::new();
    };
    let versions_dir = home.join(".nvm/versions/node");
    let Ok(entries) = fs::read_dir(versions_dir) else {
        return Vec::new();
    };

    let mut candidates: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path().join("bin").join(node_executable_name()))
        .filter(|path| is_executable_file(path))
        .collect();
    candidates.sort();
    candidates.reverse();
    candidates
}

fn common_node_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if cfg!(target_os = "macos") {
        candidates.extend([
            PathBuf::from("/opt/homebrew/bin/node"),
            PathBuf::from("/usr/local/bin/node"),
            PathBuf::from("/opt/local/bin/node"),
        ]);
    } else if cfg!(target_os = "linux") {
        candidates.extend([
            PathBuf::from("/usr/local/bin/node"),
            PathBuf::from("/usr/bin/node"),
            PathBuf::from("/snap/bin/node"),
        ]);
    } else if cfg!(windows) {
        if let Some(program_files) = env::var_os("ProgramFiles") {
            candidates.push(PathBuf::from(program_files).join("nodejs/node.exe"));
        }
        if let Some(program_files_x86) = env::var_os("ProgramFiles(x86)") {
            candidates.push(PathBuf::from(program_files_x86).join("nodejs/node.exe"));
        }
    }
    candidates.extend(nvm_node_candidates());
    candidates
}

fn find_node_program() -> Option<String> {
    configured_node_program()
        .or_else(|| command_from_path(node_executable_name()))
        .or_else(|| {
            common_node_candidates()
                .into_iter()
                .find(|path| is_executable_file(path))
        })
        .map(|path| path.to_string_lossy().to_string())
}

fn node_cli_command(script_path: PathBuf, source: &str) -> Option<CliCommand> {
    if !is_executable_file(&script_path) {
        return None;
    }

    Some(CliCommand {
        program: find_node_program().unwrap_or_else(|| "node".to_string()),
        prefix_args: vec![script_path.to_string_lossy().to_string()],
        source: source.to_string(),
    })
}

pub(super) fn bundled_cli_command(resource_dir: Option<PathBuf>) -> Option<CliCommand> {
    let resource_dir = resource_dir?;
    node_cli_command(resource_dir.join(BUNDLED_CLI_RESOURCE_PATH), "bundle")
}

pub(super) fn dev_cli_command() -> Option<CliCommand> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    node_cli_command(
        manifest_dir.join("../../cli/dist/bin/readany.js"),
        "workspace",
    )
}

fn env_cli_command() -> Option<CliCommand> {
    let path = env::var("READANY_DESKTOP_CLI_BIN").ok()?;
    let path = PathBuf::from(path);
    node_cli_command(path, "env")
}

fn path_cli_command() -> CliCommand {
    CliCommand {
        program: "readany".to_string(),
        prefix_args: vec![],
        source: "path".to_string(),
    }
}

fn action_can_use_bundled_cli(action: &str) -> bool {
    matches!(
        action,
        "install"
            | "repair"
            | "uninstall"
            | "agent_setup"
            | "agent_uninstall"
            | "doctor"
            | "mcp_config"
            | "tools_list"
            | "skill_status"
            | "skill_install"
            | "skill_update"
            | "skill_uninstall"
    )
}

pub(super) fn resolve_cli_command(action: &str, resource_dir: Option<PathBuf>) -> CliCommand {
    if let Some(command) = env_cli_command() {
        return command;
    }

    if action_can_use_bundled_cli(action) {
        #[cfg(debug_assertions)]
        if let Some(command) = dev_cli_command() {
            return command;
        }

        if let Some(command) = bundled_cli_command(resource_dir.clone()) {
            return command;
        }

        #[cfg(not(debug_assertions))]
        if let Some(command) = dev_cli_command() {
            return command;
        }
    }

    path_cli_command()
}

fn command_display(cli_command: &CliCommand) -> String {
    if cli_command.prefix_args.is_empty() {
        cli_command.program.clone()
    } else {
        format!(
            "{} {}",
            cli_command.program,
            cli_command.prefix_args.join(" ")
        )
    }
}

pub(super) fn format_cli_spawn_error(cli_command: &CliCommand, error: &std::io::Error) -> String {
    if cli_command.source == "bundle" && error.kind() == std::io::ErrorKind::NotFound {
        return format!(
            "Failed to run bundled ReadAny CLI because Node.js was not found. Install Node.js or make it available in PATH, then try again. Tried command: {}. Original error: {}",
            command_display(cli_command),
            error
        );
    }

    format!(
        "Failed to run ReadAny CLI via {}: {}",
        cli_command.source, error
    )
}

pub(super) fn run(
    cli_command: CliCommand,
    action: String,
    args: Vec<String>,
    temp_patch: Option<PathBuf>,
) -> ReadAnyCliRunResult {
    let command = command_display(&cli_command);
    let output = Command::new(&cli_command.program)
        .args(&cli_command.prefix_args)
        .args(&args)
        .output();
    if let Some(path) = temp_patch {
        let _ = fs::remove_file(path);
    }
    let (ok, status, stdout, stderr) = match output {
        Ok(output) => (
            output.status.success(),
            output.status.code(),
            String::from_utf8_lossy(&output.stdout).into_owned(),
            String::from_utf8_lossy(&output.stderr).into_owned(),
        ),
        Err(error) => (
            false,
            None,
            String::new(),
            format_cli_spawn_error(&cli_command, &error),
        ),
    };
    ReadAnyCliRunResult {
        ok,
        action,
        command,
        command_source: cli_command.source,
        args,
        status,
        stdout,
        stderr,
    }
}
