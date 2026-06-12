#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/.." && pwd)"
codex_home="${CODEX_HOME:-"${HOME}/.codex"}"
agents_home="${AGENTS_HOME:-"${HOME}/.agents"}"
plugins_home="${PLUGINS_HOME:-"${HOME}/plugins"}"
plugin_id="planforge"
legacy_plugin_id="codex-workflow-plugin"
plugin_link="${plugins_home}/${plugin_id}"
legacy_plugin_link="${plugins_home}/${legacy_plugin_id}"
legacy_codex_plugin_link="${codex_home}/plugins/personal/${legacy_plugin_id}"
marketplace_file="${agents_home}/plugins/marketplace.json"
personal_cache_root="${codex_home}/plugins/cache/personal"
plugin_cache="${codex_home}/plugins/cache/personal/${plugin_id}"
legacy_plugin_cache="${codex_home}/plugins/cache/personal/${legacy_plugin_id}"
source_path="./plugins/${plugin_id}"
if [[ "${plugins_home}" != "${HOME}/plugins" ]]; then
  source_path="${plugin_link}"
fi

mkdir -p "$(dirname "${plugin_link}")" "$(dirname "${marketplace_file}")"

if [[ -L "${legacy_plugin_link}" ]]; then
  rm "${legacy_plugin_link}"
elif [[ -e "${legacy_plugin_link}" ]]; then
  echo "Refusing to remove non-symlink legacy plugin path: ${legacy_plugin_link}" >&2
  exit 1
fi
if [[ -L "${legacy_codex_plugin_link}" ]]; then
  rm "${legacy_codex_plugin_link}"
elif [[ -e "${legacy_codex_plugin_link}" ]]; then
  echo "Refusing to remove non-symlink legacy Codex plugin path: ${legacy_codex_plugin_link}" >&2
  exit 1
fi

if [[ -L "${plugin_link}" ]]; then
  current_target="$(readlink "${plugin_link}")"
  if [[ "${current_target}" != "${repo_root}" ]]; then
    rm "${plugin_link}"
    ln -s "${repo_root}" "${plugin_link}"
  fi
elif [[ -e "${plugin_link}" ]]; then
  echo "Refusing to replace non-symlink plugin path: ${plugin_link}" >&2
  exit 1
else
  ln -s "${repo_root}" "${plugin_link}"
fi

if [[ -d "${personal_cache_root}" ]]; then
  find "${personal_cache_root}" -type d \( -name "${plugin_id}" -o -name "${legacy_plugin_id}" \) -prune -exec rm -rf {} +
fi

node --input-type=module - "${marketplace_file}" "${plugin_id}" "${source_path}" <<'NODE'
import { writeFile } from "node:fs/promises";

const [marketplaceFile, pluginId, sourcePath] = process.argv.slice(2);
const marketplace = {
  name: "personal",
  interface: {
    displayName: "Personal",
  },
  plugins: [
    {
      name: pluginId,
      source: {
        source: "local",
        path: sourcePath,
      },
      policy: {
        installation: "AVAILABLE",
        authentication: "ON_INSTALL",
      },
      category: "Productivity",
    },
  ],
};

await writeFile(marketplaceFile, `${JSON.stringify(marketplace, null, 2)}\n`, "utf8");
NODE

if [[ "${PLANFORGE_SKIP_APP_SERVER_INSTALL:-}" != "1" ]]; then
  node --input-type=module - "${marketplace_file}" "${plugin_id}" <<'NODE'
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [marketplacePath, pluginName] = process.argv.slice(2);
const proc = spawn("codex", ["app-server"], {
  stdio: ["pipe", "pipe", "inherit"],
  env: process.env,
});
const lines = createInterface({ input: proc.stdout });
let nextId = 1;
const pending = new Map();

lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) {
    request.reject(new Error(message.error.message));
  } else {
    request.resolve(message.result);
  }
});

function request(method, params) {
  const id = nextId++;
  proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function notify(method, params) {
  proc.stdin.write(`${JSON.stringify({ method, params })}\n`);
}

try {
  await request("initialize", {
    clientInfo: {
      name: "planforge_installer",
      title: "PlanForge Installer",
      version: "0.1.0",
    },
    capabilities: { experimentalApi: true },
  });
  notify("initialized", {});
  await request("plugin/install", { marketplacePath, pluginName });
} finally {
  lines.close();
  proc.kill();
}
NODE
else
  echo "Skipped app-server plugin/install because PLANFORGE_SKIP_APP_SERVER_INSTALL=1"
fi

echo "Installed ${plugin_id} at ${plugin_link}"
echo "Marketplace written to ${marketplace_file}"
echo "Cleared stale plugin cache at ${plugin_cache}"
echo "Removed legacy plugin link/cache for ${legacy_plugin_id}"
