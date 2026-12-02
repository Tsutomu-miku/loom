import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { HubError } from "../errors.js";

const privateV4 = new BlockList();
privateV4.addSubnet("10.0.0.0", 8);
privateV4.addSubnet("172.16.0.0", 12);
privateV4.addSubnet("192.168.0.0", 16);
const privateV6 = new BlockList();
privateV6.addSubnet("fd00::", 8, "ipv6");
const reservedV6 = new BlockList();
reservedV6.addSubnet("fd00:ec2::", 64, "ipv6");
const managementPorts = new Set([2375, 2376, 3081, 3082, 3090]);
export const hostname = (url: URL) =>
  url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
const portOf = (url: URL) =>
  Number(url.port || (url.protocol === "https:" ? 443 : 80));
const forbidden = () =>
  new HubError(422, "Target is outside the permitted LAN services");

export function targetUrl(value: string) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw forbidden();
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw forbidden();
  if (
    managementPorts.has(portOf(url)) ||
    /^(?:localhost|loom|nas-hub|nas-docker-agent|debian-runtime|metadata|instance-data|host\.docker\.internal)(?:[.-]|$)/i.test(
      hostname(url),
    )
  )
    throw forbidden();
  return url;
}

export const permittedAddress = (address: string) => {
  const family = isIP(address);
  return family === 4
    ? privateV4.check(address)
    : family === 6 &&
        privateV6.check(address, "ipv6") &&
        !reservedV6.check(address, "ipv6");
};

export async function resolveTarget(url: URL, resolve = lookup) {
  const host = hostname(url);
  const family = isIP(host);
  const addresses = family
    ? [{ address: host, family }]
    : await resolve(host, { all: true, verbatim: true }).catch(() => []);
  if (
    !addresses.length ||
    addresses.some((row) => !permittedAddress(row.address))
  )
    throw forbidden();
  return { address: addresses[0]!.address, port: portOf(url), host };
}
