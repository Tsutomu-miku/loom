import { execFile as exec } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";

const execFile = promisify(exec);
const digest = /^sha256:[a-f\d]{64}$/;
const repository =
  /^(?:[a-z\d][a-z\d.:-]*\/)*(?:[a-z\d]+(?:[._-]+[a-z\d]+)*)(?::[\w][\w.-]{0,127})?$/;
const { input } = JSON.parse(await text(process.stdin));
const requested = input.stack;
const includeProtected = input.include_protected;
const env = process.env;
const config = (key, fallback) =>
  JSON.parse(env[`NASHUB_CFG_${key}`] ?? JSON.stringify(fallback));
const mock = env.NASHUB_MOCK === "1";
const permitted = new Set(config("ALLOWED_STACKS", []));
const protectedServices = new Set(config("PROTECTED_SERVICES", ["mihomo"]));

async function docker(path) {
  const base = new URL(env.NASHUB_CFG_DOCKER_READ_URL);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("Invalid Docker read endpoint");
  }
  const response = await fetch(
    new URL(base.pathname.replace(/\/$/, "") + path, base),
    {
      method: "GET",
      headers: env.NASHUB_CFG_DOCKER_READ_TOKEN
        ? { Authorization: `Bearer ${env.NASHUB_CFG_DOCKER_READ_TOKEN}` }
        : {},
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) throw new Error("Docker read endpoint is unavailable");
  return response.json();
}

async function registryManifest(ref) {
  const { stdout } = await execFile(
    env.NASHUB_CFG_DOCKER_BIN ?? "docker",
    ["buildx", "imagetools", "inspect", "--raw", ref],
    {
      timeout: 11000,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: env.PATH,
        ...(env.NASHUB_CFG_DOCKER_CONFIG_DIR && {
          DOCKER_CONFIG: env.NASHUB_CFG_DOCKER_CONFIG_DIR,
        }),
      },
    },
  );
  return JSON.parse(stdout);
}

async function remoteConfig(ref, image) {
  let manifest = await registryManifest(ref);
  if (Array.isArray(manifest.manifests)) {
    const candidates = manifest.manifests.filter(
      ({ platform, digest: id }) =>
        typeof id === "string" &&
        digest.test(id) &&
        platform?.os === image.Os &&
        platform.architecture === image.Architecture &&
        (!image.Variant || platform.variant === image.Variant),
    );
    if (candidates.length !== 1) return;
    // Drop a tag without treating a registry port as the tag separator.
    const name =
      ref.lastIndexOf(":") > ref.lastIndexOf("/")
        ? ref.slice(0, ref.lastIndexOf(":"))
        : ref;
    manifest = await registryManifest(`${name}@${candidates[0].digest}`);
  }
  const value = manifest.config?.digest;
  return typeof value === "string" && digest.test(value) ? value : undefined;
}

async function check(container) {
  const labels = container.Labels ?? {};
  const stack = labels["com.docker.compose.project"];
  const service = labels["com.docker.compose.service"];
  const name = container.Names?.[0]?.replace(/^\//, "") ?? service;
  const ref = container.Image;
  const item = { stack, service, container: name, image: ref };
  if (
    !includeProtected &&
    (protectedServices.has(service) ||
      protectedServices.has(stack) ||
      protectedServices.has(name))
  ) {
    return { ...item, status: "protected" };
  }
  if (mock) return { ...item, status: container.mock_status };
  if (typeof ref !== "string" || digest.test(ref))
    return { ...item, status: "not_tagged" };
  if (ref.includes("@")) return { ...item, status: "pinned" };
  if (!repository.test(ref) || !digest.test(container.ImageID))
    return { ...item, status: "not_tagged" };
  try {
    const image = await docker(`/images/${container.ImageID}/json`);
    const remote = await remoteConfig(ref, image);
    if (!remote)
      return {
        ...item,
        status: "unknown",
        reason: "registry_platform_unavailable",
      };
    return {
      ...item,
      local_image_id: container.ImageID,
      remote_config_digest: remote,
      status: remote === container.ImageID ? "up_to_date" : "update_available",
    };
  } catch {
    return {
      ...item,
      status: "unknown",
      reason: "image_or_registry_read_failed",
    };
  }
}

function fixture(stack, service, image, mock_status) {
  return {
    Image: image,
    Labels: {
      "com.docker.compose.project": stack,
      "com.docker.compose.service": service,
    },
    mock_status,
  };
}

let result;
try {
  if (!mock && (!env.NASHUB_CFG_DOCKER_READ_URL || !permitted.size)) {
    throw new Error(
      "Configure a read-only Docker API and allowed_stacks, or enable NASHUB_MOCK=1",
    );
  }
  if (!mock && requested !== "all" && !permitted.has(requested)) {
    throw new Error("Requested stack is outside allowed_stacks");
  }
  console.error(
    `Checking image updates (${mock ? "offline mock" : "read-only"})`,
  );
  const inventory = mock
    ? [
        fixture(
          "media",
          "jellyfin",
          "jellyfin/jellyfin:latest",
          "update_available",
        ),
        fixture("media", "movies", "example/movies:1", "up_to_date"),
        fixture("network", "mihomo", "example/mihomo:1", "up_to_date"),
      ]
    : await docker("/containers/json?all=1");
  const selected = inventory.filter((container) => {
    const stack = container.Labels?.["com.docker.compose.project"];
    return (
      stack &&
      (mock || permitted.has(stack)) &&
      (requested === "all" || requested === stack)
    );
  });
  const items = [];
  for (const container of selected) items.push(await check(container));
  const checked_count = items.filter((item) =>
    ["up_to_date", "update_available"].includes(item.status),
  ).length;
  const updates_available = items.filter(
    (item) => item.status === "update_available",
  ).length;
  const unknown = items.filter((item) => item.status === "unknown").length;
  result = {
    ok: true,
    summary: `Checked ${checked_count} image(s); ${updates_available} update(s); ${unknown} unknown.`,
    data: { checked_count, updates_available, items },
    ...(unknown > 0 && {
      warnings: [
        "Some image or registry reads failed; review the unknown entries.",
      ],
    }),
  };
} catch (error) {
  const known = [
    "Configure a read-only Docker API and allowed_stacks, or enable NASHUB_MOCK=1",
    "Requested stack is outside allowed_stacks",
  ];
  result = {
    ok: false,
    summary: known.includes(error.message)
      ? error.message
      : "Docker inventory could not be read",
  };
  process.exitCode = 1;
}
await writeFile(process.env.NASHUB_RESULT_FILE, JSON.stringify(result), {
  mode: 0o600,
});
