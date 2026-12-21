// Run only in a disposable Linux container with an isolated network namespace.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const dir = __dirname
function run(exe, args, input) {
  return execFileSync(exe, args, { encoding: 'utf8', timeout: 15000, input })
}
function ip(...args) { return run('ip', args) }
function nft(...args) { return run('nft', args) }
function batch(input) { return run('nft', ['-f', '-'], input) }
function loader(action) { return run('node', [path.join(dir, 'observer.cjs'), action]) }
function ping(ns, family, target, count = 3) {
  return ip('netns', 'exec', ns, family === 6 ? 'ping6' : 'ping', '-c', String(count), '-W', '1', '-s', '56', target)
}
function setRows(family, name) {
  const entries = JSON.parse(nft('-j', 'list', 'set', family, 'mcxd_observer', name)).nftables
  const set = entries.find(item => item.set)?.set
  assert.ok(set, `missing set ${name}`)
  return (set.elem ?? []).map(item => {
    const entry = item.elem ?? item
    const value = entry.val ?? entry
    const key = typeof value === 'object' && value !== null ? value.concat ?? value : value
    const counter = entry.counter ?? (entry.expr ?? []).find(item => item.counter)?.counter
    assert.ok(counter, `missing counter in ${JSON.stringify(entry)}`)
    return { key: Array.isArray(key) ? key.join('|') : String(key), ...counter }
  })
}
function counter(family, name, key) {
  return setRows(family, name).find(row => row.key === key) ?? { packets: 0, bytes: 0 }
}
function expectDelta(label, family, name, key, before, packets, bytes) {
  const after = counter(family, name, key)
  if (after.packets - before.packets !== packets || after.bytes - before.bytes !== bytes) console.log('DIAG', label, before, after, nft('-j','list','set',family,'mcxd_observer',name))
  assert.equal(after.packets - before.packets, packets, label + ' packets')
  assert.equal(after.bytes - before.bytes, bytes, label + ' bytes')
  console.log('PASS', label, packets, 'packets,', bytes, 'bytes')
}
function veth(ns, host, peer) {
  ip('netns', 'add', ns)
  ip('link', 'add', host, 'type', 'veth', 'peer', 'name', peer)
  ip('link', 'set', peer, 'netns', ns)
  ip('link', 'set', host, 'up')
  ip('-n', ns, 'link', 'set', 'lo', 'up')
  ip('-n', ns, 'link', 'set', peer, 'up')
}
function routed(ns, host, peer, index) {
  veth(ns, host, peer)
  ip('addr', 'add', `198.18.${index}.1/24`, 'dev', host)
  ip('-n', ns, 'addr', 'add', `198.18.${index}.2/24`, 'dev', peer)
  ip('-n', ns, 'route', 'add', 'default', 'via', `198.18.${index}.1`)
  ip('-6', 'addr', 'add', `fd18:${index}::1/64`, 'dev', host, 'nodad')
  ip('-n', ns, '-6', 'addr', 'add', `fd18:${index}::2/64`, 'dev', peer, 'nodad')
  ip('-n', ns, '-6', 'route', 'add', 'default', 'via', `fd18:${index}::1`)
  // Permanent neighbors eliminate timing-dependent IPv6 neighbor discovery
  // from exact packet/byte assertion intervals.
  const hostMAC = JSON.parse(ip('-j','link','show','dev',host))[0].address
  const peerMAC = JSON.parse(ip('-n',ns,'-j','link','show','dev',peer))[0].address
  ip('-6','neigh','replace',`fd18:${index}::2`,'lladdr',peerMAC,'nud','permanent','dev',host)
  ip('-n',ns,'-6','neigh','replace',`fd18:${index}::1`,'lladdr',hostMAC,'nud','permanent','dev',peer)
}
assert.equal(fs.readFileSync('/proc/sys/net/ipv4/ip_forward','utf8').trim(), '1', 'lab forwarding must be enabled')
assert.equal(fs.readFileSync('/proc/sys/net/ipv6/conf/all/forwarding','utf8').trim(), '1')
routed('left','rleft','cleft',1)
routed('right','rright','cright',2)
veth('bleft','bport1','bpeer1')
veth('bright','bport2','bpeer2')
ip('link', 'add', 'testbr', 'type', 'bridge')
ip('link', 'set', 'testbr', 'up')
ip('link', 'set', 'bport1', 'master', 'testbr')
ip('link', 'set', 'bport2', 'master', 'testbr')
ip('-n','bleft','addr','add','198.19.0.1/24','dev','bpeer1')
ip('-n','bright','addr','add','198.19.0.2/24','dev','bpeer2')
const mihomoBin = process.env.MIHOMO_BIN || '/usr/local/bin/mihomo'
assert.ok(fs.existsSync(mihomoBin), 'lab image must include Mihomo for actual TPROXY test')
fs.mkdirSync('/tmp/mcxd-observer-proxy', { recursive: true })
const proxyYaml = '/tmp/mcxd-observer-proxy/config.yaml'
fs.writeFileSync(proxyYaml, 'tproxy-port: 7894\nallow-lan: true\nbind-address: "*"\nmode: rule\nlog-level: silent\nrules:\n  - MATCH,REJECT\n')
const proxy = spawn(mihomoBin, ['-d','/tmp/mcxd-observer-proxy','-f',proxyYaml], { stdio: 'ignore' })
proxy.unref()
let ready = false
for (let i=0; i<20; i++) {
  if (run('ss', ['-lun']).includes(':7894')) { ready = true; break }
  run('sh', ['-c','sleep 0.2'])
}
assert.ok(ready, 'actual Mihomo TPROXY listener unavailable')
batch(`table ip lab_existing {
 chain forward { type filter hook forward priority 0; policy accept;
  ip saddr 198.18.1.2 ip daddr 198.18.2.2 udp dport 9999 counter drop
 }
 chain prerouting { type filter hook prerouting priority 0; policy accept;
  meta mark 233 ip protocol udp tproxy to :7894
  ip daddr 198.20.1.1 udp dport 7894 tproxy to :7894 meta mark set 233
 }
 chain output { type route hook output priority 0; policy accept;
  ip daddr 198.18.2.2 udp dport 7894 meta mark set 233
 }
}
table ip6 lab_existing6 {
 chain input { type filter hook input priority 0; policy accept;
  iifname "rleft" icmpv6 type != echo-request drop
 }
 chain output { type filter hook output priority 0; policy accept;
  oifname "rleft" icmpv6 type != echo-reply drop
 }
}`)
ip('rule','add','pref','32761','fwmark','233','lookup','100')
ip('route','add','local','default','dev','lo','table','100')
ping('left',4,'198.18.2.2',2)
ping('left',6,'fd18:2::2',2)
ping('left',4,'198.18.1.1',2)
ping('left',6,'fd18:1::1',2)
ping('bleft',4,'198.19.0.2',2)
const structure = nft('-s','list','table','ip','lab_existing')
const structure6 = nft('-s','list','table','ip6','lab_existing6')
console.log(loader('dry-run').trim())
console.log(loader('install').trim())
for (let repeat = 0; repeat < 2; repeat++) {
  for (const [family, target, bytes] of [[4,'198.18.2.2',84],[6,'fd18:2::2',104]]) {
    const name = 'forward' + family
    const fwd = counter('inet',name,'rleft|rright')
    const rev = counter('inet',name,'rright|rleft')
    ping('left',family,target)
    expectDelta(name + ' left→right','inet',name,'rleft|rright',fwd,3,3*bytes)
    expectDelta(name + ' right→left','inet',name,'rright|rleft',rev,3,3*bytes)
  }
  for (const [family, target, bytes] of [[4,'198.18.1.1',84],[6,'fd18:1::1',104]]) {
    const incoming = counter('inet','input'+family,'rleft')
    const outgoing = counter('inet','output'+family,'rleft')
    ping('left',family,target)
    expectDelta('input'+family,'inet','input'+family,'rleft',incoming,3,3*bytes)
    expectDelta('output'+family,'inet','output'+family,'rleft',outgoing,3,3*bytes)
  }
}
// Use a one-shot UDP datagram to exercise the actual mark-based local-delivery
// policy, actual Mihomo IP_TRANSPARENT socket interception and pre-observer drop.
const udp = "const d=require('node:dgram').createSocket('udp4');d.send(Buffer.alloc(32),Number(process.argv[2]),process.argv[1],()=>d.close())"
const forwardBefore = counter('inet','forward4','rleft|rright')
ip('netns','exec','left','node','-e',udp,'198.18.2.2','9999')
expectDelta('existing filter drop excluded','inet','forward4','rleft|rright',forwardBefore,0,0)
const markedBefore = counter('inet','tproxy4','rleft')
ip('netns','exec','left','node','-e',udp,'198.20.1.1','7894')
expectDelta('mark 233 local input','inet','tproxy4','rleft',markedBefore,1,60)
const redirectBefore = counter('inet','redirected_output4','rright')
const localTproxyBefore = counter('inet','tproxy4','lo')
run('node',['-e',udp,'198.18.2.2','7894'])
expectDelta('mark233 redirected output','inet','redirected_output4','rright',redirectBefore,1,60)
expectDelta('mark233 local reentry input','inet','tproxy4','lo',localTproxyBefore,1,60)
const bridgeBefore = counter('bridge','forward_l2','bport1|bport2')
ping('bleft',4,'198.19.0.2',3)
const bridgeAfter= counter('bridge','forward_l2','bport1|bport2')
assert.ok(bridgeAfter.packets-bridgeBefore.packets>=3,'bridge packets')
assert.ok(bridgeAfter.bytes-bridgeBefore.bytes>=3*84,'bridge bytes')
console.log('PASS bridge L2 forwarding',bridgeAfter.packets-bridgeBefore.packets,'packets')
const retained = counter('inet','forward4','rleft|rright')
console.log(loader('install').trim())
assert.deepEqual(counter('inet','forward4','rleft|rright'),retained,'idempotent install reset counters')
console.log('PASS restart retains counters')
console.log('SET JSON', nft('-j','list','set','inet','mcxd_observer','forward4'))
console.log(loader('remove').trim())
assert.equal(nft('-s','list','table','ip','lab_existing'),structure,'existing nft table changed')
assert.equal(nft('-s','list','table','ip6','lab_existing6'),structure6,'existing IPv6 nft table changed')
ping('left',4,'198.18.2.2',2)
ping('left',6,'fd18:2::2',2)
ping('bleft',4,'198.19.0.2',2)
console.log('PASS observer removal preserves original rules and forwarding')
proxy.kill('SIGTERM')
