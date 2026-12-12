import { lstat, mkdir, readFile, readlink, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getCliPaths, resolveExecutablePath } from "./paths.js";
import { parseAccessProfile } from "./profiles.js";
import { installCli, uninstallCli, type InstallOptions } from "./install.js";
import { getSkillStatus, installSkill, uninstallSkill, updateSkill } from "./skill.js";
import {
  type ParsedCommand,
  type McpConfigClient,
  type AgentSetupClient,
  getRequiredStringOption,
  getBooleanOption,
  parseMcpConfigClient,
  parseAgentSetupClient,
} from "./command-args.js";

type ClientSkillClient = "agents" | "claude" | "cursor" | "codex" | "opencode";

type AgentSetupResult = {
  setup: true;
  command: string;
  install: Awaited<ReturnType<typeof installCli>>;
  skill: Awaited<ReturnType<typeof installSkill>> | Awaited<ReturnType<typeof updateSkill>>;
  clientSkillLinks: ClientSkillLinkResult[];
  mcp: ReturnType<typeof createMcpConfig>;
  mcpConfigs: ReturnType<typeof createMcpConfig>[];
  nextSteps: string[];
};

type AgentUninstallResult = {
  uninstalled: true;
  command: string;
  install: Awaited<ReturnType<typeof uninstallCli>>;
  skill: Awaited<ReturnType<typeof uninstallSkill>>;
  clientSkillLinks: ClientSkillUnlinkResult[];
  nextSteps: string[];
};

type ClientSkillLinkResult = {
  client: ClientSkillClient;
  linked: true;
  path: string;
  target: string;
};

type ClientSkillUnlinkResult = {
  client: ClientSkillClient;
  removed: boolean;
  path: string;
};

function createMcpServer(profile: string | undefined) {
  const parsedProfile = parseAccessProfile(profile);
  const executablePath = resolveExecutablePath();
  return {
    command: process.execPath,
    args: [executablePath, "mcp", "serve", "--profile", parsedProfile],
  };
}

export function createMcpConfig(
  profile: string | undefined = "readonly",
  client: string | undefined = "generic",
) {
  const parsedClient = parseMcpConfigClient(client);
  const server = createMcpServer(profile);
  const profileName = server.args[4];
  const jsonConfig = {
    mcpServers: {
      readany: server,
    },
  };

  if (parsedClient === "codex") {
    return {
      client: "codex",
      format: "toml",
      profile: profileName,
      snippet: [
        "[mcp_servers.readany]",
        `command = ${JSON.stringify(server.command)}`,
        `args = ${JSON.stringify(server.args)}`,
      ].join("\n"),
    };
  }

  if (parsedClient === "opencode") {
    const opencodeConfig = {
      mcp: {
        readany: {
          type: "local",
          command: [server.command, ...server.args],
          enabled: true,
        },
      },
    };
    return {
      client: "opencode",
      format: "json",
      profile: profileName,
      snippet: JSON.stringify(opencodeConfig, null, 2),
      ...opencodeConfig,
    };
  }

  return {
    client: parsedClient,
    format: "json",
    profile: profileName,
    snippet: JSON.stringify(jsonConfig, null, 2),
    ...jsonConfig,
  };
}

export function getInstallOptions(
  command: ParsedCommand,
  binPath: string,
  env: NodeJS.ProcessEnv = process.env,
): InstallOptions {
  return {
    binPath,
    mode: command.mode,
    userBinDir: getRequiredStringOption(command, "user-bin-dir"),
    globalBinDir: getRequiredStringOption(command, "global-bin-dir"),
    removePathShims: getBooleanOption(command, "remove-path-shims", false),
    pathEnv: env.PATH,
  };
}

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:=@+-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function createAgentSetupCommand(command: ParsedCommand): string {
  const args = ["readany", "agent", "setup"];
  if (command.mode === "global") args.push("--global");
  else args.push("--user");

  const client = getRequiredStringOption(command, "client") ?? "generic";
  args.push("--client", client);
  args.push("--profile", parseAccessProfile(command.profile));
  args.push("--json");

  const userBinDir = getRequiredStringOption(command, "user-bin-dir");
  if (userBinDir) args.push("--user-bin-dir", userBinDir);
  const globalBinDir = getRequiredStringOption(command, "global-bin-dir");
  if (globalBinDir) args.push("--global-bin-dir", globalBinDir);

  return args.map(quoteShellArg).join(" ");
}

