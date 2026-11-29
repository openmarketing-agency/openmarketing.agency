const manifest = Bun.YAML.parse(await Bun.file(`${import.meta.dir}/versions.yaml`).text()) as {
  version: string;
  components: Record<string, { version?: string; image?: string }>;
};
const { version, components } = manifest;
export const stackCamofoxImage = components.camofox.image;
if (!/@sha256:[a-f0-9]{64}$/.test(stackCamofoxImage ?? '')) throw new Error('Camofox must be pinned by digest');

if (import.meta.main) {
  for (const [name, file] of [['oma-cli', 'package.json'], ['oma-console', 'package.json']] as const) {
    const actual = (await Bun.file(`${import.meta.dir}/../${name}/${file}`).json()).version;
    if (!/^\d+\.\d+\.\d+$/.test(actual) || components[name]?.version !== actual) throw new Error(`${name} source version does not match oma/versions.yaml`);
  }

  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid stack version in oma/versions.yaml');
  if (Bun.argv.length > 3 || (Bun.argv[2] !== undefined && Bun.argv[2] !== `v${version}`)) throw new Error(`Release tag must be v${version}`);


}
