/**
 * Rurea Phase R1 电脑节点 / Streamable HTTP MCP 纯逻辑层（零原生依赖，可完整单测）：
 *
 * - 与 native `mcpEndpointAllowed`、客户端 `net-security.ts` 同构的地址安全边界校验；
 * - 3 个常见接入场景预设（局域网电脑 / Tailscale / HTTPS 远端）；
 * - `mcp__<nodeTag>__<tool>` 全限定名解析与节点工具挂载摘要。
 *
 * 严格约束：只能使用 `import type` 引入类型，绝不触发 `react-native` 运行时加载。
 */
import type { AgentMcpNode, AgentMcpNodeSummary } from './agent';

export type McpPresetId = 'local_pc_lan' | 'tailscale_pc' | 'https_remote';

export interface McpNodePreset {
  id: McpPresetId;
  name: string;
  defaultName: string;
  urlPlaceholder: string;
  allowLanHttp: boolean;
  description: string;
}

export const MCP_NODE_PRESETS: readonly McpNodePreset[] = [
  {
    id: 'local_pc_lan',
    name: '局域网电脑',
    defaultName: '我的电脑',
    urlPlaceholder: 'http://192.168.1.20:3095/mcp',
    allowLanHttp: true,
    description: '同一 Wi-Fi 下连接电脑端 MCP / DS-Bot 工作区工具',
  },
  {
    id: 'tailscale_pc',
    name: 'Tailscale',
    defaultName: '远程工作站',
    urlPlaceholder: 'http://100.64.0.10:3095/mcp',
    allowLanHttp: true,
    description: '经 WireGuard 加密内网（100.64.x.x）跨网访问家里或公司电脑',
  },
  {
    id: 'https_remote',
    name: 'HTTPS 远端',
    defaultName: '云端 MCP',
    urlPlaceholder: 'https://mcp.example.com/mcp',
    allowLanHttp: false,
    description: '通过 Cloudflare Tunnel 或 TLS 反向代理访问标准化 MCP 端点',
  },
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MDNS_LOCAL_REGEX = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/;

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 127) return true;
  return false;
}

