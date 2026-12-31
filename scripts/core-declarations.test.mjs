import assert from 'node:assert/strict';
import { readdirSync,readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const isHono = (name) => name === 'hono' || name.startsWith('hono/');

function leaksDeclaration(node) {
  const specifier = node.moduleSpecifier;
  if (!specifier || !ts.isStringLiteral(specifier)) return false;
  if (isHono(specifier.text)) return true;
  if (specifier.text !== '@needle-di/core') return false;
  const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
  if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) return false;
  return bindings.elements.some((item) => item.name.text === 'Container' || item.propertyName?.text === 'Container');
}

function publicTypeLeaks(source) {
  const file = ts.createSourceFile('index.d.ts', source, ts.ScriptTarget.Latest);
  const leaks = [];
  function visit(node) {
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const specifier = node.argument.literal;
      if (ts.isStringLiteral(specifier) && isHono(specifier.text)) leaks.push(node.getText(file));
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && leaksDeclaration(node)) {
      leaks.push(node.getText(file));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return leaks;
}

test('core declarations outside the Hono adapter expose neither Hono nor Needle Container',()=>{
 const dist=new URL('../packages/core/dist/',import.meta.url);
 for(const name of readdirSync(dist,{recursive:true})){
 if(!/\.d\.c?ts$/.test(name)||/^hono\.d\.c?ts$/.test(name))continue;
 const source=readFileSync(new URL(name,dist),'utf8');
 assert.deepEqual(publicTypeLeaks(source),[],name);
 }
});

test('approved imports and comments do not leak types', () => {
  const source = `// export * from "hono";
import { inject } from "@needle-di/core";`;
  assert.deepEqual(publicTypeLeaks(source), []);
});

for (const declaration of [
  'export * from "hono";',
  "import { HTTPException } from 'hono/http-exception';",
  'export type Handler = import("hono").Handler;',
  'export type Status = import("hono/utils/http-status").StatusCode;',
  'import { inject, Container as AppContainer } from "@needle-di/core";',
  'import type {\n  Container,\n} from "@needle-di/core";',
]) {
  test(`rejects ${declaration}`, () => {
    assert.equal(publicTypeLeaks(declaration).length, 1);
  });
}
