// Tests the VS Code extension without VS Code: a small stand-in gives it documents and collects what it shows
'use strict';
const path = require('path'), fs = require('fs'), os = require('os'), Module = require('module');
module.exports = async check => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-editor-')), made = {}, heard = {};
  class Position { constructor(line, character) { Object.assign(this, { line, character }); } }
  class Range { constructor(a, b, c, d) { this.start = a instanceof Position ? a : new Position(a, b); this.end = a instanceof Position ? b : new Position(c, d); } }
  const uri = f => ({ scheme: 'file', fsPath: f, toString: () => 'file://' + f });
  class Edit { constructor() { this.l = []; } replace(...a) { this.l.push(a); } }
  const marks = new Map(), docs = [];
  const on = n => f => { heard[n] = f; return {}; }, offer = n => (_, x) => { made[n] = x; return {}; };
  const vscode = {
    Position, Range, Location: class { constructor(u, p) { this.uri = u; this.at = p; } }, Uri: { file: uri, parse: s => uri(s.slice(7)) }, WorkspaceEdit: Edit,
    Diagnostic: class { constructor(range, message) { Object.assign(this, { range, message }); } }, DiagnosticSeverity: { Error: 0 }, CompletionItemKind: { Function: 1, Struct: 2, Constant: 3, Variable: 4, Keyword: 5, Field: 6 }, CompletionItem: class { constructor(label) { this.label = label; } },
    Hover: class { constructor(c) { this.text = c.s; } }, MarkdownString: class { constructor() { this.s = ''; } appendCodeblock(s) { this.s += s + '\n'; } appendMarkdown(s) { this.s += s; } }, CodeAction: class { constructor(t) { this.title = t; } }, CodeActionKind: { QuickFix: 1 },
    languages: { createDiagnosticCollection: () => ({ set: (u, l) => marks.set(u.fsPath, l), delete: u => marks.delete(u.fsPath) }), registerHoverProvider: offer('hover'), registerDefinitionProvider: offer('where'), registerCompletionItemProvider: offer('names'), registerCodeActionsProvider: offer('fix') },
    workspace: { textDocuments: docs, onDidOpenTextDocument: on('open'), onDidChangeTextDocument: on('change'), onDidSaveTextDocument: on('save'), onDidCloseTextDocument: on('close') },
  };
  const doc = (name, text) => { const d = { uri: uri(path.join(dir, name)), languageId: 'drift', text, getText(r) { return r ? this.lineAt(r.start.line).text.slice(r.start.character, r.end.character) : this.text; }, lineAt(n) { return { text: this.text.split('\n')[n] ?? '' }; },
    getWordRangeAtPosition(p) { for (const m of this.lineAt(p.line).text.matchAll(/[A-Za-z_]\w*/g)) if (m.index <= p.character && p.character <= m.index + m[0].length) return new Range(p.line, m.index, p.line, m.index + m[0].length); } }; fs.writeFileSync(d.uri.fsPath, text); docs.push(d); return d; };
  const find = (d, s, more = 0) => { const i = d.text.indexOf(s) + more, l = d.text.slice(0, i).split('\n'); return new Position(l.length - 1, l.at(-1).length); };
  const load = Module._load; Module._load = (n, ...a) => n === 'vscode' ? vscode : load(n, ...a);
  const ext = require('../editor/drift-vscode/extension.js'); Module._load = load;
  fs.writeFileSync(path.join(dir, 'box.drift'), '# A place for things\nstruct Box\n  wide: int\n  tall: int\nend\n\n# How big it is\n# inside\nfn area(b: Box): int = b.wide * b.tall\n');
  const d = doc('main.drift', 'use "box.drift"\nfn main()\n  var crate: Box\n  4 -> crate.wide\n  aera(crate) -> size\n  say(4 + lenght)   # area\nend\n');
  await ext.activate({ subscriptions: [] });
  const shown = () => (marks.get(d.uri.fsPath) ?? []).map(m => `${m.range.start.line + 1}:${m.range.start.character}-${m.range.end.character} ${m.message}`).join(' | ');
  check('editor underlines the wrong word', shown(), /^5:2-6 Unknown function "aera"\. Did you mean "area"\? \| 6:10-16 Unknown name "lenght"/);
  const fix = made.fix.provideCodeActions(d, null, { diagnostics: marks.get(d.uri.fsPath) });
  check('editor offers the right word', `${fix[0]?.title} ${fix[0]?.edit.l[0][2]}`, 'Change to "area" area');
  d.text = d.text.replace('aera', 'area').replace(' + lenght', ''); await ext.look(d);
  check('editor is happy when it is fixed, before saving', shown(), '');
  check('editor explains a function of a library', made.hover.provideHover(d, find(d, 'area('))?.text, /^fn area\(b: Box\): int = b\.wide \* b\.tall\nHow big it is  \ninside  \nFrom box\\\.drift$/);
  check('editor explains a variable', made.hover.provideHover(d, find(d, 'size'))?.text, 'size: int\n');
  check('editor explains a field', made.hover.provideHover(d, find(d, 'wide'))?.text, 'wide: int\n');
  check('editor explains a built-in word', made.hover.provideHover(d, find(d, 'say'))?.text, /^say\(\.\.\.\)/);
  check('editor says nothing about comments', String(made.hover.provideHover(d, find(d, '# area', 3))), 'null');
  check('editor knows where things are', (w => `${path.basename(w.uri.fsPath)}:${w.at.line + 1}`)(made.where.provideDefinition(d, find(d, 'area('))), 'box.drift:9');
  check('editor lists the fields', made.names.provideCompletionItems(d, find(d, 'crate.', 6)).map(x => x.label).join(' '), 'wide tall');
  const names = made.names.provideCompletionItems(d, find(d, 'say')).map(x => x.label);
  check('editor suggests names', ['area', 'Box', 'crate', 'size', 'while', 'count'].filter(x => !names.includes(x)).join(' '), '');
  d.text = d.text.replace('say(4', 'say(4 + '); await ext.look(d);
  check('editor still knows the names in a half-written line', `${shown().length > 5} ${made.names.provideCompletionItems(d, find(d, 'crate.', 6)).length}`, 'true 2');
  const { builtin, types } = require('../driftc.js').inspect(path.join(dir, 'box.drift')), words = require('../editor/drift-vscode/words.js');
  check('every built-in word is explained', [...builtin, ...types].filter(w => !words[w] && !/^[A-Z]/.test(w)).join(' '), '');
  await ext.deactivate(); fs.rmSync(dir, { recursive: true, force: true });
};
