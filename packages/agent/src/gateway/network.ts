import type { Network } from '@metacubexd/config-editor'

// Parse only the known IPv4 table shape. Unrecognized syntax must not authorize a write.
export function readNetwork(
  nft: string,
  rules: string,
  routes: string,
  info: Pick<
    Network,
    'dns' | 'management' | 'familyPaths' | 'wgPorts' | 'neighbors'
  >,
): Network {
  const lines = nft
    .replace(/counter(?: packets \d+ bytes \d+)?/g, '')
    .replace(/[ \t]+/g, ' ')
  const chain = (key: string) =>
    lines.split(`chain ${key} {`)[1]?.split(/\n *\}/)[0] ?? ''
  const output = chain('output')
  const pre = chain('prerouting')
  const target = chain('clash_tproxy').match(
    /(?:ip protocol|meta l4proto) \{ (?:tcp, udp|udp, tcp|6, 17|17, 6) \} tproxy to :(\d+) meta mark set (\w+)/,
  )
  const mark = Number(target?.[2]) || 0
  const bypass = output.split('meta mark set')[0] ?? ''
  const redirect =
    output.includes('type route hook output') &&
    pre.includes('hook prerouting') &&
    Number(output.match(/meta mark set (\w+)/)?.[1]) === mark &&
    Number(pre.match(/meta mark (\w+) goto clash_tproxy/)?.[1]) === mark
      ? mark
      : 0
  const rp = [
    ...rules.matchAll(
      /^(\d+):\s+from all fwmark (\w+)(?:\/0xffffffff)? lookup (\d+)\s*$/gm,
    ),
  ].filter((r) => Number(r[2]) === redirect)
  const family = rules.match(
    /^(\d+):\s+from all to 192\.168\.0\.0\/16 lookup (\d+)\s*$/m,
  )
  const rule = rp.length === 1 ? rp[0] : undefined
  return {
    ...info,
    tproxy: Number(target?.[1]) || 0,
    outbound: Number(bypass.match(/meta mark (\w+) accept/)?.[1]) || 0,
    redirect,
    lookup: Number(rule?.[3]) || 0,
    proxyPriority: Number(rule?.[1]) || 0,
    localDevice:
      routes.match(/^local default dev (\S+) scope host\b/m)?.[1] ?? '',
    familyPriority: Number(family?.[1]) || 0,
    familyTable: Number(family?.[2]) || 0,
    privateBypass:
      pre.includes('ip daddr @private_address_set accept') &&
      lines.includes('192.168.0.0/16') &&
      bypass.includes('ip daddr @private_address_set accept'),
    wgBypass: (bypass.match(/udp sport \{ ([\d, ]+) \} accept/)?.[1] ?? '')
      .split(',')
      .map(Number),
    chains: [...lines.matchAll(/chain (\w+) \{/g)].map((m) => m[1]!),
    ipv6Covered: false,
  }
}

export function compareScripts(files: Record<string, string>, n: Network) {
  const notes: string[] = []
  const nft = files['clash-start.nft'] ?? ''
  for (const [name, expected] of Object.entries({
    tproxy_port: n.tproxy,
    clash_mark: n.outbound,
    default_mark: n.redirect,
  })) {
    const v = nft.match(
      new RegExp(`^\\s*define\\s+${name}\\s*=\\s*(\\w+)`, 'm'),
    )?.[1]
    if (!v || Number(v) !== expected)
      notes.push(`clash-start.nft · ${name} 与运行值不一致或缺失`)
  }
  for (const name of ['setup.sh', 'down.sh']) {
    const text = files[name] ?? ''
    if (!text) notes.push(`${name} · 文件未读取`)
    for (const line of text.split('\n')) {
      const cmd = line.trim().split('#')[0]!
      if (!/^ip\s+rule\s+del(?:ete)?\s/.test(cmd)) continue
      if (Number(cmd.match(/fwmark\s+(\w+)/)?.[1]) === n.redirect)
        notes.push(`${name} · 会删除当前透明代理查表规则`)
      if (/to\s+192\.168\.0\.0\/16/.test(cmd))
        notes.push(`${name} · 会删除家庭查表规则`)
    }
  }
  if (!files['clash-stop.nft']) notes.push('clash-stop.nft · 文件未读取')
  else if (/flush\s+table\s+(?:ip\s+)?clash/.test(files['clash-stop.nft']))
    notes.push('clash-stop.nft · 清空代理表，无法单独恢复路由')
  return notes
}
