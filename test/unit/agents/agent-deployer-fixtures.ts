import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export async function createSampleAgents(dir: string) {
  const agents = [
    {
      name: 'writing-validator',
      category: 'writing-quality',
      content: `---
name: writing-validator
description: Validates writing quality against AI patterns and ensures authenticity
category: writing-quality
model: sonnet
tools: Read, Write, Bash
version: 1.0.0
---

# Writing Validator

You are a writing quality validator.`,
    },
    {
      name: 'prompt-optimizer',
      category: 'writing-quality',
      content: `---
name: prompt-optimizer
description: Optimizes prompts for better AI output quality
category: writing-quality
model: opus
tools: Read, Write
version: 1.0.0
---

# Prompt Optimizer

You are a prompt optimization expert.`,
    },
    {
      name: 'architecture-designer',
      category: 'sdlc',
      content: `---
name: architecture-designer
description: Designs scalable system architectures and makes technical decisions
category: sdlc
model: opus
tools: Read, Write, Bash, Grep
version: 1.0.0
---

# Architecture Designer

You design system architectures.`,
    },
  ];

  for (const agent of agents) {
    await fs.writeFile(path.join(dir, `${agent.name}.md`), agent.content, 'utf-8');
  }
}
