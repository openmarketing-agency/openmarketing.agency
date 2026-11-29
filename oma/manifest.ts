const manifest = Bun.YAML.parse(await Bun.file(`${import.meta.dir}/versions.yaml`).text()) as {
  version: string;
  components: Record<string, { version?: string; image?: string; source?: string }>;
  build_images: Record<string, string>;
};
const { version, components, build_images: images } = manifest;
for (const [name, file] of [['oma-cli', 'package.json'], ['oma-console', 'package.json']] as const) {
  const actual = (await Bun.file(`${import.meta.dir}/../${name}/${file}`).json()).version;
  if (!/^\d+\.\d+\.\d+$/.test(actual) || components[name]?.version !== actual) throw new Error(`${name} source version does not match oma/versions.yaml`);
}
if (components['oma-agent']?.source !== '../oma-agent') throw new Error('oma-agent must build from the sibling source');
if (!/@sha256:[a-f0-9]{64}$/.test(images.agent_base ?? '')) throw new Error('agent_base must be pinned by digest');
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid stack version in oma/versions.yaml');
if (Bun.argv.length > 3 || (Bun.argv[2] !== undefined && Bun.argv[2] !== `v${version}`)) throw new Error(`Release tag must be v${version}`);
if (!/@sha256:[a-f0-9]{64}$/.test(components.camofox.image ?? '')) throw new Error('Camofox must be pinned by digest');
for (const [name, value] of Object.entries({
  OMA_STACK_VERSION: version, OMA_CLI_VERSION: components['oma-cli'].version,
  OMA_CONSOLE_VERSION: components['oma-console'].version, OMA_NODE_IMAGE: images.node, OMA_BUN_IMAGE: images.bun,
  OMA_CONSOLE_IMAGE: `oma-console:${components['oma-console'].version}`,
  OMA_AGENT_BASE: images.agent_base,
})) {
  if (!value || !/^[a-zA-Z0-9./:@_-]+$/.test(value)) throw new Error(`Invalid build value for ${name}`);
  console.log(`export ${name}='${value}'`);
}
