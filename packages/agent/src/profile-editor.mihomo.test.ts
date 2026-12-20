import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diffDocument } from '@metacubexd/config-editor'
import { expect, it } from 'vitest'
import { createProfileConfigEditor } from './profile-editor'
import { createProfileStore } from './profiles'
import { createSupervisor } from './supervisor'

// Opt-in, never uses the developer's active kernel or configuration.
it.skipIf(!process.env.TEST_MIHOMO_BIN)(
  'validates and applies policies against a real local Mihomo',
  async () => {
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (!address || typeof address === 'string')
      throw new Error('No test address')
    const homeDir = await mkdtemp(join(tmpdir(), 'mcxd-native-'))
    const activeConfigPath = join(homeDir, 'active.yaml')
    const profiles = createProfileStore({
      dir: join(homeDir, 'profiles'),
      activeConfigPath,
    })
    const supervisor = createSupervisor({
      homeDir,
      activeConfigPath,
      autoRestart: false,
      binaryPath: process.env.TEST_MIHOMO_BIN!,
      externalController: '127.0.0.1:' + address.port,
    })
    try {
      const base = 'mode: rule\nrules: ["MATCH,DIRECT"]\n'
      const { id } = await profiles.create({ name: 'native', content: base })
      await profiles.setActive(id)
      const initial = await supervisor.start()
      expect(initial.status).toBe('running')
      const saved = await readFile(activeConfigPath, 'utf8')
      const editor = createProfileConfigEditor({
        profiles,
        supervisor,
        homeDir,
      })
      const bad = diffDocument(base, 'rules: ["IP-CIDR,bad-cidr,DIRECT"]\n')
      const refused = await editor.preview(id, bad)
      expect(refused.diagnostics).toMatchObject([
        { code: 'kernel-validation', severity: 'error' },
      ])
      await expect(editor.apply(id, bad)).rejects.toThrow()
      expect(supervisor.getState().pid).toBe(initial.pid)
      expect(await readFile(activeConfigPath, 'utf8')).toBe(saved)

      const patch = diffDocument(
        base,
        `mode: rule
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver: [1.1.1.1]
  fake-ip-filter-mode: rule
  fake-ip-filter:
    - DOMAIN-SUFFIX,example.org,fake-ip
    - MATCH,real-ip
  nameserver-policy:
    '+.example.org': [1.1.1.1, 9.9.9.9]
proxy-groups:
  - {name: Target, type: select, proxies: [DIRECT, REJECT]}
rules:
  - DOMAIN-SUFFIX,example.org,Target
  - MATCH,DIRECT
`,
      )
      const approved = await editor.preview(id, patch)
      expect(approved.validatedDigest).toBeTruthy()
      const result = await editor.apply(id, patch, approved.validatedDigest)
      expect(result.kernel.status).toBe('running')
      expect(result.kernel.pid).not.toBe(initial.pid)
      expect(await profiles.read(id)).toContain('MATCH,real-ip')
    } finally {
      await supervisor.dispose()
      await rm(homeDir, { recursive: true, force: true })
    }
  },
  30000,
)