function parseAuthority(clean: string): {
  proto: string;
  host: string;
  hasUserInfo: boolean;
  error?: string;
} {
  if (/[\s\u0000-\u001f]/.test(clean)) {
    return { proto: '', host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
  }
  const schemeMatch = clean.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
  if (!schemeMatch) {
    return { proto: '', host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
  }
  const proto = `${schemeMatch[1].toLowerCase()}:`;
  if (proto !== 'https:' && proto !== 'http:') {
    return {
      proto,
      host: '',
      hasUserInfo: false,
      error: `不支持协议 ${proto}，请使用 https:// 或 http://`,
    };
  }
  const rest = schemeMatch[2];
  if (!rest.startsWith('//')) {
    return { proto, host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
  }
  const afterSlashes = rest.slice(2);
  const authEnd = afterSlashes.search(/[/?#]/);
  const authority = authEnd === -1 ? afterSlashes : afterSlashes.slice(0, authEnd);
  if (!authority) {
    return { proto, host: '', hasUserInfo: false, error: 'MCP 地址缺少主机名' };
  }
  if (authority.includes('@')) {
    return { proto, host: '', hasUserInfo: true, error: 'URL 中不能包含明文用户名或密码' };
  }
  let host = '';
  let portPart = '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx <= 1) {
      return { proto, host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
    }
    host = authority.slice(1, closeIdx).toLowerCase();
    const tail = authority.slice(closeIdx + 1);
    if (tail) {
      if (!tail.startsWith(':')) {
        return { proto, host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
      }
      portPart = tail.slice(1);
    }
  } else {
    const colonIdx = authority.indexOf(':');
    if (colonIdx >= 0) {
      if (authority.indexOf(':', colonIdx + 1) >= 0) {
        return { proto, host: '', hasUserInfo: false, error: 'MCP 地址格式不正确' };
      }
      host = authority.slice(0, colonIdx).toLowerCase();
      portPart = authority.slice(colonIdx + 1);
    } else {
      host = authority.toLowerCase();
    }
  }
  if (!host || !/^[a-z0-9._:-]+$/.test(host)) {
    return { proto, host: '', hasUserInfo: false, error: 'MCP 地址缺少主机名' };
  }
  if (portPart !== '') {
    const portNum = Number(portPart);
    if (!/^\d+$/.test(portPart) || portNum < 1 || portNum > 65535) {
      return { proto, host: '', hasUserInfo: false, error: 'MCP 端口无效' };
    }
  }
  return { proto, host, hasUserInfo: false };
}

/**
 * 与 Kotlin `mcpEndpointAllowed` 保持完全一致：
 * - 拒绝非 HTTP(S) 协议以及带内嵌用户名密码的 URL；
 * - HTTPS 永远放行；
 * - HTTP 回环地址（localhost / 127.0.0.1 / ::1）永远放行；
 * - 私有 IPv4（10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16）及 *.local
 *   仅在 `allowLanHttp === true` 时放行；
 * - 公网 HTTP（包括开启局域网开关时）一律 fail-closed 拦截。
 */
export function mcpEndpointAllowed(
  rawUrl: string,
  allowLanHttp: boolean,
): { ok: boolean; reason?: string } {
  const clean = String(rawUrl ?? '').trim();
  if (!clean) {
    return { ok: false, reason: '请填写 MCP 服务地址' };
  }
  const { proto, host, error } = parseAuthority(clean);
  if (error) {
    return { ok: false, reason: error };
  }
  if (proto === 'https:') {
    return { ok: true };
  }
  if (LOOPBACK_HOSTS.has(host)) {
    return { ok: true };
  }
  if (!isPrivateIpv4(host) && !MDNS_LOCAL_REGEX.test(host)) {
    return { ok: false, reason: '公网地址必须使用 HTTPS，禁止明文 HTTP 传输凭据' };
  }
  if (!allowLanHttp) {
    return { ok: false, reason: '当前未开启「允许局域网 HTTP」，请先开启开关或改用 HTTPS' };
  }
  return { ok: true };
}

export function parseMcpQualifiedToolName(
  toolName: string | null | undefined,
): { nodeTag: string; remoteTool: string } | null {
  const clean = String(toolName ?? '').trim();
  if (!clean.startsWith('mcp__')) return null;
  const secondSep = clean.indexOf('__', 5);
  if (secondSep <= 5) return null;
  const nodeTag = clean.slice(5, secondSep).trim();
  const remoteTool = clean.slice(secondSep + 2).trim();
  if (!nodeTag || !remoteTool) return null;
  return { nodeTag, remoteTool };
}

export function summarizeMcpNodes(
  nodes: readonly AgentMcpNode[] | null | undefined,
): AgentMcpNodeSummary & { badgeText: string; ready: boolean } {
  if (!nodes || nodes.length === 0) {
    return {
      totalNodes: 0,
      enabledNodes: 0,
      onlineNodes: 0,
      activeToolCount: 0,
      badgeText: '节点',
      ready: false,
    };
  }
  let enabledNodes = 0;
  let onlineNodes = 0;
  let activeToolCount = 0;
  for (const node of nodes) {
    if (!node.enabled) continue;
    enabledNodes += 1;
    if (node.lastStatus === 'online') onlineNodes += 1;
    activeToolCount += node.tools?.length ?? 0;
  }
  if (activeToolCount > 0) {
    return {
      totalNodes: nodes.length,
      enabledNodes,
      onlineNodes,
      activeToolCount,
      badgeText: `MCP · ${activeToolCount}`,
      ready: true,
    };
  }
  return {
    totalNodes: nodes.length,
    enabledNodes,
    onlineNodes,
    activeToolCount: 0,
    badgeText: enabledNodes > 0 ? 'MCP · 待同步' : '节点',
    ready: false,
  };
}

export interface ParsedMcpPairing {
  name?: string;
  url: string;
  authToken?: string;
  allowLanHttp: boolean;
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

function parseQueryPairs(qs: string): Array<[string, string]> {
  if (!qs) return [];
  const pairs: Array<[string, string]> = [];
  for (const part of qs.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = safeDecode(eq >= 0 ? part.slice(0, eq) : part).trim();
    const val = eq >= 0 ? safeDecode(part.slice(eq + 1)) : '';
    if (key) pairs.push([key, val]);
  }
  return pairs;
}

function isLanOnlyHttp(url: string): boolean {
  const withoutOptIn = mcpEndpointAllowed(url, false).ok;
  if (withoutOptIn) return false;
  return mcpEndpointAllowed(url, true).ok;
}

/**
 * 解析扫码/剪贴板里的 Rurea MCP 节点导入文本：
 * - 支持 `rurea-mcp://connect?name=...&url=...&token=...&lan=1`
 * - 支持直连 HTTP(S) URL（自动剥离 `?token=` 或 `#token=` 并回填鉴权）
 * - 强制通过 `mcpEndpointAllowed` 边界校验（公网 HTTP 一律拒绝），且绝不返回或自动开启 `allowAutonomousRead`。
 */
export function parseMcpNodePairingText(raw: string): ParsedMcpPairing | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  const rureaMatch = trimmed.match(/^rurea-mcp:\/\/connect(?:\?(.*))?$/i);
  if (rureaMatch) {
    const map = new Map(parseQueryPairs(rureaMatch[1] ?? ''));
    const rawUrl = (map.get('url') ?? '').trim();
    if (!rawUrl) return null;
    const name = (map.get('name') ?? '').trim();
    const authToken = (map.get('token') ?? '').trim();
    const lanFlag = (map.get('lan') ?? '').trim().toLowerCase();
    const allowLanHttp =
      lanFlag === '1' || lanFlag === 'true' || isLanOnlyHttp(rawUrl);
    if (!mcpEndpointAllowed(rawUrl, allowLanHttp).ok) return null;
    return {
      ...(name ? { name } : {}),
      url: rawUrl,
      ...(authToken ? { authToken } : {}),
      allowLanHttp,
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const hashIdx = trimmed.indexOf('#');
    const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
    const qIdx = beforeHash.indexOf('?');
    const basePart = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
    const queryPart = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';

    let authToken = '';
    const keptQuery: string[] = [];
    for (const part of queryPart ? queryPart.split('&') : []) {
      if (!part) continue;
      const eq = part.indexOf('=');
      const key = safeDecode(eq >= 0 ? part.slice(0, eq) : part).trim();
      const val = eq >= 0 ? safeDecode(part.slice(eq + 1)).trim() : '';
      if ((key === 'token' || key === 'authToken') && !authToken && val) {
        authToken = val;
      } else {
        keptQuery.push(part);
      }
    }
    if (!authToken && hashPart) {
      for (const [k, v] of parseQueryPairs(hashPart)) {
        if ((k === 'token' || k === 'authToken') && v.trim()) {
          authToken = v.trim();
          break;
        }
      }
    }

    const cleanUrl = keptQuery.length > 0 ? `${basePart}?${keptQuery.join('&')}` : basePart;
    const allowLanHttp = isLanOnlyHttp(cleanUrl);
    if (!mcpEndpointAllowed(cleanUrl, allowLanHttp).ok) return null;
    return {
      url: cleanUrl,
      ...(authToken ? { authToken } : {}),
      allowLanHttp,
    };
  }

  return null;
}
