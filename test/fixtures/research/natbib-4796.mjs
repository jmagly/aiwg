// Synthetic entries based only on the examples quoted in #4796. Continuations
// absent from the issue are explicitly synthetic, not recovered paper metadata.
export const titles = [
  ['seed2025thinking', '2025',
    '{Seed-Thinking-v1.5}: Advancing superb reasoning models with reinforcement\n  learning',
    'Seed-Thinking-v1.5: Advancing superb reasoning models with reinforcement learning'],
  ['pixartsigma', '2024',
    '{PIXART-$\\Sigma$}: Weak-to-strong training of diffusion transformer\n  for {4K} text-to-image generation',
    'PIXART-$\\Sigma$: Weak-to-strong training of diffusion transformer for 4K text-to-image generation'],
  ['januspro', '2025',
    'Janus-pro: Unified multimodal understanding and generation with data\n  and model scaling',
    'Janus-pro: Unified multimodal understanding and generation with data and model scaling'],
  ['ndm', '2026',
    'Narrow decision models: A system-1 architecture for calibrated, typed\n  decisions',
    'Narrow decision models: A system-1 architecture for calibrated, typed decisions'],
  ['chen2026regen', '2026',
    '{REGEN}: Replay-recycling for expert-to-generalist distillation with\n  synthetic continuation',
    'REGEN: Replay-recycling for expert-to-generalist distillation with synthetic continuation'],
  ['chen2025towards', '2025',
    'Towards revealing the effectiveness of small-scale fine-tuning in\n  synthetic experiments',
    'Towards revealing the effectiveness of small-scale fine-tuning in synthetic experiments'],
  ['math', '2024',
    'Models of $\\frac{1}{2}\\Sigma$: Results from Smith et al.\n  on calibrated decisions',
    'Models of $\\frac{1}{2}\\Sigma$: Results from Smith et al. on calibrated decisions'],
];

export function natbibEntry(key, year, title, suffix = '') {
  return `\\bibitem[Chen et~al.(${year}${suffix})Chen, Ge, Xie, Wu, Yao, Ren, Wang, Luo,
  Lu, and Li]{${key}}
Some Author.
\\newblock ${title}.
\\newblock \\emph{ArXiv preprint}, synthetic venue.
`;
}

export function syntheticBibliography(count) {
  const entries = titles.map(([key, year, title], i) =>
    natbibEntry(key, year, title, i % 2 ? '{\\natexlab{a}}' : ''));
  for (let i = entries.length; i < count; i++) {
    // Exactly 20 suffixed labels in the synthetic 59-member input.
    entries.push(natbibEntry(`filler${i}`, '2024', `Synthetic reference number ${i}`,
      i < 24 ? '{\\natexlab{b}}' : ''));
  }
  return `\\begin{thebibliography}{${count}}\n${entries.join('\n')}\\end{thebibliography}\n`;
}
