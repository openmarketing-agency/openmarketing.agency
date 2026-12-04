// Rasterized from oma-console/public/oma-wordmark.svg. Each Unicode block
// represents a 2x2 sample of the original outline.
const wideWordmark = [
  '     ▗▄▟██████▙▄▖         ▗▄▄▄▄          ▄▄▄▄▖          ▄▄▄▄▖',
  '   ▗▟█████████████▄      ▟█████▙▖      ▗██████▙       ▗██████▙',
  '  ▟████▛▀    ▀▀████▙▖  ▗█████████▖    ▗████▜███▙▖    ▟████▜███▙',
  ' ▟███▛▘         ▜███▌ ▗████▀ ▝████▖  ▟████▘ ▀████▖  ▟███▛  ▜███▙▖',
  '▗████            ▜█▛ ▟████▘   ▝████▙▟███▛    ▝███▘▗████▛    ▝████▖',
  '▐███▌             ▘ ▟███▛▘      ▜██████▛      ▝▀ ▗████▀      ▝████▖',
  '▝████             ▗▟███▛         ▀███▛▀         ▄████▘        ▝▜███▙',
  ' ▜████▖          ▄████▛                  ▄    ▗▟███▛▘           ▜███▙',
  '  ▀█████▄▄▄▄▄▄▄▟█████▘                 ▗██████████▛              ▜███▙▖',
  '   ▝▀█████████████▛▀                   ▝▜███████▀▘                ▝████▖',
  '      ▝▀▀█████▀▀▀                                                  ▝▀▀▀▘',
];

const mediumWordmark = [
  '   ▗▄▟█████▙▄      ▗▄▙▄▖      ▗▄▄▄▖      ▗▄▟▄▖',
  ' ▗▟███▛▀▀▀▜███▄   ▟█████▄    ▟█████▙    ▟█████▙',
  ' ███▀      ▝▜██▌▗▟██▛ ▜██▙  ▟██▛ ▜██▙  ▟██▛ ▀██▙▖',
  '▐██▌         ▜▘▗███▘   ▀██▙███▘   ▀█▀▗███▀   ▝███▖',
  '▐██▙          ▄███▘     ▝███▛▘      ▗███▘     ▝▜██▖',
  ' ▜██▙       ▗▟██▛             ▗▄  ▗▟██▛▘        ▜██▙',
  '  ▀████▄▄▄█████▀              ███████▀           ▜██▙',
  '    ▀▀█████▀▀▘                 ▀▀▀▀▘              ▝▀▀▘',
];

const compactWordmark = [
  '  ▄█████▄   ▗▟█▄    ▄█▙▖   ▗▟█▖',
  '▗██▀▘ ▝▀██▖▗██▜█▙  ▟█▀██▖ ▄█▛▜█▙',
  '▐█▌     ▝▛▗██▘ ▀█▙▟█▘ ▝█▘▟█▛  ▜█▙',
  '▐█▌      ▄█▛▘   ▝▜▛▘    ▟█▛    ▜█▙',
  ' ▜█▙▄▖▄▄▟█▛         ▟▄▄▟█▛      ▝█▙',
  '  ▀▜████▀▘          ▀▀▀▀▘        ▝▀▘',
];

const asciiWordmark = [
  '  :+#####:    :##:    :##:    .+#+',
  ' +##:...+##. +#+##:  +#++#+  :##+##.',
  '+#+      :+.##:  +#+##+  +#.+#+  .##.',
  '+#+       :##.    :##:    .##+    .##:',
  ' +##:...:##+.         +#++##:       +#+',
  '  .+#####+.           :+++:          :+:',
];

const name = 'Open Marketing Agency';
const github = 'https://github.com/openmarketing-agency/openmarketing.agency';
const harborBlue = [39, 99, 146];
const skyBlue = [89, 183, 208];
const reset = '\x1b[0m';

function colorWordmark(lines: string[]) {
  if (process.env.NO_COLOR) return lines.join('\n');
  if (!/^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? '')) {
    return `\x1b[36m${lines.join('\n')}${reset}`;
  }

  return lines.map((line, index) => {
    const mix = 0.3 + 0.5 * index / (lines.length - 1);
    const rgb = harborBlue.map((channel, i) => Math.round(channel + mix * (skyBlue[i] - channel)));
    return `\x1b[38;2;${rgb.join(';')}m${line}`;
  }).join('\n') + reset;
}

export function printStartupBanner() {
  if (!process.stdout.isTTY || process.env.TERM === 'dumb') return;

  const columns = process.stdout.columns || 80;
  const locale = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG;
  const unicode = !locale || /utf-?8/i.test(locale);
  const layouts = unicode ? [wideWordmark, mediumWordmark, compactWordmark] : [asciiWordmark];
  // Leave the last column free so terminals with automatic wrapping stay aligned.
  const art = layouts.find(lines => lines.every(line => line.length < columns));
  const inset = art?.every(line => line.length + 2 < columns) ? '  ' : '';
  const logo = art && colorWordmark(art.map(line => inset + line));
  const title = columns > name.length ? name : 'OMA'.slice(0, columns);
  const star = unicode ? '★  ' : '*  ';
  const heart = unicode ? '♥  ' : '   ';
  // Keep the full URL copyable even when a narrow terminal wraps it.
  const linkInset = columns > inset.length + star.length + github.length ? inset + '   ' : '';

  console.log([
    '',
    ...(logo ? [logo, ''] : []),
    inset + title,
    '',
    inset + star + 'Star OMA on GitHub',
    linkInset + github,
    '',
    inset + heart + 'Made with love by the OMA team',
    inset + 'Your marketing sidekick.',
    '',
  ].join('\n'));
}
