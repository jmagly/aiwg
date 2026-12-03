import ts from 'typescript';

// Discover real runner APIs and inline suites without executing source bodies.
export function sourceRunner(file, body) {
  if (file.endsWith('.py')) return 'pytest';
  const source = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true);
  const imports = source.statements.filter(ts.isImportDeclaration).map(s => s.moduleSpecifier.text);
  const calls = new Set();
  let inline = false;
  function visit(node) {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) calls.add(node.expression.text);
      if ((node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) imports.push(node.arguments[0].text);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'vitest'
      && ts.isMetaProperty(node.expression) && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword) inline = true;
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (inline || imports.includes('vitest')) return 'vitest';
  if (imports.includes('node:test')) return 'node';
  if (imports.some(value => ['mocha', '@vscode/test-electron'].includes(value))
    || (calls.has('suite') && calls.has('test'))) return 'mocha';
  if (imports.includes('@jest/globals')) return 'jest';
  if (imports.includes('@playwright/test')) return 'playwright';
  if (imports.includes('bun:test')) return 'bun';
  // Legacy synchronous Ralph harnesses rethrow assertions as one Node case.
  if (file.startsWith('tools/ralph-external/') && imports.some(v => v === 'assert' || v === 'node:assert/strict')) return 'node-file-harness';
  return 'unknown';
}