function createAgentUninstallCommand(command: ParsedCommand): string {
  const args = ["readany", "agent", "uninstall"];
  if (command.mode === "global") args.push("--global");
  else args.push("--user");
  args.push("--json");

  const userBinDir = getRequiredStringOption(command, "user-bin-dir");
  if (userBinDir) args.push("--user-bin-dir", userBinDir);
  const globalBinDir = getRequiredStringOption(command, "global-bin-dir");
  if (globalBinDir) args.push("--global-bin-dir", globalBinDir);
  if (command.options["remove-path-shims"] === true) args.push("--remove-path-shims");

  return args.map(quoteShellArg).join(" ");
}

async function installOrUpdateReadAnySkill(skillFile: string): Promise<AgentSetupResult["skill"]> {
  const status = await getSkillStatus(skillFile);
  return status.installed ? updateSkill(skillFile) : installSkill(skillFile);
}

async function assertSkillCanBeManaged(skillFile: string): Promise<void> {
  const status = await getSkillStatus(skillFile);
  if (status.installed) return;

  try {
    await readFile(skillFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  throw new Error(`Skill file already exists and is not managed by ReadAny CLI: ${skillFile}`);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

const MCP_CONFIG_CLIENTS: McpConfigClient[] = ["generic", "claude", "cursor", "codex", "opencode"];
const CLIENT_SKILL_CLIENTS: ClientSkillClient[] = [
  "agents",
  "codex",
  "claude",
  "cursor",
  "opencode",
];

function getClientSkillLinkPath(client: ClientSkillClient, env: NodeJS.ProcessEnv): string {
  if (client === "agents") {
    const agentsHome = env.AGENTS_HOME ? resolve(env.AGENTS_HOME) : join(homedir(), ".agents");
    return join(agentsHome, "skills", "readany");
  }

  if (client === "codex") {
    const codexHome = env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(homedir(), ".codex");
    return join(codexHome, "skills", "readany");
  }

  if (client === "claude") {
    const claudeHome = env.CLAUDE_HOME ? resolve(env.CLAUDE_HOME) : join(homedir(), ".claude");
    return join(claudeHome, "skills", "readany");
  }

  if (client === "opencode") {
    const opencodeHome = env.OPENCODE_HOME
      ? resolve(env.OPENCODE_HOME)
      : join(
          env.XDG_CONFIG_HOME ? resolve(env.XDG_CONFIG_HOME) : join(homedir(), ".config"),
          "opencode",
        );
    return join(opencodeHome, "skills", "readany");
  }

  const cursorHome = env.CURSOR_HOME ? resolve(env.CURSOR_HOME) : join(homedir(), ".cursor");
  return join(cursorHome, "skills", "readany");
}

function getRequestedClientSkillLinks(
  client: AgentSetupClient,
  env: NodeJS.ProcessEnv,
): Array<{ client: ClientSkillClient; path: string }> {
  const clients =
    client === "all"
      ? CLIENT_SKILL_CLIENTS
      : client === "codex" || client === "claude" || client === "cursor" || client === "opencode"
        ? [client]
        : [];
  return clients.map((client) => ({
    client,
    path: getClientSkillLinkPath(client, env),
  }));
}

function getMcpConfigsForAgentClient(
  profile: string | undefined,
  client: AgentSetupClient,
): ReturnType<typeof createMcpConfig>[] {
  const clients = client === "all" ? MCP_CONFIG_CLIENTS : [client];
  return clients.map((client) => createMcpConfig(profile, client));
}

async function assertClientSkillLinkCanBeManaged(
  linkPath: string,
  targetDir: string,
): Promise<void> {
  if (!(await pathExists(linkPath))) return;

  const stat = await lstat(linkPath);
  if (stat.isSymbolicLink()) {
    const target = await readlink(linkPath);
    if (target === targetDir) return;
    throw new Error(
      `Client skill link already exists and is not managed by ReadAny CLI: ${linkPath}`,
    );
  }

  const skillFile = join(linkPath, "SKILL.md");
  const status = await getSkillStatus(skillFile);
  if (status.installed) return;

  throw new Error(`Client skill already exists and is not managed by ReadAny CLI: ${linkPath}`);
}

async function installClientSkillLinks(options: {
  client: AgentSetupClient;
  env: NodeJS.ProcessEnv;
  skillDir: string;
}): Promise<ClientSkillLinkResult[]> {
  const requestedLinks = getRequestedClientSkillLinks(options.client, options.env);
  const results: ClientSkillLinkResult[] = [];

  for (const requestedLink of requestedLinks) {
    const linkPath = requestedLink.path;
    await mkdir(dirname(linkPath), { recursive: true });
    await assertClientSkillLinkCanBeManaged(linkPath, options.skillDir);
    await rm(linkPath, { force: true, recursive: true });
    await symlink(options.skillDir, linkPath, "dir");
    results.push({
      client: requestedLink.client,
      linked: true,
      path: linkPath,
      target: options.skillDir,
    });
  }

  return results;
}

async function assertClientSkillLinksCanBeManaged(options: {
  client: AgentSetupClient;
  env: NodeJS.ProcessEnv;
  skillDir: string;
}): Promise<void> {
  for (const requestedLink of getRequestedClientSkillLinks(options.client, options.env)) {
    await assertClientSkillLinkCanBeManaged(requestedLink.path, options.skillDir);
  }
}

async function uninstallClientSkillLinks(
  env: NodeJS.ProcessEnv,
  skillDir: string,
): Promise<ClientSkillUnlinkResult[]> {
  const results: ClientSkillUnlinkResult[] = [];

  for (const client of CLIENT_SKILL_CLIENTS) {
    const linkPath = getClientSkillLinkPath(client, env);
    if (!(await pathExists(linkPath))) {
      results.push({ client, removed: false, path: linkPath });
      continue;
    }

    const stat = await lstat(linkPath);
    if (stat.isSymbolicLink()) {
      const target = await readlink(linkPath);
      if (target === skillDir) {
        await rm(linkPath, { force: true });
        results.push({ client, removed: true, path: linkPath });
      } else {
        results.push({ client, removed: false, path: linkPath });
      }
      continue;
    }

    const skillFile = join(linkPath, "SKILL.md");
    const status = await getSkillStatus(skillFile);
    if (!status.installed) {
      results.push({ client, removed: false, path: linkPath });
      continue;
    }

    await rm(linkPath, { force: true, recursive: true });
    results.push({ client, removed: true, path: linkPath });
  }

  return results;
}

export async function setupAgent(
  command: ParsedCommand,
  paths: ReturnType<typeof getCliPaths>,
  env: NodeJS.ProcessEnv,
): Promise<AgentSetupResult> {
  const setupCommand = createAgentSetupCommand(command);
  const client = parseAgentSetupClient(getRequiredStringOption(command, "client"));
  const mcpConfigs = getMcpConfigsForAgentClient(command.profile, client);
  const mcp = mcpConfigs[0];
  await assertSkillCanBeManaged(paths.skillFile);
  await assertClientSkillLinksCanBeManaged({
    client,
    env,
    skillDir: paths.skillDir,
  });
  const install = await installCli(getInstallOptions(command, paths.binPath, env));
  const skill = await installOrUpdateReadAnySkill(paths.skillFile);
  const clientSkillLinks = await installClientSkillLinks({
    client,
    env,
    skillDir: paths.skillDir,
  });

  return {
    setup: true,
    command: setupCommand,
    install,
    skill,
    clientSkillLinks,
    mcp,
    mcpConfigs,
    nextSteps: [
      `Run ${setupCommand} from the external agent if setup needs to be repeated.`,
      "Paste the matching mcp.snippet from mcpConfigs into each selected agent client config if the client does not import it automatically.",
      "Restart or reload the selected agent client so newly installed skills and MCP config are discovered.",
      "Use readonly profile by default; switch to editor or publisher only after the user approves write/export access.",
    ],
  };
}

export async function uninstallAgent(
  command: ParsedCommand,
  paths: ReturnType<typeof getCliPaths>,
  env: NodeJS.ProcessEnv,
): Promise<AgentUninstallResult> {
  const uninstallCommand = createAgentUninstallCommand(command);

  return {
    uninstalled: true,
    command: uninstallCommand,
    install: await uninstallCli(getInstallOptions(command, paths.binPath, env)),
    skill: await uninstallSkill(paths.skillFile),
    clientSkillLinks: await uninstallClientSkillLinks(env, paths.skillDir),
    nextSteps: [
      "Remove any readany MCP server snippet from external agent client configs that were edited manually.",
    ],
  };
}
